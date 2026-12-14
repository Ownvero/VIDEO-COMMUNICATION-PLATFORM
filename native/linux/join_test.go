package main

import (
	"context"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// These tests generate real segments with GStreamer test sources in the same layout the recorder
// writes (Matroska, H.264 + FLAC, seg-PPP-NNNNN.mkv) and run the production join and recovery.

func needGst(t *testing.T) *Gst {
	t.Helper()
	g := NewGst()
	if _, err := exec.LookPath(g.Launch); err != nil {
		t.Skip("gst-launch-1.0 not installed")
	}
	if m := g.Missing(append(audioElements, "openh264enc", "videotestsrc", "audiotestsrc")...); len(m) > 0 {
		t.Skipf("GStreamer elements missing: %v", m)
	}
	if _, err := g.SelectAAC(); err != nil {
		t.Skip(err)
	}
	return g
}

// makePart records about frames/30 seconds of video with one FLAC track per audio entry. Sources
// are live (real time) because non-live test sources stalled splitmuxsink in one run here.
func makePart(t *testing.T, dir string, part, frames, audio int, freq int) {
	t.Helper()
	p := fmt.Sprintf("videotestsrc is-live=true num-buffers=%d pattern=ball ! video/x-raw,width=320,height=240,framerate=30/1"+
		" ! videoconvert ! video/x-raw,format=I420 ! openh264enc gop-size=30 ! h264parse ! queue ! sm.video", frames)
	for i := 0; i < audio; i++ {
		p += fmt.Sprintf(" audiotestsrc is-live=true num-buffers=%d samplesperbuffer=1600 freq=%d ! audio/x-raw,format=S16LE,rate=48000,channels=2"+
			" ! flacenc ! queue ! sm.audio_%d", frames, freq+100*i, i)
	}
	p += fmt.Sprintf(" splitmuxsink name=sm muxer-factory=matroskamux location=seg-%03d-%%05d.mkv max-size-time=1000000000 send-keyframe-requests=true", part)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, "gst-launch-1.0", append([]string{"-q"}, strings.Fields(p)...)...)
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("generate part %d: %v %s", part, err, out)
	}
}

func journalFor(t *testing.T, dir string, audio []string) *Journal {
	t.Helper()
	j := &Journal{Version: 1, ID: filepath.Base(dir), State: StateRecording, Request: Request{FPS: 30}, Audio: audio}
	files, _ := filepath.Glob(filepath.Join(dir, "seg-*.mkv"))
	for _, f := range files {
		j.Segments = append(j.Segments, Segment{File: filepath.Base(f), Part: segmentPart(filepath.Base(f)), Closed: true})
	}
	if err := j.Save(dir); err != nil {
		t.Fatal(err)
	}
	return j
}

func TestJoinTwoPartsWithAudio(t *testing.T) {
	g := needGst(t)
	dir := t.TempDir()
	makePart(t, dir, 1, 75, 2, 440) // 2.5 s
	makePart(t, dir, 2, 60, 2, 440) // 2.0 s after a "pause"
	j := journalFor(t, dir, []string{"mic", "desktop"})
	// Independent live sources can start tens of milliseconds apart under load.
	// Read the actual source skew before the verified join removes the segments.
	second, err := Inspect(filepath.Join(dir, "seg-002-00000.mkv"))
	if err != nil {
		t.Fatal(err)
	}
	sourceSkew := second.Kind("audio")[0].First - second.Kind("video")[0].First
	rep, err := g.Join(dir, j, JoinOptions{FullDecode: true})
	if err != nil {
		t.Fatal(err)
	}
	r := rep.Result
	if r.Tracks[0].Samples != 135 || r.Tracks[0].Width != 320 || len(r.Tracks) != 3 {
		t.Fatalf("unexpected result: %+v", r)
	}
	if len(r.PartStarts) != 2 || math.Abs(r.PartStarts[1]-sourceSkew-2.5) > 1.0/audioRate {
		t.Fatalf("part 2 audio should start at 2.5 s plus %.6f s source skew, got %v", sourceSkew, r.PartStarts)
	}
	for _, tr := range r.Tracks[1:] {
		if tr.Duration < 4.4 || tr.Duration > 4.6 {
			t.Errorf("%s lasts %.3f s, expected about 4.5 s", tr.Kind, tr.Duration)
		}
	}
	for _, f := range []string{"take.mp4", "mic.m4a", "desktop.m4a", "poster.png"} {
		if _, err := os.Stat(filepath.Join(dir, f)); err != nil {
			t.Errorf("missing %s", f)
		}
	}
	if left, _ := filepath.Glob(filepath.Join(dir, "seg-*.mkv")); len(left) != 0 || !r.SegmentsDel {
		t.Errorf("verified segments should be removed, left %v", left)
	}
	if left, _ := filepath.Glob(filepath.Join(dir, ".staging-*")); len(left) != 0 {
		t.Errorf("staging files left: %v", left)
	}
	j2, _ := LoadJournal(dir)
	if j2.State != StateComplete || j2.Result == nil {
		t.Fatalf("journal not complete: %s", j2.State)
	}
}

func TestCorruptSegmentIsSkippedAndKept(t *testing.T) {
	g := needGst(t)
	dir := t.TempDir()
	makePart(t, dir, 1, 90, 0, 0)
	j := journalFor(t, dir, nil)
	bad := filepath.Join(dir, "seg-001-00001.mkv")
	os.WriteFile(bad, []byte("not a matroska file at all"), 0o644)
	rep, err := g.Join(dir, j, JoinOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if rep.Result.Tracks[0].Samples != 60 || len(rep.Result.Skipped) != 1 {
		t.Fatalf("expected 60 frames from 2 good segments and 1 skip: %+v", rep.Result)
	}
	if _, err := os.Stat(bad); err != nil {
		t.Fatal("a skipped segment must never be deleted")
	}
}

func TestRecoveryUsesTruncatedOpenSegment(t *testing.T) {
	g := needGst(t)
	root := t.TempDir()
	dir := filepath.Join(root, "take-test")
	os.Mkdir(dir, 0o700)
	makePart(t, dir, 1, 90, 1, 440)
	j := journalFor(t, dir, []string{"mic"})
	// Simulate a crash: the last segment was never journaled as closed and lost its tail.
	last := "seg-001-00002.mkv"
	j.Segments = j.Segments[:2]
	j.Save(dir)
	full, _ := os.ReadFile(filepath.Join(dir, last))
	os.WriteFile(filepath.Join(dir, last), full[:len(full)*2/3], 0o644)
	info, err := Inspect(filepath.Join(dir, last))
	if err != nil || !info.Truncated {
		t.Fatalf("truncated segment not detected: %v %+v", err, info)
	}
	failed, err := g.Recover(root, JoinOptions{FullDecode: true, KeepSegments: true}, t.Logf)
	if err != nil || failed != 0 {
		t.Fatalf("recover: %d %v", failed, err)
	}
	j2, _ := LoadJournal(dir)
	if j2.State != StateComplete {
		t.Fatalf("state %s, issues %v", j2.State, j2.Issues)
	}
	frames := j2.Result.Tracks[0].Samples
	if frames <= 60 || frames >= 90 {
		t.Fatalf("expected the closed 60 frames plus part of the open segment, got %d", frames)
	}
	if _, err := os.Stat(filepath.Join(dir, last)); err != nil {
		t.Fatal("--keep-segments must keep segments")
	}
}

func TestRecoverySkipsLockedAndCompletesPromotedTake(t *testing.T) {
	g := needGst(t)
	root := t.TempDir()
	live := filepath.Join(root, "take-live")
	os.Mkdir(live, 0o700)
	makePart(t, live, 1, 30, 0, 0)
	journalFor(t, live, nil)
	lock, err := lockTake(live)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Release()
	if failed, err := g.Recover(root, JoinOptions{}, t.Logf); err != nil || failed != 0 {
		t.Fatal(failed, err)
	}
	if j, _ := LoadJournal(live); j.State != StateRecording {
		t.Fatal("a take locked by a live recorder was touched")
	}

	// Crash after promotion but before the journal recorded completion.
	done := filepath.Join(root, "take-promoted")
	os.Mkdir(done, 0o700)
	makePart(t, done, 1, 45, 0, 0)
	j := journalFor(t, done, nil)
	if _, err := g.Join(done, j, JoinOptions{KeepSegments: true}); err != nil {
		t.Fatal(err)
	}
	j.State, j.Result = StateJoining, nil
	j.Save(done)
	if failed, err := g.Recover(root, JoinOptions{}, t.Logf); err != nil || failed != 0 {
		t.Fatal(failed, err)
	}
	if j, _ := LoadJournal(done); j.State != StateComplete || j.Result.Tracks[0].Samples != 45 || j.Result.Movie != "take.mp4" || j.Result.Poster != "poster.png" {
		t.Fatalf("promoted take not completed: %+v", j)
	}

	empty := filepath.Join(root, "take-empty")
	os.Mkdir(empty, 0o700)
	(&Journal{Version: 1, State: StateStarting, Request: Request{FPS: 30}}).Save(empty)
	g.Recover(root, JoinOptions{}, t.Logf)
	if _, err := os.Stat(empty); !os.IsNotExist(err) {
		t.Fatal("a take without media should be removed")
	}
}

func TestJoinRefusesWithoutSpaceAndKeepsSegments(t *testing.T) {
	g := needGst(t)
	dir := t.TempDir()
	makePart(t, dir, 1, 30, 0, 0)
	j := journalFor(t, dir, nil)
	_, err := g.Join(dir, j, JoinOptions{ReserveBytes: 1 << 62})
	if err == nil || !strings.Contains(err.Error(), "segments kept") {
		t.Fatalf("expected a space refusal: %v", err)
	}
	if left, _ := filepath.Glob(filepath.Join(dir, "seg-*.mkv")); len(left) == 0 {
		t.Fatal("segments deleted after refusal")
	}
}
