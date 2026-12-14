package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestJournalAtomicSaveAndLoad(t *testing.T) {
	dir := t.TempDir()
	j := &Journal{Version: 1, ID: "take-x", State: StateRecording, Request: Request{FPS: 30},
		Segments: []Segment{{File: "seg-001-00000.mkv", Part: 1, Closed: true, Bytes: 10}}}
	if err := j.Save(dir); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "."+journalName+".tmp")); !os.IsNotExist(err) {
		t.Fatalf("temporary journal left behind: %v", err)
	}
	got, err := LoadJournal(dir)
	if err != nil {
		t.Fatal(err)
	}
	if got.State != StateRecording || got.segment("seg-001-00000.mkv") == nil || !got.Segments[0].Closed {
		t.Fatalf("round trip lost data: %+v", got)
	}
	os.WriteFile(filepath.Join(dir, journalName), []byte(`{"version":2}`), 0o600)
	if _, err := LoadJournal(dir); err == nil {
		t.Fatal("accepted an unknown journal version")
	}
	os.WriteFile(filepath.Join(dir, journalName), []byte(`{"version":1,`), 0o600)
	if _, err := LoadJournal(dir); err == nil {
		t.Fatal("accepted a torn journal")
	}
}

func TestTakeLockIsExclusive(t *testing.T) {
	dir := t.TempDir()
	a, err := lockTake(dir)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := lockTake(dir); !errors.Is(err, errLocked) {
		t.Fatalf("second lock: %v", err)
	}
	a.Release()
	b, err := lockTake(dir)
	if err != nil {
		t.Fatalf("lock after release: %v", err)
	}
	b.Release()
}

func TestParseGstLine(t *testing.T) {
	ev, ok := ParseGstLine(`Got message #258 from element "sm" (element): splitmuxsink-fragment-closed, location=(string)seg-001-00001.mkv, running-time=(guint64)6002378327, sink=(GstElement)"\(GstFileSink\)\ sink";`)
	if !ok || ev.Kind != "closed" || ev.Location != "seg-001-00001.mkv" || ev.TimeNs != 6002378327 {
		t.Fatalf("fragment: %+v %v", ev, ok)
	}
	ev, ok = ParseGstLine(`/GstPipeline:pipeline0/GstCapsFilter:ovsrc.GstPad:src: caps = video/x-raw, format=(string)BGRx, width=(int)1280, height=(int)720, framerate=(fraction)0/1, max-framerate=(fraction)60/1`)
	if !ok || ev.Kind != "caps" || ev.Element != "ovsrc" {
		t.Fatalf("caps: %+v %v", ev, ok)
	}
	c := ParseCaps(ev.Value)
	if c.Width != 1280 || c.Height != 720 || c.Format != "BGRx" || c.Framerate != "0/1" || c.MaxFramerate != "60/1" {
		t.Fatalf("parsed caps: %+v", c)
	}
	if _, ok := ParseGstLine(`/GstPipeline:pipeline0/GstCapsFilter:ovsrc.GstPad:src: caps = NULL`); ok {
		t.Fatal("NULL caps reported")
	}
	ev, ok = ParseGstLine(`ERROR: from element /GstPipeline:pipeline0/GstPipeWireSrc:pipewiresrc0: stream error: target not found`)
	if !ok || ev.Kind != "error" || !strings.Contains(ev.Value, "target not found") {
		t.Fatalf("error: %+v", ev)
	}
}

func TestCheckSourceCapsNeverDowngradesSilently(t *testing.T) {
	src := Caps{Width: 1280, Height: 720, Framerate: "0/1", MaxFramerate: "30/1"}
	if err := CheckSourceCaps(src, 30, ""); err != nil {
		t.Fatalf("matching request refused: %v", err)
	}
	if err := CheckSourceCaps(src, 60, ""); err == nil || !strings.Contains(err.Error(), "at most 30/1") {
		t.Fatalf("60 fps over a 30 fps source: %v", err)
	}
	if err := CheckSourceCaps(src, 30, "1920x1080"); err == nil || !strings.Contains(err.Error(), "1280x720") {
		t.Fatalf("size mismatch: %v", err)
	}
	if err := CheckSourceCaps(Caps{Width: 1281, Height: 720}, 30, ""); err == nil {
		t.Fatal("odd width accepted")
	}
	// Variable-rate sources without an advertised maximum cannot be checked; the caps event says so.
	if err := CheckSourceCaps(Caps{Width: 1280, Height: 720, Framerate: "0/1", MaxFramerate: "0/1"}, 60, ""); err != nil {
		t.Fatalf("unknown maximum refused: %v", err)
	}
}

func TestPortalCapabilityChecks(t *testing.T) {
	wlr := PortalInfo{Version: 5, SourceTypes: SourceMonitor, CursorModes: CursorHidden | CursorEmbedded}
	if _, _, err := wlr.CheckRequest("monitor", "embedded"); err != nil {
		t.Fatal(err)
	}
	if _, _, err := wlr.CheckRequest("window", "embedded"); err == nil || !strings.Contains(err.Error(), "AvailableSourceTypes: monitor") {
		t.Fatalf("window on a monitor-only backend: %v", err)
	}
	if _, _, err := wlr.CheckRequest("monitor", "metadata"); err == nil {
		t.Fatal("metadata cursor accepted although the pipeline cannot draw it")
	}
	if _, _, err := (PortalInfo{Version: 1, SourceTypes: 3}).CheckRequest("monitor", "hidden"); err == nil {
		t.Fatal("version 1 accepted with a cursor mode")
	}
	if _, _, err := (PortalInfo{Version: 4, SourceTypes: 3, CursorModes: CursorHidden}).CheckRequest("window", "embedded"); err == nil {
		t.Fatal("unsupported cursor mode accepted")
	}
}

func TestEncoderSelection(t *testing.T) {
	installed := map[string]bool{"vah264enc": true, "openh264enc": true, "x264enc": true}
	broken := map[string]bool{"vah264enc": true}
	g := &Gst{exists: func(e string) bool { return installed[e] },
		works: func(e Encoder) error {
			if broken[e.Element] {
				return errors.New("no VA display")
			}
			return nil
		}}
	enc, notes, err := g.SelectEncoder("auto")
	if err != nil || enc.Element != "openh264enc" || len(notes) != 2 {
		t.Fatalf("auto should skip broken VA and missing VA-API: %v %v %v", enc.Element, notes, err)
	}
	if _, _, err := g.SelectEncoder("va"); err == nil {
		t.Fatal("explicit broken encoder must fail, not fall back")
	}
	if enc, _, err := g.SelectEncoder("x264"); err != nil || !strings.Contains(enc.Licence, "GPL") {
		t.Fatalf("x264 must be selectable and labelled GPL: %v %v", enc, err)
	}
	if _, _, err := g.SelectEncoder("nvenc"); err == nil {
		t.Fatal("unknown encoder accepted")
	}
	installed = map[string]bool{"x264enc": true}
	if enc, _, _ := g.SelectEncoder("auto"); enc.Element != "x264enc" {
		t.Fatalf("x264 is the last resort, got %q", enc.Element)
	}
}

func TestPipelinesQuoteNothingAndUseInheritedFd(t *testing.T) {
	args := PartPipeline(PartSpec{Node: 42, FPS: 30, Kbps: 4000, SegmentNs: 4e9, Encoder: encoders[2],
		Audio: []AudioInput{{"mic", "rig_mic"}, {"desktop", "rig_speaker.monitor"}}, Pattern: "seg-002-%05d.mkv", Keepalive: 66})
	s := strings.Join(args, " ")
	for _, want := range []string{"pipewiresrc fd=3 path=42", "framerate=30/1", "openh264enc gop-size=30",
		"device=rig_mic", "device=rig_speaker.monitor", "sm.audio_1", "flacenc", "location=seg-002-%05d.mkv", "max-size-time=4000000000"} {
		if !strings.Contains(s, want) {
			t.Errorf("part pipeline lacks %q: %s", want, s)
		}
	}
	a := strings.Join(AudioJoinPipeline([]string{".join/p001/*.mkv", ".join/p002/*.mkv"}, 1, 2, []int64{0, 4500000000},
		AACEncoder{Element: "voaacenc"}, "out.m4a", ".fs"), " ")
	for _, want := range []string{"sink_1::offset=4500000000", "s0.audio_1", "s1.audio_0 ! queue ! fakesink", "s1.video_0 ! queue ! fakesink"} {
		if !strings.Contains(a, want) {
			t.Errorf("audio join lacks %q: %s", want, a)
		}
	}
}

func TestParseBytes(t *testing.T) {
	for in, want := range map[string]int64{"512M": 512 << 20, "1G": 1 << 30, "1.5GiB": 3 << 29, "100": 100, "64k": 64 << 10} {
		if got, err := parseBytes(in); err != nil || got != want {
			t.Errorf("%s: %d %v", in, got, err)
		}
	}
	if _, err := parseBytes("lots"); err == nil {
		t.Error("accepted garbage")
	}
}

func TestSegmentPart(t *testing.T) {
	if segmentPart("seg-012-00003.mkv") != 12 || segmentPart("take.mp4") != 0 {
		t.Fatal("segment names misparsed")
	}
}
