package main

import (
	"context"
	"errors"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

type JoinOptions struct {
	FullDecode   bool
	KeepSegments bool
	ReserveBytes int64 // free space that must remain after the joined copy is written
}

type JoinReport struct {
	Result  *Result
	Skipped map[string]string // segment -> reason it was not joined (kept on disk)
}

var outputNames = map[string]string{"movie": "take.mp4", "mic": "mic.m4a", "desktop": "desktop.m4a", "poster": "poster.png"}

// segmentCandidates lists journaled segments plus any seg-*.mkv on disk. A crash can leave an
// open segment that was never journaled as closed; it is considered but checked more strictly.
func segmentCandidates(dir string, j *Journal) ([]string, error) {
	set := map[string]bool{}
	for _, s := range j.Segments {
		set[s.File] = true
	}
	matches, err := filepath.Glob(filepath.Join(dir, "seg-*.mkv"))
	if err != nil {
		return nil, err
	}
	for _, m := range matches {
		set[filepath.Base(m)] = true
	}
	var out []string
	for f := range set {
		if _, err := os.Stat(filepath.Join(dir, f)); err == nil {
			out = append(out, f)
		}
	}
	sort.Strings(out) // seg-PPP-NNNNN.mkv sorts in recording order
	return out, nil
}

func segmentPart(file string) int {
	var part, n int
	if _, err := fmt.Sscanf(file, "seg-%03d-%05d.mkv", &part, &n); err != nil {
		return 0
	}
	return part
}

// checkSegment decides whether a segment can be joined. Segments not journaled as closed are
// additionally demuxed by GStreamer, because a crash may have cut them at any byte.
func (g *Gst) checkSegment(dir, file string, closed bool, audioTracks int) (*MediaInfo, error) {
	info, err := Inspect(filepath.Join(dir, file))
	if err != nil {
		return nil, err
	}
	v := info.Kind("video")
	if len(v) != 1 || v[0].Codec != "h264" || v[0].Samples == 0 {
		return nil, fmt.Errorf("expected one non-empty H.264 video track")
	}
	a := info.Kind("audio")
	if len(a) != audioTracks {
		return nil, fmt.Errorf("has %d audio tracks, journal expects %d", len(a), audioTracks)
	}
	for _, t := range a {
		if t.Codec != "flac" || t.Samples == 0 {
			return nil, fmt.Errorf("expected non-empty FLAC audio, found %s with %d blocks", t.Codec, t.Samples)
		}
	}
	if closed && info.Truncated {
		return nil, fmt.Errorf("journaled as closed but the file is truncated")
	}
	if !closed {
		desc := fmt.Sprintf("filesrc location=%s ! matroskademux name=d d.video_0 ! queue ! fakesink sync=false", file)
		for i := 0; i < audioTracks; i++ {
			desc += fmt.Sprintf(" d.audio_%d ! queue ! fakesink sync=false", i)
		}
		if out, err := g.run(dir, 2*time.Minute, strings.Fields(desc)...); err != nil {
			return nil, fmt.Errorf("GStreamer cannot demux it: %s", lastLine(out))
		}
	}
	return info, nil
}

func (g *Gst) run(dir string, timeout time.Duration, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	if len(args) == 0 || args[0] != "-q" {
		args = append([]string{"-q"}, args...)
	}
	cmd := exec.CommandContext(ctx, g.Launch, args...)
	cmd.Dir = dir
	out, err := cmd.CombinedOutput()
	if err == nil && strings.Contains(string(out), "ERROR:") {
		err = errors.New("pipeline reported an error")
	}
	return string(out), err
}

// partPlan describes the verified segments of one recording part (one portal session between
// start or resume and pause or stop).
type partPlan struct {
	index  int
	files  []string
	frames int64
	// Times from the first segment of the part, in that part's own pipeline clock.
	videoFirst float64
	minFirst   float64 // earliest buffer of any track; splitmuxsrc rebases the part to it
}

type expectation struct {
	video  int64
	width  int
	height int
	fps    int
	parts  []*partPlan
}

// Join concatenates every decodable segment, verifies the staged result and only then promotes
// it. Segments are never deleted unless the promoted files verified and the journal recorded it.
func (g *Gst) Join(dir string, j *Journal, opt JoinOptions) (*JoinReport, error) {
	report := &JoinReport{Skipped: map[string]string{}}
	files, err := segmentCandidates(dir, j)
	if err != nil {
		return nil, err
	}
	exp := expectation{fps: j.Request.FPS}
	byPart := map[int]*partPlan{}
	var bytes int64
	for _, f := range files {
		seg := j.segment(f)
		closed := seg != nil && seg.Closed
		info, err := g.checkSegment(dir, f, closed, len(j.Audio))
		if err != nil {
			report.Skipped[f] = err.Error()
			continue
		}
		v := info.Kind("video")[0]
		if exp.width == 0 {
			exp.width, exp.height = v.Width, v.Height
		} else if v.Width != exp.width || v.Height != exp.height {
			report.Skipped[f] = fmt.Sprintf("size %dx%d differs from %dx%d", v.Width, v.Height, exp.width, exp.height)
			continue
		}
		n := segmentPart(f)
		if n == 0 {
			report.Skipped[f] = "unrecognised segment name"
			continue
		}
		p := byPart[n]
		if p == nil {
			p = &partPlan{index: n, videoFirst: v.First, minFirst: v.First}
			for _, a := range info.Kind("audio") {
				p.minFirst = math.Min(p.minFirst, a.First)
			}
			byPart[n] = p
			exp.parts = append(exp.parts, p)
		}
		p.files = append(p.files, f)
		p.frames += v.Samples
		exp.video += v.Samples
		st, _ := os.Stat(filepath.Join(dir, f))
		bytes += st.Size()
	}
	for f, why := range report.Skipped {
		j.issue("segment %s not joined and kept on disk: %s", f, why)
	}
	if len(exp.parts) == 0 {
		return report, fmt.Errorf("no decodable segments in %s", dir)
	}
	if exp.fps <= 0 {
		return report, fmt.Errorf("journal has no frame rate")
	}

	movie := filepath.Join(dir, outputNames["movie"])
	if _, err := os.Stat(movie); err == nil {
		// A previous run promoted the outputs but crashed before recording completion.
		final := map[string]string{"movie": outputNames["movie"], "poster": outputNames["poster"]}
		for _, k := range j.Audio {
			final[k] = outputNames[k]
		}
		res, err := g.verify(dir, final, j, exp, opt.FullDecode)
		if err != nil {
			return report, fmt.Errorf("existing %s failed verification: %w (segments kept)", outputNames["movie"], err)
		}
		return g.finish(dir, j, res, exp, report, opt)
	}

	free, err := freeBytes(dir)
	if err == nil && free < bytes+opt.ReserveBytes {
		return report, fmt.Errorf("joining needs about %s free but %s is available; segments kept, free space and run recover",
			human(bytes+opt.ReserveBytes), human(free))
	}
	var aac AACEncoder
	if len(j.Audio) > 0 {
		if aac, err = g.SelectAAC(); err != nil {
			return report, err
		}
	}

	j.State = StateJoining
	if err := j.Save(dir); err != nil {
		return report, err
	}
	link := filepath.Join(dir, ".join")
	os.RemoveAll(link)
	defer os.RemoveAll(link)
	var globs []string
	for _, p := range exp.parts {
		sub := filepath.Join(link, fmt.Sprintf("p%03d", p.index))
		if err := os.MkdirAll(sub, 0o700); err != nil {
			return report, err
		}
		for i, f := range p.files {
			if err := os.Symlink(filepath.Join("..", "..", f), filepath.Join(sub, fmt.Sprintf("%06d.mkv", i))); err != nil {
				return report, err
			}
		}
		globs = append(globs, fmt.Sprintf(".join/p%03d/*.mkv", p.index))
	}
	staging := map[string]string{"movie": ".staging-" + outputNames["movie"], "poster": ".staging-" + outputNames["poster"]}
	for _, k := range j.Audio {
		staging[k] = ".staging-" + outputNames[k]
	}
	videoOnly := ".staging-video.mp4"
	defer func() {
		for _, s := range staging {
			os.Remove(filepath.Join(dir, s))
		}
		os.Remove(filepath.Join(dir, videoOnly))
		for _, k := range append([]string{"movie"}, j.Audio...) {
			os.Remove(filepath.Join(dir, ".faststart-"+k))
		}
	}()

	// GStreamer passes run far faster than real time; a generous limit still stops a stalled
	// pipeline from hanging stop or recovery. Segments are kept if it is reached.
	limit := 5*time.Minute + 2*time.Duration(float64(exp.video)/float64(exp.fps)*float64(time.Second))
	// Pass 1: video, copied. Its sample table tells where each part landed.
	if out, err := g.run(dir, limit, VideoJoinPipeline(globs, len(j.Audio), videoOnly)...); err != nil {
		return report, fmt.Errorf("video join failed (%v): %s; segments kept", err, lastLine(out))
	}
	vinfo, err := Inspect(filepath.Join(dir, videoOnly))
	if err != nil {
		return report, fmt.Errorf("joined video unreadable: %w; segments kept", err)
	}
	vt := vinfo.Kind("video")
	if len(vt) != 1 || vt[0].Samples != exp.video || int64(len(vt[0].Starts)) != exp.video {
		return report, fmt.Errorf("joined video has the wrong frame count; segments kept")
	}
	// Pass 2: each audio track decoded from FLAC and placed against its part's first video frame.
	var offsets []int64
	var index int64
	for _, p := range exp.parts {
		start := vt[0].Starts[index] // where this part's first frame sits in the joined video
		index += p.frames
		// splitmuxsrc timestamps the part from its earliest buffer; shift so the part's
		// first video frame lands on start. Audio keeps its measured lead or lag.
		offsets = append(offsets, int64(math.Round((start-(p.videoFirst-p.minFirst))*1e9)))
	}
	var audioFiles []string
	for i, kind := range j.Audio {
		args := AudioJoinPipeline(globs, i, len(j.Audio), offsets, aac, staging[kind], ".faststart-"+kind)
		if out, err := g.run(dir, limit, args...); err != nil {
			return report, fmt.Errorf("%s audio join failed (%v): %s; segments kept", kind, err, lastLine(out))
		}
		audioFiles = append(audioFiles, staging[kind])
	}
	// Pass 3: final MP4 with the copied video and every AAC track.
	if out, err := g.run(dir, limit, MuxPipeline(videoOnly, audioFiles, staging["movie"], ".faststart-movie")...); err != nil {
		return report, fmt.Errorf("final mux failed (%v): %s; segments kept", err, lastLine(out))
	}
	res, err := g.verify(dir, staging, j, exp, opt.FullDecode)
	if err != nil {
		return report, fmt.Errorf("joined output failed verification: %w; segments kept", err)
	}
	for _, o := range offsets {
		res.PartStarts = append(res.PartStarts, float64(o)/1e9)
	}
	for k, s := range staging {
		if err := syncFile(filepath.Join(dir, s)); err != nil {
			return report, err
		}
		if err := os.Rename(filepath.Join(dir, s), filepath.Join(dir, outputNames[k])); err != nil {
			return report, err
		}
	}
	if err := syncDir(dir); err != nil {
		return report, err
	}
	res.Movie = outputNames["movie"]
	res.Poster = outputNames["poster"]
	for i := range res.Tracks {
		res.Tracks[i].File = strings.TrimPrefix(res.Tracks[i].File, ".staging-")
	}
	return g.finish(dir, j, res, exp, report, opt)
}

func (g *Gst) finish(dir string, j *Journal, res *Result, exp expectation, report *JoinReport, opt JoinOptions) (*JoinReport, error) {
	var joined []string
	for _, p := range exp.parts {
		joined = append(joined, p.files...)
	}
	res.Segments = len(joined)
	for f := range report.Skipped {
		res.Skipped = append(res.Skipped, f)
	}
	sort.Strings(res.Skipped)
	res.VerifiedAt = nowMs()
	j.Result = res
	j.State = StateComplete
	if err := j.Save(dir); err != nil {
		return report, err
	}
	if !opt.KeepSegments {
		for _, f := range joined {
			os.Remove(filepath.Join(dir, f))
		}
		syncDir(dir)
		res.SegmentsDel = true
		if err := j.Save(dir); err != nil {
			return report, err
		}
	}
	report.Result = res
	return report, nil
}

// verify inspects staged outputs: the video frame count must equal the sum over joined segments,
// the size must match, every requested audio track must be present with a plausible duration, the
// first video frame must decode and, optionally, every stream must decode completely.
func (g *Gst) verify(dir string, files map[string]string, j *Journal, exp expectation, full bool) (*Result, error) {
	res := &Result{FullDecode: full}
	m, err := Inspect(filepath.Join(dir, files["movie"]))
	if err != nil {
		return nil, err
	}
	v := m.Kind("video")
	if len(v) != 1 || v[0].Codec != "h264" {
		return nil, fmt.Errorf("movie must contain one H.264 video track")
	}
	if v[0].Samples != exp.video {
		return nil, fmt.Errorf("movie has %d video frames but the segments hold %d", v[0].Samples, exp.video)
	}
	if v[0].Width != exp.width || v[0].Height != exp.height {
		return nil, fmt.Errorf("movie is %dx%d but segments are %dx%d", v[0].Width, v[0].Height, exp.width, exp.height)
	}
	nominal := float64(exp.video) / float64(exp.fps)
	if math.Abs(v[0].Duration-nominal) > 0.25+0.01*nominal {
		return nil, fmt.Errorf("video lasts %.3f s but %d frames at %d fps is %.3f s", v[0].Duration, exp.video, exp.fps, nominal)
	}
	res.Tracks = append(res.Tracks, TrackResult{Kind: "video", File: files["movie"], Codec: "h264",
		Samples: v[0].Samples, Duration: v[0].Duration, Width: v[0].Width, Height: v[0].Height})
	a := m.Kind("audio")
	if len(a) != len(j.Audio) {
		return nil, fmt.Errorf("movie has %d audio tracks, expected %d", len(a), len(j.Audio))
	}
	for i, kind := range j.Audio {
		if a[i].Codec != "aac" || a[i].Samples == 0 {
			return nil, fmt.Errorf("%s track is empty or not AAC", kind)
		}
		sep, err := Inspect(filepath.Join(dir, files[kind]))
		if err != nil {
			return nil, err
		}
		sa := sep.Kind("audio")
		if len(sep.Tracks) != 1 || len(sa) != 1 || sa[0].Samples != a[i].Samples {
			return nil, fmt.Errorf("%s does not hold the same %d AAC packets as the movie", files[kind], a[i].Samples)
		}
		if math.Abs(sa[0].Duration-v[0].Duration) > 0.25+0.01*v[0].Duration {
			j.issue("%s lasts %.3f s while video lasts %.3f s", kind, sa[0].Duration, v[0].Duration)
		}
		res.Tracks = append(res.Tracks, TrackResult{Kind: kind, File: files[kind], Codec: sa[0].Codec,
			Samples: sa[0].Samples, Duration: sa[0].Duration})
	}
	desc := fmt.Sprintf("filesrc location=%s ! qtdemux name=d d.video_0 ! queue ! decodebin ! videoconvert ! pngenc snapshot=true ! filesink location=%s",
		files["movie"], files["poster"])
	if out, err := g.run(dir, 2*time.Minute, strings.Fields(desc)...); err != nil {
		return nil, fmt.Errorf("first video frame does not decode: %s", lastLine(out))
	}
	if st, err := os.Stat(filepath.Join(dir, files["poster"])); err != nil || st.Size() == 0 {
		return nil, fmt.Errorf("first video frame does not decode: no poster written")
	}
	if full {
		desc := fmt.Sprintf("filesrc location=%s ! qtdemux name=d d.video_0 ! queue ! decodebin ! fakesink sync=false", files["movie"])
		for i := range j.Audio {
			desc += fmt.Sprintf(" d.audio_%d ! queue ! decodebin ! fakesink sync=false", i)
		}
		limit := 5*time.Minute + 2*time.Duration(float64(exp.video)/float64(exp.fps)*float64(time.Second))
		if out, err := g.run(dir, limit, strings.Fields(desc)...); err != nil {
			return nil, fmt.Errorf("full decode failed: %s", lastLine(out))
		}
	}
	return res, nil
}

func human(b int64) string {
	switch {
	case b >= 1<<30:
		return fmt.Sprintf("%.1f GiB", float64(b)/(1<<30))
	case b >= 1<<20:
		return fmt.Sprintf("%.1f MiB", float64(b)/(1<<20))
	}
	return fmt.Sprintf("%d KiB", b>>10)
}

// Recover finishes every take under root that is not complete and not locked by a live recorder.
func (g *Gst) Recover(root string, opt JoinOptions, log func(string, ...any)) (failed int, err error) {
	dirs, err := filepath.Glob(filepath.Join(root, "take-*"))
	if err != nil {
		return 0, err
	}
	sort.Strings(dirs)
	for _, dir := range dirs {
		j, err := LoadJournal(dir)
		if err != nil {
			log("%s: %v", dir, err)
			failed++
			continue
		}
		if j.State == StateComplete || j.State == StateCancelled {
			continue
		}
		lock, err := lockTake(dir)
		if err != nil {
			log("%s: skipped: %v", filepath.Base(dir), err)
			continue
		}
		files, _ := segmentCandidates(dir, j)
		if len(files) == 0 {
			log("%s: no media was written; removing the empty take", filepath.Base(dir))
			lock.Release()
			os.RemoveAll(dir)
			continue
		}
		j.issue("recovered after interruption in state %q", j.State)
		report, err := g.Join(dir, j, opt)
		if err != nil {
			j.State = StateFailed
			j.issue("recovery failed: %v", err)
			j.Save(dir)
			log("%s: recovery failed: %v", filepath.Base(dir), err)
			failed++
		} else {
			log("%s: recovered %s from %d segments (%d skipped)", filepath.Base(dir), report.Result.Movie,
				report.Result.Segments, len(report.Result.Skipped))
			emit("recovered", map[string]any{"take": dir, "result": report.Result, "issues": j.Issues})
		}
		lock.Release()
	}
	return failed, nil
}
