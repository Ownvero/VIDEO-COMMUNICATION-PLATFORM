package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"

	"github.com/godbus/dbus/v5"
)

// Client for org.freedesktop.portal.ScreenCast over the session bus.
// https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.ScreenCast.html

const (
	portalBus     = "org.freedesktop.portal.Desktop"
	portalPath    = "/org/freedesktop/portal/desktop"
	screenCastIfc = "org.freedesktop.portal.ScreenCast"
	requestIfc    = "org.freedesktop.portal.Request"
	sessionIfc    = "org.freedesktop.portal.Session"
)

// Bitmasks from the ScreenCast interface.
const (
	SourceMonitor uint32 = 1
	SourceWindow  uint32 = 2
	SourceVirtual uint32 = 4

	CursorHidden   uint32 = 1
	CursorEmbedded uint32 = 2
	CursorMetadata uint32 = 4
)

var sourceNames = map[uint32]string{SourceMonitor: "monitor", SourceWindow: "window", SourceVirtual: "virtual"}
var cursorNames = map[uint32]string{CursorHidden: "hidden", CursorEmbedded: "embedded", CursorMetadata: "metadata"}

func maskNames(mask uint32, names map[uint32]string) []string {
	out := []string{}
	for _, bit := range []uint32{1, 2, 4} {
		if mask&bit != 0 {
			out = append(out, names[bit])
		}
	}
	return out
}

func lookup(name string, names map[uint32]string) (uint32, bool) {
	for bit, n := range names {
		if n == name {
			return bit, true
		}
	}
	return 0, false
}

var ErrCancelled = errors.New("source selection was cancelled")

type PortalInfo struct {
	Version     uint32
	SourceTypes uint32
	CursorModes uint32
}

// CheckRequest validates a source type and cursor mode against what the backend advertises.
func (i PortalInfo) CheckRequest(source, cursor string) (uint32, uint32, error) {
	s, ok := lookup(source, sourceNames)
	if !ok || s == SourceVirtual {
		return 0, 0, fmt.Errorf("unknown source type %q (use monitor or window)", source)
	}
	if i.SourceTypes&s == 0 {
		return 0, 0, fmt.Errorf("the portal backend does not offer %s capture (AvailableSourceTypes: %s)",
			source, strings.Join(maskNames(i.SourceTypes, sourceNames), ", "))
	}
	c, ok := lookup(cursor, cursorNames)
	if !ok || c == CursorMetadata {
		return 0, 0, fmt.Errorf("unsupported cursor mode %q (use embedded or hidden)", cursor)
	}
	if i.Version < 2 {
		return 0, 0, fmt.Errorf("ScreenCast portal version %d is too old: cursor modes need version 2 or later", i.Version)
	}
	if i.CursorModes&c == 0 {
		return 0, 0, fmt.Errorf("the portal backend does not offer cursor mode %q (AvailableCursorModes: %s)",
			cursor, strings.Join(maskNames(i.CursorModes, cursorNames), ", "))
	}
	return s, c, nil
}

type Portal struct {
	conn   *dbus.Conn
	obj    dbus.BusObject
	sender string
	owner  string // unique bus name of the portal; signals from anyone else are ignored
	mu     sync.Mutex
	waits  map[dbus.ObjectPath]chan *dbus.Signal
}

func ConnectPortal() (*Portal, error) {
	conn, err := dbus.ConnectSessionBus()
	if err != nil {
		return nil, fmt.Errorf("cannot connect to the D-Bus session bus: %w", err)
	}
	if !conn.SupportsUnixFDs() {
		conn.Close()
		return nil, fmt.Errorf("the session bus connection cannot pass file descriptors")
	}
	p := &Portal{conn: conn, obj: conn.Object(portalBus, portalPath), waits: map[dbus.ObjectPath]chan *dbus.Signal{}}
	names := conn.Names()
	if len(names) == 0 {
		conn.Close()
		return nil, fmt.Errorf("no unique bus name")
	}
	p.sender = strings.ReplaceAll(strings.TrimPrefix(names[0], ":"), ".", "_")
	// Ping first so D-Bus activation starts the portal if it is not running yet.
	p.obj.Call("org.freedesktop.DBus.Peer.Ping", 0)
	if err := conn.BusObject().Call("org.freedesktop.DBus.GetNameOwner", 0, portalBus).Store(&p.owner); err != nil {
		conn.Close()
		return nil, fmt.Errorf("%s is not running on the session bus: %w", portalBus, err)
	}
	ch := make(chan *dbus.Signal, 32)
	conn.Signal(ch)
	go func() {
		for sig := range ch {
			if sig.Sender != p.owner {
				continue
			}
			p.mu.Lock()
			w := p.waits[sig.Path]
			p.mu.Unlock()
			if w != nil {
				select {
				case w <- sig:
				default:
				}
			}
		}
	}()
	return p, nil
}

func (p *Portal) Close() { p.conn.Close() }

func (p *Portal) Info() (PortalInfo, error) {
	var info PortalInfo
	get := func(name string) (uint32, error) {
		v, err := p.obj.GetProperty(screenCastIfc + "." + name)
		if err != nil {
			return 0, err
		}
		u, ok := v.Value().(uint32)
		if !ok {
			return 0, fmt.Errorf("%s has unexpected type %s", name, v.Signature())
		}
		return u, nil
	}
	var err error
	if info.Version, err = get("version"); err != nil {
		return info, fmt.Errorf("the ScreenCast portal is unavailable (is xdg-desktop-portal running with a backend for this desktop?): %w", err)
	}
	if info.SourceTypes, err = get("AvailableSourceTypes"); err != nil {
		return info, err
	}
	info.CursorModes, _ = get("AvailableCursorModes") // absent before version 2
	return info, nil
}

func token() string {
	b := make([]byte, 6)
	rand.Read(b)
	return "ownvero_" + hex.EncodeToString(b)
}

func (p *Portal) watch(path dbus.ObjectPath, ifc, member string) (chan *dbus.Signal, func(), error) {
	ch := make(chan *dbus.Signal, 4)
	// Matching the portal's well-known name stops other clients from faking Response or Closed.
	opts := []dbus.MatchOption{dbus.WithMatchSender(portalBus), dbus.WithMatchObjectPath(path),
		dbus.WithMatchInterface(ifc), dbus.WithMatchMember(member)}
	if err := p.conn.AddMatchSignal(opts...); err != nil {
		return nil, nil, err
	}
	p.mu.Lock()
	p.waits[path] = ch
	p.mu.Unlock()
	return ch, func() {
		p.mu.Lock()
		delete(p.waits, path)
		p.mu.Unlock()
		p.conn.RemoveMatchSignal(opts...)
	}, nil
}

// request calls a portal method that answers through a Request object's Response signal.
// The match is installed before the call so a fast backend cannot answer before we listen.
func (p *Portal) request(ctx context.Context, method string, opts map[string]dbus.Variant, args ...any) (map[string]dbus.Variant, error) {
	tok := token()
	opts["handle_token"] = dbus.MakeVariant(tok)
	expected := dbus.ObjectPath(fmt.Sprintf("/org/freedesktop/portal/desktop/request/%s/%s", p.sender, tok))
	ch, done, err := p.watch(expected, requestIfc, "Response")
	if err != nil {
		return nil, err
	}
	defer done()
	var handle dbus.ObjectPath
	call := p.obj.CallWithContext(ctx, screenCastIfc+"."+method, 0, append(args, opts)...)
	if err := call.Store(&handle); err != nil {
		return nil, fmt.Errorf("%s: %w", method, err)
	}
	if handle != expected { // portals before 0.9 return a differently named handle
		ch2, done2, err := p.watch(handle, requestIfc, "Response")
		if err != nil {
			return nil, err
		}
		defer done2()
		ch = ch2
	}
	select {
	case <-ctx.Done():
		p.conn.Object(portalBus, handle).Call(requestIfc+".Close", 0)
		return nil, ctx.Err()
	case sig := <-ch:
		var code uint32
		var results map[string]dbus.Variant
		if err := dbus.Store(sig.Body, &code, &results); err != nil {
			return nil, fmt.Errorf("%s: malformed response: %w", method, err)
		}
		switch code {
		case 0:
			return results, nil
		case 1:
			return nil, ErrCancelled
		default:
			return nil, fmt.Errorf("%s was refused or failed in the portal (response %d)", method, code)
		}
	}
}

func (p *Portal) CreateSession(ctx context.Context) (dbus.ObjectPath, error) {
	res, err := p.request(ctx, "CreateSession", map[string]dbus.Variant{
		"session_handle_token": dbus.MakeVariant(token()),
	})
	if err != nil {
		return "", err
	}
	v, ok := res["session_handle"]
	if !ok {
		return "", fmt.Errorf("CreateSession returned no session_handle")
	}
	switch h := v.Value().(type) {
	case string:
		return dbus.ObjectPath(h), nil
	case dbus.ObjectPath:
		return h, nil
	}
	return "", fmt.Errorf("CreateSession returned session_handle of type %s", v.Signature())
}

// SelectSources asks for one source. With persist (portal version 4+) it requests persist_mode 1,
// a permission that lasts while this process runs, and passes a previous restore token if any.
func (p *Portal) SelectSources(ctx context.Context, session dbus.ObjectPath, types, cursor uint32, persist bool, restore string) error {
	opts := map[string]dbus.Variant{
		"types":       dbus.MakeVariant(types),
		"multiple":    dbus.MakeVariant(false),
		"cursor_mode": dbus.MakeVariant(cursor),
	}
	if persist {
		opts["persist_mode"] = dbus.MakeVariant(uint32(1))
		if restore != "" {
			opts["restore_token"] = dbus.MakeVariant(restore)
		}
	}
	_, err := p.request(ctx, "SelectSources", opts, session)
	return err
}

func (p *Portal) Start(ctx context.Context, session dbus.ObjectPath) ([]StreamInfo, string, error) {
	res, err := p.request(ctx, "Start", map[string]dbus.Variant{}, session, "")
	if err != nil {
		return nil, "", err
	}
	var restore string
	if t, ok := res["restore_token"]; ok {
		restore, _ = t.Value().(string)
	}
	v, ok := res["streams"]
	if !ok {
		return nil, "", fmt.Errorf("Start returned no streams")
	}
	var raw []struct {
		Node  uint32
		Props map[string]dbus.Variant
	}
	if err := v.Store(&raw); err != nil {
		return nil, "", fmt.Errorf("Start returned malformed streams (%s): %w", v.Signature(), err)
	}
	var out []StreamInfo
	for _, r := range raw {
		s := StreamInfo{Node: r.Node}
		if t, ok := r.Props["source_type"]; ok {
			if u, ok := t.Value().(uint32); ok {
				s.SourceType = sourceNames[u]
			}
		}
		// size and position are (ii) structures; both are optional in the specification.
		var size, pos struct{ A, B int32 }
		if v, ok := r.Props["size"]; ok && v.Store(&size) == nil {
			s.Width, s.Height = size.A, size.B
		}
		if v, ok := r.Props["position"]; ok && v.Store(&pos) == nil {
			s.X, s.Y = pos.A, pos.B
		}
		if id, ok := r.Props["id"]; ok {
			s.ID, _ = id.Value().(string)
		}
		out = append(out, s)
	}
	return out, restore, nil
}

// OpenPipeWireRemote returns a PipeWire connection restricted to this session's streams.
func (p *Portal) OpenPipeWireRemote(session dbus.ObjectPath) (*os.File, error) {
	var fd dbus.UnixFD
	err := p.obj.Call(screenCastIfc+".OpenPipeWireRemote", 0, session, map[string]dbus.Variant{}).Store(&fd)
	if err != nil {
		return nil, fmt.Errorf("OpenPipeWireRemote: %w", err)
	}
	return os.NewFile(uintptr(fd), "pipewire-remote"), nil
}

// WatchClosed delivers the Session.Closed signal, emitted when the compositor, the user or the
// portal ends the session (for example from a "stop sharing" indicator).
func (p *Portal) WatchClosed(session dbus.ObjectPath) (<-chan struct{}, func(), error) {
	ch, done, err := p.watch(session, sessionIfc, "Closed")
	if err != nil {
		return nil, nil, err
	}
	out := make(chan struct{})
	stop := make(chan struct{})
	go func() {
		select {
		case <-ch:
			close(out)
		case <-stop:
		}
	}()
	return out, func() { close(stop); done() }, nil
}

func (p *Portal) CloseSession(session dbus.ObjectPath) {
	p.conn.Object(portalBus, session).Call(sessionIfc+".Close", 0)
}
