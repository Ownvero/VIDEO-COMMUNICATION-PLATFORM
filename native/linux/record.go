package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/godbus/dbus/v5"
)

type RecordOptions struct {
	Root          string
	Source        string
	Cursor        string
	FPS           int
	ExpectSize    string
	Mic           string // "", "default" or a source name
	Desktop       string // "", "default" (monitor of the default sink) or a source name
	Encoder       string
	Kbps          int
	Segment       time.Duration
	MinFree       int64
	Reserve       int64
	Duration      time.Duration // 0 = until stopped
	FirstFrame    time.Duration
	KeepSegments  bool
	FullDecode    bool
	AllowReselect bool
}

// Exit codes, documented in README.md.
const (
	exitOK          = 0
	exitError       = 1
	exitUnsupported = 2
	exitLowDisk     = 3
	exitCancelled   = 4
	exitJoinFailed  = 5
	exitRefused     = 6
)

type codedError struct {
	code int
	err  error
}

func (e *codedError) Error() string { return e.err.Error() }

func fail(code int, format string, args ...any) error {
	return &codedError{code, fmt.Errorf(format, args...)}
}

type partProc struct {
	cmd    *exec.Cmd
	events chan GstEvent
	done   chan error
	log    *os.File
}

type Recorder struct {
	opt          RecordOptions
	g            *Gst
	dir          string
	j            *Journal
	enc          Encoder
	aac          AACEncoder
	audio        []AudioInput
	portal       *Portal
	srcType      uint32
	cursor       uint32
	persist      bool
	restore      string // restore token from the previous session, if granted
	sess         *portalSession
	first        *Caps // source caps of the first part; later parts must match
	flowing      bool  // splitmuxsink opened a fragment, so video reached the muxer
	lastFragment time.Time
	proc         *partProc
	partNo       int
	lastErr      string
	caps         *Caps
	stopWhy      string
	refused      error
}

// resolveAudio maps --mic and --desktop-audio to PulseAudio/PipeWire source names and fails
// clearly when a requested source does not exist (for example no monitor of the output).
func resolveAudio(mic, desktop string) ([]AudioInput, error) {
	if mic == "" && desktop == "" {
		return nil, nil
	}
	if _, err := exec.LookPath("pactl"); err != nil {
		return nil, fmt.Errorf("audio was requested but pactl (pulseaudio-utils) is not installed to check sources")
	}
	out, err := exec.Command("pactl", "list", "short", "sources").Output()
	if err != nil {
		return nil, fmt.Errorf("cannot list audio sources with pactl (is PipeWire's pulse server running?): %w", err)
	}
	sources := map[string]bool{}
	for _, line := range strings.Split(string(out), "\n") {
		if f := strings.Fields(line); len(f) > 1 {
			sources[f[1]] = true
		}
	}
	get := func(what string) string {
		b, err := exec.Command("pactl", what).Output()
		if err != nil {
			return ""
		}
		return strings.TrimSpace(string(b))
	}
	var inputs []AudioInput
	if mic != "" {
		name := mic
		if mic == "default" {
			name = get("get-default-source")
		}
		if name == "" || !sources[name] || !safeSource(name) {
			return nil, fmt.Errorf("microphone source %q is not available; pactl list short sources shows: %s", mic, keys(sources))
		}
		if strings.HasSuffix(name, ".monitor") {
			return nil, fmt.Errorf("the default source %q is an output monitor, not a microphone; pass --mic <source>", name)
		}
		inputs = append(inputs, AudioInput{"mic", name})
	}
	if desktop != "" {
		name := desktop
		if desktop == "default" {
			sink := get("get-default-sink")
			if sink == "" {
				return nil, fmt.Errorf("desktop audio was requested but there is no default output device to monitor")
			}
			name = sink + ".monitor"
		}
		if !sources[name] || !safeSource(name) {
			return nil, fmt.Errorf("desktop audio monitor %q is not available; pactl list short sources shows: %s", name, keys(sources))
		}
		inputs = append(inputs, AudioInput{"desktop", name})
	}
	return inputs, nil
}

// Source names are spliced into a gst-launch description, so only plain
// PulseAudio/PipeWire name characters are accepted (no spaces, '!' or '=').
func safeSource(name string) bool {
	for _, r := range name {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || strings.ContainsRune("_.:@+-", r)) {
			return false
		}
	}
	return name != ""
}

func keys(m map[string]bool) string {
	var out []string
	for k := range m {
		out = append(out, k)
	}
	if len(out) == 0 {
		return "(none)"
	}
	return strings.Join(out, ", ")
}

func Record(opt RecordOptions, g *Gst) error {
	// 1. Everything that can be checked without the portal or the user.
	audio, err := resolveAudio(opt.Mic, opt.Desktop)
	if err != nil {
		return fail(exitUnsupported, "%v", err)
	}
	extra := []string{}
	if len(audio) > 0 {
		extra = append(extra, audioElements...)
	}
	if missing := g.Missing(extra...); len(missing) > 0 {
		return fail(exitUnsupported, "missing GStreamer elements: %s (install gstreamer1.0-pipewire and gstreamer1.0-plugins-{base,good,bad})", strings.Join(missing, ", "))
	}
	enc, notes, err := g.SelectEncoder(opt.Encoder)
	for _, n := range notes {
		logf("encoder probe: %s", n)
	}
	if err != nil {
		return fail(exitUnsupported, "%v", err)
	}
	var aac AACEncoder
	if len(audio) > 0 {
		if aac, err = g.SelectAAC(); err != nil {
			return fail(exitUnsupported, "%v", err)
		}
	}
	if err := os.MkdirAll(opt.Root, 0o700); err != nil {
		return err
	}
	free, err := freeBytes(opt.Root)
	if err != nil {
		return err
	}
	if free < opt.MinFree {
		return fail(exitLowDisk, "refusing to start: %s free in %s, at least %s required (--min-free)", human(free), opt.Root, human(opt.MinFree))
	}

	// 2. Portal capability checks before any session or file is created.
	portal, err := ConnectPortal()
	if err != nil {
		return fail(exitUnsupported, "%v", err)
	}
	defer portal.Close()
	info, err := portal.Info()
	if err != nil {
		return fail(exitUnsupported, "%v", err)
	}
	srcType, cursor, err := info.CheckRequest(opt.Source, opt.Cursor)
	if err != nil {
		return fail(exitUnsupported, "%v", err)
	}

	// 3. Take directory and journal, then the user-facing portal flow.
	dir := filepath.Join(opt.Root, "take-"+time.Now().Format("20060102-150405")+"-"+token()[8:12])
	if err := os.Mkdir(dir, 0o700); err != nil {
		return err
	}
	if err := syncDir(opt.Root); err != nil {
		return err
	}
	lock, err := lockTake(dir)
	if err != nil {
		return err
	}
	defer lock.Release()
	j := &Journal{Version: 1, ID: filepath.Base(dir), State: StateStarting, Created: nowMs(),
		Encoder: enc.Element, Licence: enc.Licence,
		Request: Request{Source: opt.Source, Cursor: opt.Cursor, FPS: opt.FPS, ExpectSize: opt.ExpectSize,
			Mic: opt.Mic, Desktop: opt.Desktop, Encoder: opt.Encoder, BitrateKbps: opt.Kbps,
			SegmentNs: opt.Segment.Nanoseconds(), MinFreeBytes: opt.MinFree, ReserveBytes: opt.Reserve},
		Portal: &PortalRecord{Version: info.Version, SourceTypes: maskNames(info.SourceTypes, sourceNames),
			CursorModes: maskNames(info.CursorModes, cursorNames)},
		Parts: []Part{}, Segments: []Segment{}}
	for _, a := range audio {
		j.Audio = append(j.Audio, a.Kind)
	}
	if err := j.Save(dir); err != nil {
		return err
	}
	emit("take", map[string]any{"dir": dir, "encoder": enc.Element, "encoder_licence": enc.Licence,
		"aac": aac.Element, "portal_version": info.Version, "source_types": j.Portal.SourceTypes, "cursor_modes": j.Portal.CursorModes})

	r := &Recorder{opt: opt, g: g, dir: dir, j: j, enc: enc, aac: aac, audio: audio,
		portal: portal, srcType: srcType, cursor: cursor, persist: info.Version >= 4}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	err = r.openSession(ctx)
	cancel()
	if err != nil {
		code := exitUnsupported
		if errors.Is(err, ErrCancelled) || errors.Is(err, context.Canceled) {
			code = exitCancelled
		}
		if cleanup := discardEmpty(dir); cleanup != nil {
			logf("empty take kept: %v", cleanup)
		}
		return fail(code, "%v", err)
	}
	r.loop()
	r.closeSession()

	if r.refused != nil {
		j.State = StateFailed
		j.issue("refused: %v", r.refused)
		j.Save(dir)
		return fail(exitRefused, "%v (partial segments kept in %s)", r.refused, dir)
	}
	if r.stopWhy != "" {
		j.issue("stopped: %s", r.stopWhy)
	}
	report, err := g.Join(dir, j, JoinOptions{FullDecode: opt.FullDecode, KeepSegments: opt.KeepSegments, ReserveBytes: opt.Reserve / 4})
	if err != nil {
		j.State = StateFailed
		j.issue("join failed: %v", err)
		j.Save(dir)
		return fail(exitJoinFailed, "%v; run `ownvero-record recover --out %s` after fixing the cause", err, opt.Root)
	}
	emit("saved", map[string]any{"dir": dir, "result": report.Result, "issues": j.Issues})
	if len(report.Skipped) > 0 {
		return fail(exitJoinFailed, "saved a partial movie in %s, %d segments unavailable, originals retained", dir, len(report.Skipped))
	}
	return nil
}

// portalSession is one ScreenCast session with its single stream and PipeWire remote.
type portalSession struct {
	handle  dbus.ObjectPath
	stream  StreamInfo
	pw      *os.File
	closed  <-chan struct{}
	unwatch func()
}

// openSession runs CreateSession, SelectSources and Start, then opens the PipeWire remote.
// Each part after a pause uses a new session: xdg-desktop-portal-wlr 0.7.1 did not deliver
// frames to a second PipeWire consumer of the same session in our rig. When the portal grants a
// restore token (version 4+, persist_mode 1), the resumed session skips the picker.
func (r *Recorder) openSession(ctx context.Context) error {
	session, err := r.portal.CreateSession(ctx)
	if err != nil {
		return err
	}
	ok := false
	defer func() {
		if !ok {
			r.portal.CloseSession(session)
		}
	}()
	if err := r.portal.SelectSources(ctx, session, r.srcType, r.cursor, r.persist, r.restore); err != nil {
		return err
	}
	streams, restore, err := r.portal.Start(ctx, session)
	if err != nil {
		return err
	}
	if len(streams) != 1 {
		return fmt.Errorf("portal returned %d streams; exactly one was requested", len(streams))
	}
	if streams[0].SourceType != "" && streams[0].SourceType != r.opt.Source {
		return fmt.Errorf("portal returned a different source type")
	}
	if previous := r.j.Portal.Streams; len(previous) > 0 {
		if err := checkResume(previous[len(previous)-1], streams[0], r.restore != "", r.opt.AllowReselect); err != nil {
			return err
		}
	}
	pw, err := r.portal.OpenPipeWireRemote(session)
	if err != nil {
		return err
	}
	closed, unwatch, err := r.portal.WatchClosed(session)
	if err != nil {
		pw.Close()
		return err
	}
	ok = true
	r.restore = restore
	r.sess = &portalSession{handle: session, stream: streams[0], pw: pw, closed: closed, unwatch: unwatch}
	r.j.Portal.Streams = append(r.j.Portal.Streams, streams[0])
	r.save()
	if r.refused != nil {
		r.closeSession()
		return r.refused
	}
	emit("stream", map[string]any{"node": streams[0].Node, "source_type": streams[0].SourceType,
		"logical_size": fmt.Sprintf("%dx%d", streams[0].Width, streams[0].Height), "restorable": restore != ""})
	return nil
}

func checkResume(prev, next StreamInfo, restoring, allowReselect bool) error {
	if (prev.ID != "" && prev.ID != next.ID) || (prev.Width > 0 && next.Width > 0 && prev.Width != next.Width) || (prev.Height > 0 && next.Height > 0 && prev.Height != next.Height) || (prev.SourceType != "" && prev.SourceType != next.SourceType) {
		return fmt.Errorf("the portal returned a different source on resume")
	}
	if !restoring && prev.ID == "" && !allowReselect {
		return fmt.Errorf("the portal cannot restore the previous source, use --allow-reselect for manual reselection")
	}
	return nil
}

func (r *Recorder) closeSession() {
	if r.sess == nil {
		return
	}
	r.sess.unwatch()
	r.sess.pw.Close()
	r.portal.CloseSession(r.sess.handle)
	r.sess = nil
}

func (r *Recorder) save() {
	if err := r.j.Save(r.dir); err != nil {
		logf("journal write failed: %v", err)
		if r.refused == nil {
			r.refused = fmt.Errorf("journal write failed: %w", err)
			if r.proc != nil {
				r.j.State = StateStopping
				r.stopPart()
			}
		}
	}
}

func (r *Recorder) startPart() error {
	r.partNo++
	spec := PartSpec{Node: r.sess.stream.Node, FPS: r.opt.FPS, Kbps: r.opt.Kbps, SegmentNs: r.opt.Segment.Nanoseconds(),
		Encoder: r.enc, Audio: r.audio, Pattern: fmt.Sprintf("seg-%03d-%%05d.mkv", r.partNo),
		Keepalive: 1000 / r.opt.FPS * 2}
	log, err := os.Create(filepath.Join(r.dir, fmt.Sprintf("gst-part-%03d.log", r.partNo)))
	if err != nil {
		return err
	}
	cmd := exec.Command(r.g.Launch, PartPipeline(spec)...)
	cmd.Dir = r.dir
	cmd.ExtraFiles = []*os.File{r.sess.pw} // becomes fd 3 in the child
	// Own process group so a terminal Ctrl-C reaches only the supervisor, which stops cleanly.
	// If the supervisor dies, the kernel sends SIGINT so gst-launch -e still closes its segment.
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true, Pdeathsig: syscall.SIGINT}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		log.Close()
		return err
	}
	cmd.Stderr = cmd.Stdout
	if err := cmd.Start(); err != nil {
		log.Close()
		stdout.Close()
		return err
	}
	p := &partProc{cmd: cmd, events: make(chan GstEvent, 64), done: make(chan error, 1), log: log}
	go func() {
		sc := bufio.NewScanner(stdout)
		sc.Buffer(make([]byte, 1<<16), 1<<20)
		for sc.Scan() {
			line := sc.Text()
			// Aggregate per-frame counters in the journal, not in the raw log.
			if !strings.Contains(line, "GstVideoRate:ovrate:") && !strings.Contains(line, `from element "ovrate" (property-notify)`) {
				fmt.Fprintln(log, line)
			}
			if ev, ok := ParseGstLine(line); ok {
				p.events <- ev
			}
		}
		if err := sc.Err(); err != nil {
			p.events <- GstEvent{Kind: "error", Value: "pipeline log read failed: " + err.Error()}
			cmd.Process.Kill()
		}
		close(p.events)
	}()
	r.proc = p
	r.j.Parts = append(r.j.Parts, Part{Index: r.partNo, Started: nowMs()})
	r.j.State = StateRecording
	r.caps = nil
	r.flowing = false
	r.lastFragment = time.Now()
	r.save()
	emit("recording", map[string]any{"part": r.partNo})
	return nil
}

// stopPart asks gst-launch to send EOS so splitmuxsink finalises the open segment.
func (r *Recorder) stopPart() {
	if r.proc != nil && r.proc.cmd.Process != nil {
		r.proc.cmd.Process.Signal(os.Interrupt)
	}
}

func (r *Recorder) handle(ev GstEvent) {
	part := r.j.part(r.partNo)
	switch ev.Kind {
	case "drop":
		part.Dropped = ev.Frames
	case "duplicate":
		part.Duplicated = ev.Frames
	case "opened":
		r.flowing, r.lastFragment = true, time.Now()
		r.j.Segments = append(r.j.Segments, Segment{File: ev.Location, Part: r.partNo})
		r.save()
	case "closed":
		r.lastFragment = time.Now()
		path := filepath.Join(r.dir, ev.Location)
		// Data first, then the journal entry that declares it closed.
		digest, n, err := digestSegment(path, true)
		if err != nil {
			r.refused = fmt.Errorf("unable to seal %s: %w", ev.Location, err)
			r.j.issue("%v", r.refused)
			r.stop(r.refused.Error())
			return
		}
		s := r.j.segment(ev.Location)
		if s == nil {
			r.j.Segments = append(r.j.Segments, Segment{File: ev.Location, Part: r.partNo})
			s = &r.j.Segments[len(r.j.Segments)-1]
		}
		s.Closed, s.EndNs = true, ev.TimeNs
		s.Bytes, s.SHA256 = n, digest
		r.save()
		emit("segment", map[string]any{"file": ev.Location, "bytes": s.Bytes, "end_ns": ev.TimeNs})
	case "caps":
		switch ev.Element {
		case "ovsrc":
			c := ParseCaps(ev.Value)
			if r.caps == nil {
				r.caps = &c
				part.SourceCaps = ev.Value
				if r.first == nil {
					r.first = &c
				} else if c.Width != r.first.Width || c.Height != r.first.Height {
					// A resumed session that selected another source or size cannot be joined.
					r.stop(fmt.Sprintf("resumed source is %dx%d but earlier parts are %dx%d", c.Width, c.Height, r.first.Width, r.first.Height))
				}
				r.save()
				note := fmt.Sprintf("source delivers frames at up to %s fps; output is constant %d fps", c.MaxFramerate, r.opt.FPS)
				if f, ok := Fraction(c.Framerate); ok && f == 0 {
					note = fmt.Sprintf("source is variable-rate (frames on damage, max %s); output is constant %d fps by repeating or dropping frames", c.MaxFramerate, r.opt.FPS)
				}
				emit("caps", map[string]any{"part": r.partNo, "source": c, "requested_fps": r.opt.FPS, "note": note})
				if err := CheckSourceCaps(c, r.opt.FPS, r.opt.ExpectSize); err != nil && r.refused == nil {
					r.refused = err
					r.stopPart()
				}
			} else if c.Width != r.caps.Width || c.Height != r.caps.Height {
				// Ambiguous source change: end the take rather than scale or crop silently.
				r.stop(fmt.Sprintf("source size changed from %dx%d to %dx%d", r.caps.Width, r.caps.Height, c.Width, c.Height))
			}
		case "ovout":
			if part.OutputCaps == "" {
				part.OutputCaps = ev.Value
				r.save()
				emit("caps", map[string]any{"part": r.partNo, "output": ParseCaps(ev.Value)})
			}
		}
	case "error":
		r.lastErr = ev.Value
		r.j.issue("part %d: %s", r.partNo, ev.Value)
		r.save()
	}
}

func (r *Recorder) stop(why string) {
	if r.stopWhy == "" {
		r.stopWhy = why
	}
	switch r.j.State {
	case StateRecording:
		r.j.State = StateStopping
		r.save()
		r.stopPart()
	case StatePausing, StatePaused: // the part is already closing or closed
		r.j.State = StateStopping
		r.save()
	}
}

func (r *Recorder) segmentBytes() int64 {
	var total int64
	for _, s := range r.j.Segments {
		total += s.Bytes
	}
	return total
}

// loop runs parts until stop. SIGUSR1 toggles pause; SIGINT, SIGTERM and SIGHUP stop.
func (r *Recorder) loop() {
	sigs := make(chan os.Signal, 4)
	signal.Notify(sigs, os.Interrupt, syscall.SIGTERM, syscall.SIGHUP, syscall.SIGUSR1)
	defer signal.Stop(sigs)
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	var recorded time.Duration // excluding pauses
	partStart := time.Now()
	var duration <-chan time.Time
	var killAt time.Time
	if err := r.startPart(); err != nil {
		r.refused = err
		return
	}
	for {
		if (r.j.State == StateStopping || r.refused != nil) && r.proc != nil && killAt.IsZero() {
			killAt = time.Now().Add(20 * time.Second)
		}
		var events chan GstEvent
		if r.proc != nil {
			events = r.proc.events
		}
		var closed <-chan struct{}
		if r.sess != nil {
			closed = r.sess.closed
		}
		select {
		case ev, ok := <-events:
			if !ok { // gst-launch exited: wait for it and decide what the exit means
				err := r.proc.cmd.Wait()
				r.proc.log.Close()
				r.proc = nil
				killAt = time.Time{}
				duration = nil
				part := r.j.part(r.partNo)
				part.Ended = nowMs()
				emit("cadence", map[string]any{"part": r.partNo, "videorate_dropped": part.Dropped, "videorate_duplicated": part.Duplicated})
				switch {
				case r.j.State == StatePausing:
				case r.refused != nil:
					part.EndReason = "refused"
					r.save()
					return
				case r.j.State == StateStopping:
					part.EndReason = "stop"
					r.save()
					return
				default:
					part.EndReason = "pipeline-ended"
					why := "the capture pipeline ended unexpectedly"
					if r.lastErr != "" {
						why += ": " + r.lastErr
					} else if err != nil {
						why += ": " + err.Error()
					}
					r.stopWhy = why
					r.j.State = StateStopping
					r.save()
					return
				}
				part.EndReason = "pause"
				r.j.State = StatePaused
				// End the portal session while paused: the compositor's sharing indicator goes
				// away and nothing on screen is available to the recorder until resume.
				r.closeSession()
				r.save()
				emit("paused", map[string]any{"part": r.partNo, "recorded_s": recorded.Seconds()})
				continue
			}
			// Startup can take hundreds of milliseconds. Measure the requested duration
			// from negotiated capture caps, excluding pipeline setup, pauses and EOS.
			if ev.Kind == "caps" && ev.Element == "ovsrc" && r.caps == nil && r.j.State == StateRecording {
				partStart = time.Now()
				if r.opt.Duration > 0 {
					duration = time.After(r.opt.Duration - recorded)
				}
			}
			r.handle(ev)
		case <-duration:
			duration = nil
			if r.j.State == StateRecording {
				r.stop("requested duration reached")
			}
		case s := <-sigs:
			if s == syscall.SIGUSR1 {
				switch r.j.State {
				case StateRecording:
					if r.caps != nil {
						recorded += time.Since(partStart)
					}
					duration = nil
					r.j.State = StatePausing
					r.save()
					r.stopPart()
					killAt = time.Now().Add(20 * time.Second)
				case StatePaused:
					if free, err := freeBytes(r.dir); err == nil && free < r.opt.Reserve+r.segmentBytes() {
						logf("not resuming: only %s free", human(free))
						emit("resume-refused", map[string]any{"free": free})
						continue
					}
					parent, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM, syscall.SIGHUP)
					ctx, cancel := context.WithTimeout(parent, 5*time.Minute)
					err := r.openSession(ctx)
					cancel()
					stop()
					if err == nil {
						partStart = time.Now()
						err = r.startPart()
					}
					if err != nil {
						r.stopWhy = "resume failed: " + err.Error()
						r.j.State = StateStopping
						r.save()
						return
					}
					emit("resumed", map[string]any{"part": r.partNo})
				}
				continue
			}
			r.stop("stop requested by " + s.String())
			if r.proc == nil {
				return
			}
			killAt = time.Now().Add(20 * time.Second)
		case <-closed:
			r.sess.closed = nil
			r.j.issue("the portal session was closed by the compositor or user")
			r.stop("portal session closed")
			if r.proc == nil {
				return
			}
			killAt = time.Now().Add(20 * time.Second)
		case <-tick.C:
			if !killAt.IsZero() && time.Now().After(killAt) && r.proc != nil {
				r.j.issue("pipeline did not finalise within 20 s and was killed; its last segment may be truncated")
				r.proc.cmd.Process.Kill()
				killAt = time.Time{}
			}
			if r.j.State == StateRecording {
				if free, err := freeBytes(r.dir); err == nil && free < r.opt.Reserve+r.segmentBytes() {
					r.stop(fmt.Sprintf("free space fell to %s (reserve %s plus room to join %s)", human(free), human(r.opt.Reserve), human(r.segmentBytes())))
					killAt = time.Now().Add(20 * time.Second)
				} else if !r.flowing && time.Since(partStart) > r.opt.FirstFrame {
					r.stop(fmt.Sprintf("no video reached the muxer within %s of starting part %d", r.opt.FirstFrame, r.partNo))
					killAt = time.Now().Add(20 * time.Second)
				} else if stall := 3*r.opt.Segment + 5*time.Second; r.flowing && time.Since(r.lastFragment) > stall {
					r.stop(fmt.Sprintf("no segment closed for %s; capture stalled", stall))
					killAt = time.Now().Add(20 * time.Second)
				}
			}
		}
	}
}
