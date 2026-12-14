package main

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestGStreamer126FragmentAndJournalSeal(t *testing.T) {
	dir := t.TempDir()
	name := "seg-001-00000.mkv"
	path := filepath.Join(dir, name)
	if err := os.WriteFile(path, []byte("abcd"), 0600); err != nil {
		t.Fatal(err)
	}
	r := Recorder{j: &Journal{Version: 1, State: StateRecording}, dir: dir, partNo: 1}
	for _, kind := range []string{"opened", "closed"} {
		line := fmt.Sprintf("splitmuxsink-fragment-%s, fragment-id=(uint)0, location=(string)%s, running-time=(guint64)3800000000, sink=(GstElement)...", kind, name)
		ev, ok := ParseGstLine(line)
		if !ok || ev.Kind != kind || ev.Location != name {
			t.Fatalf("fragment lost: %q", line)
		}
		r.handle(ev)
	}
	j, err := LoadJournal(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(j.Segments) != 1 || !j.Segments[0].Closed || j.Segments[0].Bytes != 4 || len(j.Segments[0].SHA256) != 64 {
		t.Fatalf("%+v", j.Segments)
	}
	if _, err := verifySegment(path, &j.Segments[0]); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("abed"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := verifySegment(path, &j.Segments[0]); err == nil || !strings.Contains(err.Error(), "SHA-256") {
		t.Fatalf("same-size damage undetected: %v", err)
	}
}

func TestUnflushedSegmentNeverMarkedClosed(t *testing.T) {
	r := Recorder{j: &Journal{Version: 1, State: StateRecording}, dir: t.TempDir(), partNo: 1}
	r.handle(GstEvent{Kind: "closed", Location: "seg-001-00000.mkv"})
	if r.refused == nil || r.j.State != StateStopping || len(r.j.Segments) != 0 {
		t.Fatalf("%+v", r.j)
	}
}

func TestRecoveryKeepsStaleMovieAndUnrelatedFiles(t *testing.T) {
	root := filepath.Join(t.TempDir(), "[takes]")
	dir := filepath.Join(root, "take-test")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := (&Journal{Version: 1, State: StateJoining}).Save(dir); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"take.mp4", "notes.txt"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("preserve"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if n, err := NewGst().Recover(root, JoinOptions{}, t.Logf); err != nil || n != 1 {
		t.Fatalf("%d failed, err %v", n, err)
	}
	for _, name := range []string{"take.mp4", "notes.txt"} {
		if b, err := os.ReadFile(filepath.Join(dir, name)); err != nil || string(b) != "preserve" {
			t.Fatalf("%s lost: %v", name, err)
		}
	}
}

func TestRecoveryRejectsUntrustedJournalPaths(t *testing.T) {
	dir := t.TempDir()
	seg := Segment{File: "seg-001-00000.mkv", Part: 1}
	for _, j := range []Journal{
		{Audio: []string{"../other"}}, {Audio: []string{"mic", "mic"}},
		{Segments: []Segment{{File: "../seg-001-00000.mkv", Part: 1}}},
		{Segments: []Segment{{File: "seg-001-00000.mkv", Part: 2}}},
		{Segments: []Segment{seg, seg}},
	} {
		if _, err := segmentCandidates(dir, &j); err == nil {
			t.Fatalf("accepted %+v", j)
		}
	}
}

func TestRecoveryRefusesLinks(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(t.TempDir(), "outside")
	if err := os.WriteFile(file, []byte("content"), 0600); err != nil {
		t.Fatal(err)
	}
	for i, link := range []func(string, string) error{os.Symlink, os.Link} {
		path := filepath.Join(dir, fmt.Sprintf("seg-001-%05d.mkv", i))
		if err := link(file, path); err != nil {
			t.Fatal(err)
		}
		if _, err := verifySegment(path, nil); err == nil {
			t.Fatalf("accepted linked file %s", path)
		}
	}
	if err := os.Symlink(file, filepath.Join(dir, "take.lock")); err != nil {
		t.Fatal(err)
	}
	if l, err := lockTake(dir); err == nil {
		l.Release()
		t.Fatal("followed a symlink lock")
	}
}

func TestLongTakeSegmentOrdering(t *testing.T) {
	var segments []Segment
	for _, file := range []string{"seg-1000-00000.mkv", "seg-999-100000.mkv", "seg-999-99999.mkv"} {
		segments = append(segments, Segment{File: file, Part: segmentPart(file)})
	}
	files, err := segmentCandidates(t.TempDir(), &Journal{Segments: segments})
	if err != nil || len(files) != 3 || files[0] != "seg-999-99999.mkv" || files[2] != "seg-1000-00000.mkv" {
		t.Fatalf("%v %v", files, err)
	}
}

func TestMissingSegmentReportedWithAllSurvivorsRetained(t *testing.T) {
	g := needGst(t)
	dir := t.TempDir()
	makePart(t, dir, 1, 70, 0, 0)
	j := journalFor(t, dir, nil)
	missing := j.Segments[1].File
	if err := os.Remove(filepath.Join(dir, missing)); err != nil {
		t.Fatal(err)
	}
	report, err := g.Join(dir, j, JoinOptions{FullDecode: true})
	if err != nil {
		t.Fatal(err)
	}
	if len(report.Result.Skipped) != 1 || report.Result.Skipped[0] != missing || report.Result.SegmentsDel {
		t.Fatalf("%+v", report.Result)
	}
	if _, err := os.Stat(filepath.Join(dir, j.Segments[0].File)); err != nil {
		t.Fatal(err)
	}
}

func TestResumeIdentity(t *testing.T) {
	a := StreamInfo{ID: "a", SourceType: "monitor", Width: 1920, Height: 1080}
	b := a
	b.ID = "b"
	if checkResume(a, b, true, true) == nil {
		t.Fatal("accepted a different ID")
	}
	b = a
	b.Width = 1280
	if checkResume(a, b, true, true) == nil {
		t.Fatal("accepted a different size")
	}
	if err := checkResume(a, a, false, false); err != nil {
		t.Fatal(err)
	}
	a.ID = ""
	if checkResume(a, a, false, false) == nil || checkResume(a, a, true, false) != nil || checkResume(a, a, false, true) != nil {
		t.Fatal("unexpected restore policy")
	}
}

func TestRejectNonfiniteSizes(t *testing.T) {
	for _, s := range []string{"NaN", "+Inf", "9999999999999G", "9223372036854775808"} {
		if _, err := parseBytes(s); err == nil {
			t.Fatalf("accepted %q", s)
		}
	}
}

func TestPCMTruncation(t *testing.T) {
	for _, n := range []int{1, 2, 3} {
		tl := newTimeline(io.Discard)
		if _, err := tl.place(bytes.NewReader(make([]byte, 4+n)), 0, 0, 2); err != io.ErrUnexpectedEOF {
			t.Fatalf("partial PCM sample (%d bytes) ignored: %v", n, err)
		}
	}
}

func TestCaptureQueueAndCadence(t *testing.T) {
	args := strings.Join(PartPipeline(PartSpec{FPS: 30, Encoder: encoders[2]}), " ")
	if !strings.Contains(args, "max-size-buffers=8 max-size-bytes=134217728") || !strings.Contains(args, "videorate name=ovrate silent=false") {
		t.Fatal(args)
	}
	r := Recorder{j: &Journal{Parts: []Part{{Index: 1}}}, partNo: 1}
	for _, line := range []string{"/GstPipeline:pipeline0/GstVideoRate:ovrate: drop = 3", "/GstPipeline:pipeline0/GstVideoRate:ovrate: duplicate = 7"} {
		ev, ok := ParseGstLine(line)
		if !ok {
			t.Fatalf("lost cadence notification %q", line)
		}
		r.handle(ev)
	}
	if r.j.Parts[0].Dropped != 3 || r.j.Parts[0].Duplicated != 7 {
		t.Fatal(r.j.Parts)
	}
}

func TestCFRVideoTrackUsesFrameTicks(t *testing.T) {
	for _, fps := range []int{30, 60} {
		p := strings.Join(VideoJoinPipeline([]string{".join/x/*.mkv"}, 0, fps, "v.mp4"), " ")
		if !strings.Contains(p, fmt.Sprintf("trak-timescale=%d movie-timescale=%d", fps, fps)) {
			t.Fatal(p)
		}
	}
}

func TestDecodedCountIndependentOfSampleTable(t *testing.T) {
	g := needGst(t)
	args := strings.Fields("videotestsrc num-buffers=5 ! identity name=ovcount silent=false ! fakesink sync=false")
	if err := g.countDecoded(t.TempDir(), time.Minute, 5, args); err != nil {
		t.Fatal(err)
	}
	if err := g.countDecoded(t.TempDir(), time.Minute, 6, args); err == nil || !strings.Contains(err.Error(), "decoded 5") {
		t.Fatalf("missing frame not detected: %v", err)
	}
}

func TestAlignedAudioPeakExcludesTrim(t *testing.T) {
	tl := newTimeline(io.Discard)
	if _, err := tl.place(bytes.NewReader([]byte{0, 128, 0, 0, 1, 0, 255, 255}), -1, 0, 1); err != nil || tl.peak != 1 {
		t.Fatalf("trimmed peak %d: %v", tl.peak, err)
	}
	if _, err := tl.place(bytes.NewReader([]byte{0, 0, 0, 128}), 1, 1, 2); err != nil || tl.peak != 32768 {
		t.Fatalf("full negative amplitude %d: %v", tl.peak, err)
	}
}

func TestVideoTimescaleNormalisation(t *testing.T) {
	f, err := os.CreateTemp(t.TempDir(), "stts")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	// One timing run covering six hours at 60 fps, with an invalid duration.
	var data [16]byte
	binary.BigEndian.PutUint32(data[4:], 1)
	binary.BigEndian.PutUint32(data[8:], 1296000)
	if _, err = f.Write(data[:]); err != nil {
		t.Fatal(err)
	}
	if err = normaliseRuns(f, box{end: 16}, 1296000); err != nil {
		t.Fatal(err)
	}
	if _, err = f.ReadAt(data[:], 0); err != nil || binary.BigEndian.Uint32(data[12:]) != 1 {
		t.Fatalf("timing table: %v %v", data, err)
	}
	if normaliseRuns(f, box{end: 16}, 1296001) == nil || normaliseRuns(f, box{end: 15}, 1296000) == nil {
		t.Fatal("invalid sample or byte count accepted")
	}
}

func TestVideoTimescaleVersionWidths(t *testing.T) {
	for _, version := range []byte{0, 1} {
		f, err := os.CreateTemp(t.TempDir(), "mdhd")
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		width := 4 + 4*int(version)
		off := 8 + 2*width
		raw := make([]byte, off+width)
		raw[0] = version
		binary.BigEndian.PutUint32(raw[off-4:], 30)
		if _, err = f.Write(raw); err != nil {
			t.Fatal(err)
		}
		b := box{typ: "mdhd", end: int64(len(raw))}
		if err = normaliseDuration(f, b, 30, 720); err != nil {
			t.Fatal(err)
		}
		if _, err = f.ReadAt(raw, 0); err != nil || binary.BigEndian.Uint32(raw[len(raw)-4:]) != 720 {
			t.Fatal(err, raw)
		}
		if normaliseDuration(f, b, 60, 720) == nil {
			t.Fatal("inconsistent timescale accepted")
		}
	}
}

func TestOnlyAShortSealedTailMayHaveNoNewAudioBlock(t *testing.T) {
	if shortTailFrames(30, true, true, true) != 3 || shortTailFrames(60, true, true, true) != 6 {
		t.Fatal("unexpected FLAC tail allowance")
	}
	for _, v := range [][3]bool{{false, true, true}, {true, false, true}, {true, true, false}} {
		if shortTailFrames(30, v[0], v[1], v[2]) != 0 {
			t.Fatalf("empty audio accepted in an unsafe position: %v", v)
		}
	}
}

func TestPulseClockWrapRepairsOnlyStagedCopy(t *testing.T) {
	j := &MediaInfo{Tracks: []TrackInfo{{Kind: "video", Last: 2.6}, {Kind: "audio", Codec: "flac", Samples: 21, First: 42949672.970, Last: 42949674.890}}, corrections: []clusterCorrection{{offset: 1, width: 5, value: pulseWrapMS + 10}}}
	if err := j.correctPulseWrap(); err != nil || math.Abs(j.Tracks[1].First-0.01) > 0.000001 {
		t.Fatal(err, j.Tracks)
	}
	dir := t.TempDir()
	file := "seg-003-00000.mkv"
	original := []byte{0xe7, 10, 0, 0, 0, 10, 0xff}
	if err := os.WriteFile(filepath.Join(dir, file), original, 0600); err != nil {
		t.Fatal(err)
	}
	staged := filepath.Join(dir, "copy")
	if err := stageSegment(dir, file, staged, j.corrections); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(staged)
	if err != nil || !bytes.Equal(data, []byte{0xe7, 0, 0, 0, 0, 10, 0xff}) {
		t.Fatal(err, data)
	}
	data, err = os.ReadFile(filepath.Join(dir, file))
	if err != nil || !bytes.Equal(data, original) {
		t.Fatal("original altered", err)
	}
	j.Tracks[1].First = 42949682.97
	if j.correctPulseWrap() == nil {
		t.Fatal("accepted unrelated invalid timeline")
	}
}

func TestPulseClockCapturePolicy(t *testing.T) {
	p := strings.Join(PartPipeline(PartSpec{FPS: 30, Encoder: encoders[2], Audio: []AudioInput{{Kind: "mic", Device: "default"}}}), " ")
	if !strings.Contains(p, "provide-clock=false slave-method=re-timestamp") {
		t.Fatal(p)
	}
}
