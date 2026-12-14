package main

import (
	"bufio"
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
	seen := map[string]bool{}
	for _, k := range j.Audio {
		if (k != "mic" && k != "desktop") || seen[k] {
			return nil, fmt.Errorf("invalid audio track %q", k)
		}
		seen[k] = true
	}
	type order struct{ part, number int }
	set := map[string]order{}
	for _, s := range j.Segments {
		part, n := segmentNumber(s.File)
		if _, exists := set[s.File]; part == 0 || part != s.Part || exists {
			return nil, fmt.Errorf("invalid or duplicate journal segment %q", s.File)
		}
		set[s.File] = order{part, n}
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	for _, e := range entries {
		file := e.Name()
		if strings.HasPrefix(file, "seg-") && strings.HasSuffix(file, ".mkv") {
			part, n := segmentNumber(file)
			if part == 0 {
				return nil, fmt.Errorf("invalid segment name %q", file)
			}
			set[file] = order{part, n}
		}
	}
	out := make([]string, 0, len(set))
	for f := range set {
		out = append(out, f)
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := set[out[i]], set[out[j]]
		if a.part != b.part {
			return a.part < b.part
		}
		return a.number < b.number
	})
	return out, nil
}

func segmentNumber(file string) (int, int) {
	var part, n int
	if _, err := fmt.Sscanf(file, "seg-%d-%d.mkv", &part, &n); err != nil || part < 1 || n < 0 || file != fmt.Sprintf("seg-%03d-%05d.mkv", part, n) {
		return 0, 0
	}
	return part, n
}

func segmentPart(file string) int { part, _ := segmentNumber(file); return part }

func verifySegment(path string, seg *Segment) (int64, error) {
	st, err := privateFile(path)
	if err != nil {
		return 0, err
	}
	if seg != nil && seg.Closed {
		if seg.Bytes > 0 && seg.Bytes != st.Size() {
			return 0, fmt.Errorf("size changed since close")
		}
		if seg.SHA256 != "" {
			sum, _, err := digestSegment(path, false)
			if err != nil {
				return 0, err
			}
			if sum != seg.SHA256 {
				return 0, fmt.Errorf("SHA-256 mismatch")
			}
		}
	}
	return st.Size(), nil
}

func shortTailFrames(fps int, sealed, priorAudio, final bool) int64 {
	if !sealed || !priorAudio || !final || fps < 1 || fps > 240 {
		return 0
	}
	return int64(fps)*4608/audioRate + 1
}

// checkSegment decides whether a segment can be joined. Segments not journaled as closed are
// additionally demuxed by GStreamer, because a crash may have cut them at any byte.
func (g *Gst) checkSegment(dir, file string, closed bool, audioTracks int, tailLimit int64) (*MediaInfo, error) {
	info, err := Inspect(filepath.Join(dir, file))
	if err != nil {
		return nil, err
	}
	if err := info.correctPulseWrap(); err != nil {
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
		if t.Codec != "flac" || (t.Samples == 0 && v[0].Samples > tailLimit) {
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
	if ctx.Err() != nil {
		return string(out), ctx.Err()
	}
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
	audioFirst []float64 // per audio track, in track order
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
	corrections := map[string][]clusterCorrection{}
	var bytes int64
	for i, f := range files {
		seg := j.segment(f)
		size, err := verifySegment(filepath.Join(dir, f), seg)
		if err != nil {
			report.Skipped[f] = err.Error()
			continue
		}
		closed := seg != nil && seg.Closed
		// Splitmuxsink can close just after a keyframe boundary. A 48 kHz
		// FLAC packet spans 96 ms and may all belong to the preceding fragment.
		// Allow at most one packet plus a video frame of trailing pictures, only
		// for a sealed final fragment of a part that already contains audio.
		part := segmentPart(f)
		tailLimit := shortTailFrames(exp.fps, closed, byPart[part] != nil, i+1 == len(files) || segmentPart(files[i+1]) != part)
		info, err := g.checkSegment(dir, f, closed, len(j.Audio), tailLimit)
		if err != nil {
			report.Skipped[f] = err.Error()
			continue
		}
		if len(info.corrections) > 0 {
			corrections[f] = info.corrections
			j.issue("%s had a wrapped PulseAudio timestamp, corrected only in a temporary copy and kept originals", f)
			opt.KeepSegments = true
			bytes += size
		}
		v := info.Kind("video")[0]
		for idx, a := range info.Kind("audio") {
			if a.Samples == 0 {
				j.issue("%s has no new %s FLAC block in its final %d frames, preserving originals and padding any residual gap", f, j.Audio[idx], v.Samples)
				opt.KeepSegments = true
			}
		}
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
			p = &partPlan{index: n, videoFirst: v.First}
			for _, a := range info.Kind("audio") {
				p.audioFirst = append(p.audioFirst, a.First)
			}
			byPart[n] = p
			exp.parts = append(exp.parts, p)
		}
		p.files = append(p.files, f)
		p.frames += v.Samples
		exp.video += v.Samples
		bytes += size
	}
	for f, why := range report.Skipped {
		j.issue("segment %s not joined: %s", f, why)
	}
	if len(exp.parts) == 0 {
		return report, fmt.Errorf("no decodable segments in %s", dir)
	}
	if exp.fps <= 0 || exp.fps > 240 {
		return report, fmt.Errorf("journal has no frame rate")
	}

	// Refuse stale links before any filesink opens a target for writing.
	targets := []string{".staging-video.mp4"}
	for kind, name := range outputNames {
		targets = append(targets, name, ".staging-"+name, ".faststart-"+kind)
	}
	for _, name := range targets {
		if _, err := privateFile(filepath.Join(dir, name)); err != nil && !os.IsNotExist(err) {
			return report, err
		}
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
	if err != nil {
		return report, err
	}
	if free-opt.ReserveBytes < bytes {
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
	link, err := os.MkdirTemp(dir, ".join-")
	if err != nil {
		return report, err
	}
	defer os.RemoveAll(link)
	var globs []string
	for _, p := range exp.parts {
		sub := filepath.Join(link, fmt.Sprintf("p%03d", p.index))
		if err := os.MkdirAll(sub, 0o700); err != nil {
			return report, err
		}
		for i, f := range p.files {
			if err := stageSegment(dir, f, filepath.Join(sub, fmt.Sprintf("%06d.mkv", i)), corrections[f]); err != nil {
				return report, err
			}
		}
		globs = append(globs, fmt.Sprintf("%s/p%03d/*.mkv", filepath.Base(link), p.index))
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
	videoArgs := VideoJoinPipeline(globs, len(j.Audio), exp.fps, videoOnly)
	videoLimit := 30*time.Second + 2*time.Duration(float64(exp.video)/float64(exp.fps)*float64(time.Second))
	out, err := g.run(dir, videoLimit, videoArgs...)
	if errors.Is(err, context.DeadlineExceeded) {
		j.issue("video join timed out, retrying once from original segments")
		out, err = g.run(dir, videoLimit, videoArgs...)
	}
	if err != nil {
		return report, fmt.Errorf("video join failed (%v): %s; segments kept", err, lastLine(out))
	}
	if err := normaliseVideoTicks(filepath.Join(dir, videoOnly), exp.fps, exp.video); err != nil {
		return report, fmt.Errorf("normalise joined video: %w", err)
	}
	var boundaries []uint64
	var frame uint64
	for _, p := range exp.parts {
		boundaries = append(boundaries, frame)
		frame += uint64(p.frames)
	}
	vinfo, err := inspectBoundaries(filepath.Join(dir, videoOnly), boundaries)
	if err != nil {
		return report, fmt.Errorf("joined video unreadable: %w; segments kept", err)
	}
	vt := vinfo.Kind("video")
	if len(vt) != 1 || vt[0].Samples != exp.video || len(vt[0].Starts) != len(exp.parts) {
		return report, fmt.Errorf("joined video has the wrong frame count; segments kept")
	}
	// Pass 2: each audio track decoded from FLAC, placed sample by sample against its part's
	// first video frame and encoded to AAC once.
	starts := vt[0].Starts
	var audioFiles []string
	var offsets []float64
	for i, kind := range j.Audio {
		joinTrack := func() ([]float64, int, error) {
			return g.joinAudio(dir, 30*time.Second+2*time.Duration(vt[0].Duration*float64(time.Second)), globs, exp.parts, starts, vt[0].Duration, i, len(j.Audio), aac, staging[kind], ".faststart-"+kind)
		}
		placed, peak, err := joinTrack()
		if errors.Is(err, context.DeadlineExceeded) {
			j.issue("%s audio processing timed out, retrying once from original segments", kind)
			placed, peak, err = joinTrack()
		}
		if err != nil {
			return report, fmt.Errorf("%s audio join failed: %v; segments kept", kind, err)
		}
		if peak <= 3 {
			j.issue("%s audio was silent or near silent throughout the joined track (peak %d/32768)", kind, peak)
		}
		if i == 0 {
			offsets = placed
		}
		audioFiles = append(audioFiles, staging[kind])
	}
	// Pass 3: final MP4 with the copied video and every AAC track.
	if out, err := g.run(dir, limit, MuxPipeline(videoOnly, audioFiles, staging["movie"], ".faststart-movie")...); err != nil {
		return report, fmt.Errorf("final mux failed (%v): %s; segments kept", err, strings.TrimSpace(out))
	}
	res, err := g.verify(dir, staging, j, exp, opt.FullDecode)
	if err != nil {
		return report, fmt.Errorf("joined output failed verification: %w; segments kept", err)
	}
	res.PartStarts = offsets
	// Publish and flush all sidecars first. After a crash, the movie's presence
	// then means recovery can re-verify a complete set of outputs.
	for _, k := range append(append([]string{"poster"}, j.Audio...), "movie") {
		s := staging[k]
		if k == "movie" {
			if err := syncDir(dir); err != nil {
				return report, err
			}
		}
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
	if !opt.KeepSegments && opt.FullDecode && len(report.Skipped) == 0 {
		res.SegmentsDel = true
		for _, f := range joined {
			if err := os.Remove(filepath.Join(dir, f)); err != nil {
				res.SegmentsDel = false
				j.issue("could not remove %s: %v", f, err)
			}
		}
		if err := syncDir(dir); err != nil {
			res.SegmentsDel = false
			j.issue("could not flush segment cleanup: %v", err)
		}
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
	res := &Result{FullDecode: full, Movie: files["movie"], Poster: files["poster"]}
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
		if a[i].Channels != 2 {
			return nil, fmt.Errorf("%s track has %d channels, expected the recorded 2", kind, a[i].Channels)
		}
		sep, err := Inspect(filepath.Join(dir, files[kind]))
		if err != nil {
			return nil, err
		}
		sa := sep.Kind("audio")
		if len(sep.Tracks) != 1 || len(sa) != 1 || sa[0].Codec != "aac" || sa[0].Channels != a[i].Channels || sa[0].Samples != a[i].Samples {
			return nil, fmt.Errorf("%s does not hold the same %d AAC packets as the movie", files[kind], a[i].Samples)
		}
		// The track is assembled to the video's exact length; allow AAC frame rounding only.
		if math.Abs(sa[0].Duration-v[0].Duration) > 0.1 || math.Abs(a[i].Duration-v[0].Duration) > 0.1 {
			return nil, fmt.Errorf("%s lasts %.3f s but the video lasts %.3f s", kind, sa[0].Duration, v[0].Duration)
		}
		res.Tracks = append(res.Tracks, TrackResult{Kind: kind, File: files[kind], Codec: sa[0].Codec,
			Samples: sa[0].Samples, Duration: sa[0].Duration, Channels: a[i].Channels})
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
		desc := fmt.Sprintf("filesrc location=%s ! qtdemux name=d d.video_0 ! queue ! decodebin ! identity name=ovcount silent=false ! fakesink sync=false", files["movie"])
		for i := range j.Audio {
			desc += fmt.Sprintf(" d.audio_%d ! queue ! decodebin ! fakesink sync=false", i)
		}
		limit := 5*time.Minute + 2*time.Duration(float64(exp.video)/float64(exp.fps)*float64(time.Second))
		if err := g.countDecoded(dir, limit, exp.video, strings.Fields(desc)); err != nil {
			return nil, err
		}
	}
	return res, nil
}

// A decoder may conceal corruption by discarding frames and still return success.
// Count decoded buffers separately from MP4 metadata, streaming verbose output
// so verification does not retain one log entry per frame.
func (g *Gst) countDecoded(dir string, limit time.Duration, expected int64, args []string) error {
	ctx, cancel := context.WithTimeout(context.Background(), limit)
	defer cancel()
	cmd := exec.CommandContext(ctx, g.Launch, append([]string{"-v"}, args...)...)
	cmd.Dir = dir
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	cmd.Stderr = cmd.Stdout
	if err = cmd.Start(); err != nil {
		return err
	}
	sc := bufio.NewScanner(stdout)
	sc.Buffer(make([]byte, 65536), 1<<20)
	var count int64
	var diagnostic string
	for sc.Scan() {
		line := sc.Text()
		if strings.Contains(line, "GstIdentity:ovcount: last-message = chain") {
			count++
		}
		if strings.HasPrefix(line, "ERROR:") {
			diagnostic = line
		}
	}
	if sc.Err() != nil {
		cmd.Process.Kill()
	}
	err = cmd.Wait()
	if sc.Err() != nil {
		return sc.Err()
	}
	if err != nil {
		return fmt.Errorf("full decode failed: %w %s", err, diagnostic)
	}
	if diagnostic != "" {
		return fmt.Errorf("full decode failed: %s", diagnostic)
	}
	if count != expected {
		return fmt.Errorf("decoded %d video frames, expected %d", count, expected)
	}
	return nil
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
	entries, err := os.ReadDir(root)
	if err != nil {
		return 0, err
	}
	for _, entry := range entries {
		if !entry.IsDir() || !strings.HasPrefix(entry.Name(), "take-") {
			continue
		}
		dir := filepath.Join(root, entry.Name())
		// Lock before reading state. A second recovery could otherwise act on a
		// stale journal after the first recovery finished and removed its segments.
		lock, err := lockTake(dir)
		if err != nil {
			log("%s: skipped: %v", entry.Name(), err)
			if !errors.Is(err, errLocked) {
				failed++
			}
			continue
		}
		j, err := LoadJournal(dir)
		if err != nil {
			log("%s: %v", dir, err)
			failed++
			lock.Release()
			continue
		}
		if j.State == StateComplete || j.State == StateCancelled {
			lock.Release()
			continue
		}
		files, err := segmentCandidates(dir, j)
		if err == nil && len(files) == 0 {
			err = discardEmpty(dir)
		}
		if err != nil || len(files) == 0 {
			if err != nil {
				log("%s: %v", dir, err)
				failed++
			} else {
				log("%s: removed empty take", entry.Name())
			}
			lock.Release()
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
