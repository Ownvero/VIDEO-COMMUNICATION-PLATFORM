package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/godbus/dbus/v5"
)

// A fake org.freedesktop.portal.Desktop on a private dbus-daemon exercises the request/response
// handshake, stream parsing, restore tokens and Session.Closed handling, including a forged
// Closed signal from another client. xdg-desktop-portal-wlr 0.7.1 never emits Closed, so this is
// the only automated check of that path.

type fakePortal struct {
	conn    *dbus.Conn
	session dbus.ObjectPath
	selects []map[string]dbus.Variant
}

func (f *fakePortal) respond(sender dbus.Sender, opts map[string]dbus.Variant, results map[string]dbus.Variant) dbus.ObjectPath {
	tok, _ := opts["handle_token"].Value().(string)
	path := dbus.ObjectPath("/org/freedesktop/portal/desktop/request/" +
		strings.ReplaceAll(strings.TrimPrefix(string(sender), ":"), ".", "_") + "/" + tok)
	go func() {
		time.Sleep(20 * time.Millisecond) // answer after the reply, like a real backend
		f.conn.Emit(path, "org.freedesktop.portal.Request.Response", uint32(0), results)
	}()
	return path
}

func (f *fakePortal) CreateSession(sender dbus.Sender, opts map[string]dbus.Variant) (dbus.ObjectPath, *dbus.Error) {
	tok, _ := opts["session_handle_token"].Value().(string)
	f.session = dbus.ObjectPath("/org/freedesktop/portal/desktop/session/x/" + tok)
	return f.respond(sender, opts, map[string]dbus.Variant{"session_handle": dbus.MakeVariant(string(f.session))}), nil
}

func (f *fakePortal) SelectSources(sender dbus.Sender, s dbus.ObjectPath, opts map[string]dbus.Variant) (dbus.ObjectPath, *dbus.Error) {
	f.selects = append(f.selects, opts)
	return f.respond(sender, opts, map[string]dbus.Variant{}), nil
}

func (f *fakePortal) Start(sender dbus.Sender, s dbus.ObjectPath, parent string, opts map[string]dbus.Variant) (dbus.ObjectPath, *dbus.Error) {
	type stream struct {
		Node  uint32
		Props map[string]dbus.Variant
	}
	streams := []stream{{57, map[string]dbus.Variant{
		"size":        dbus.MakeVariant(struct{ A, B int32 }{1920, 1080}),
		"position":    dbus.MakeVariant(struct{ A, B int32 }{0, 0}),
		"source_type": dbus.MakeVariant(SourceMonitor),
	}}}
	return f.respond(sender, opts, map[string]dbus.Variant{
		"streams":       dbus.MakeVariant(streams),
		"restore_token": dbus.MakeVariant("tok-1"),
	}), nil
}

func (f *fakePortal) OpenPipeWireRemote(s dbus.ObjectPath, opts map[string]dbus.Variant) (dbus.UnixFD, *dbus.Error) {
	r, _, err := os.Pipe()
	if err != nil {
		return 0, dbus.MakeFailedError(err)
	}
	return dbus.UnixFD(r.Fd()), nil
}

func privateBus(t *testing.T) string {
	t.Helper()
	if _, err := exec.LookPath("dbus-daemon"); err != nil {
		t.Skip("dbus-daemon not installed")
	}
	addr := "unix:path=" + filepath.Join(t.TempDir(), "bus")
	cmd := exec.Command("dbus-daemon", "--session", "--nofork", "--nopidfile", "--address="+addr)
	if err := cmd.Start(); err != nil {
		t.Skip(err)
	}
	t.Cleanup(func() { cmd.Process.Kill(); cmd.Wait() })
	for i := 0; i < 50; i++ {
		if c, err := dbus.Connect(addr); err == nil {
			c.Close()
			return addr
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatal("private bus did not start")
	return ""
}

func TestPortalHandshakeAndClosedSignal(t *testing.T) {
	addr := privateBus(t)
	t.Setenv("DBUS_SESSION_BUS_ADDRESS", addr)
	srv, err := dbus.Connect(addr)
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()
	fake := &fakePortal{conn: srv}
	srv.Export(fake, portalPath, screenCastIfc)
	props := map[string]dbus.Variant{"version": dbus.MakeVariant(uint32(5)),
		"AvailableSourceTypes": dbus.MakeVariant(SourceMonitor | SourceWindow),
		"AvailableCursorModes": dbus.MakeVariant(CursorHidden | CursorEmbedded)}
	srv.Export(propGetter(props), portalPath, "org.freedesktop.DBus.Properties")
	if reply, err := srv.RequestName(portalBus, dbus.NameFlagDoNotQueue); err != nil || reply != dbus.RequestNameReplyPrimaryOwner {
		t.Fatal(reply, err)
	}

	p, err := ConnectPortal()
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	info, err := p.Info()
	if err != nil || info.Version != 5 || info.SourceTypes != 3 {
		t.Fatalf("info %+v %v", info, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	session, err := p.CreateSession(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err := p.SelectSources(ctx, session, SourceWindow, CursorEmbedded, true, "old-token"); err != nil {
		t.Fatal(err)
	}
	sel := fake.selects[0]
	if sel["persist_mode"].Value() != uint32(1) || sel["restore_token"].Value() != "old-token" || sel["types"].Value() != SourceWindow {
		t.Fatalf("SelectSources options: %v", sel)
	}
	streams, restore, err := p.Start(ctx, session)
	if err != nil {
		t.Fatal(err)
	}
	if len(streams) != 1 || streams[0].Node != 57 || streams[0].Width != 1920 || streams[0].SourceType != "monitor" || restore != "tok-1" {
		t.Fatalf("streams %+v restore %q", streams, restore)
	}
	pw, err := p.OpenPipeWireRemote(session)
	if err != nil {
		t.Fatal(err)
	}
	pw.Close()

	closed, unwatch, err := p.WatchClosed(session)
	if err != nil {
		t.Fatal(err)
	}
	defer unwatch()
	// Another client forging Closed must be ignored.
	forger, err := dbus.Connect(addr)
	if err != nil {
		t.Fatal(err)
	}
	defer forger.Close()
	forger.Emit(session, sessionIfc+".Closed", map[string]dbus.Variant{})
	select {
	case <-closed:
		t.Fatal("forged Closed signal accepted")
	case <-time.After(300 * time.Millisecond):
	}
	srv.Emit(session, sessionIfc+".Closed", map[string]dbus.Variant{})
	select {
	case <-closed:
	case <-time.After(2 * time.Second):
		t.Fatal("Closed signal from the portal not delivered")
	}
}

type propGetter map[string]dbus.Variant

func (p propGetter) Get(ifc, name string) (dbus.Variant, *dbus.Error) {
	v, ok := p[name]
	if !ok {
		return dbus.Variant{}, dbus.MakeFailedError(os.ErrNotExist)
	}
	return v, nil
}
