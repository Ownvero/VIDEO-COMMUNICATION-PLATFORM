package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"math"
	"os/exec"
	"strings"
	"time"
)

// Audio is joined in Go rather than with a GStreamer mixer. Each part's FLAC is decoded to raw
// PCM by its own gst-launch process, and the samples are placed on a timeline that matches the
// joined video exactly. A single encoder process then reads that timeline and writes AAC.
// Placement is sample-accurate and deterministic. Audio that a part captured before its first
// video frame or after the next part begins is dropped, so sound from around a pause never
// overlaps the resumed part. Gaps become silence.

const (
	audioRate  = 48000
	frameBytes = 4 // S16LE, two channels
)

func sampleAt(seconds float64) int64 { return int64(math.Round(seconds * audioRate)) }

type timeline struct {
	w     *bufio.Writer
	peak  int   // largest absolute PCM amplitude after alignment
	pos   int64 // samples written so far
	zeros []byte
}

func newTimeline(w io.Writer) *timeline {
	return &timeline{w: bufio.NewWriterSize(w, 1<<20), zeros: make([]byte, 64<<10)}
}

// silence writes zero samples up to timeline position until.
func (t *timeline) silence(until int64) error {
	for t.pos < until {
		n := until - t.pos
		if lim := int64(len(t.zeros) / frameBytes); n > lim {
			n = lim
		}
		if _, err := t.w.Write(t.zeros[:n*frameBytes]); err != nil {
			return err
		}
		t.pos += n
	}
	return nil
}

// place reads raw samples from r, the first of which belongs at timeline position at, and keeps
// only those in [from, to) that are not behind what was already written. Everything is read so
// the producer can finish. It returns the number of samples read.
func (t *timeline) place(r io.Reader, at, from, to int64) (int64, error) {
	buf := make([]byte, 64<<10)
	carry := 0
	k := at
	for {
		n, err := r.Read(buf[carry:])
		n += carry
		whole := n / frameBytes * frameBytes
		start, end := k, k+int64(whole/frameBytes)
		lo, hi := start, end
		if lo < from {
			lo = from
		}
		if lo < t.pos {
			lo = t.pos
		}
		if hi > to {
			hi = to
		}
		if lo < hi {
			if werr := t.silence(lo); werr != nil {
				return k - at, werr
			}
			samples := buf[(lo-start)*frameBytes : (hi-start)*frameBytes]
			for i := 0; i < len(samples); i += 2 {
				sample := int(int16(binary.LittleEndian.Uint16(samples[i:])))
				t.peak = max(t.peak, sample, -sample)
			}
			if _, werr := t.w.Write(samples); werr != nil {
				return k - at, werr
			}
			t.pos = hi
		}
		k = end
		carry = copy(buf, buf[whole:n])
		if errors.Is(err, io.EOF) {
			if carry != 0 {
				return k - at, io.ErrUnexpectedEOF
			}
			return k - at, nil
		}
		if err != nil {
			return k - at, err
		}
	}
}

// decodeInto runs a gst-launch pipeline that writes raw audio to stdout and hands the stream to
// consume.
func (g *Gst) decodeInto(ctx context.Context, dir string, args []string, consume func(io.Reader) error) error {
	cmd := exec.CommandContext(ctx, g.Launch, args...)
	cmd.Dir = dir
	var errOut bytes.Buffer
	cmd.Stderr = &errOut
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	cerr := consume(stdout)
	if cerr != nil {
		cmd.Process.Kill()
	}
	werr := cmd.Wait()
	switch {
	case cerr != nil:
		return cerr
	case werr != nil:
		return fmt.Errorf("decode failed (%v): %s", werr, lastLine(errOut.String()))
	case strings.Contains(errOut.String(), "ERROR:"):
		return fmt.Errorf("decode failed: %s", lastLine(errOut.String()))
	}
	return nil
}

// joinAudio builds one audio track of exactly total seconds and encodes it to out. starts holds
// where each part's first frame sits in the joined video. It returns where each part's first
// audio sample was placed, in seconds; a negative or early value means the audio began before
// the part's first video frame and that lead was trimmed.
func (g *Gst) joinAudio(dir string, limit time.Duration, globs []string, parts []*partPlan, starts []float64, total float64,
	track, tracks int, aac AACEncoder, out, faststart string) ([]float64, int, error) {
	ctx, cancel := context.WithTimeout(context.Background(), limit)
	defer cancel()
	enc := exec.CommandContext(ctx, g.Launch, AudioEncodePipeline(aac, out, faststart)...)
	enc.Dir = dir
	var encOut bytes.Buffer
	enc.Stdout, enc.Stderr = &encOut, &encOut
	stdin, err := enc.StdinPipe()
	if err != nil {
		return nil, 0, err
	}
	if err := enc.Start(); err != nil {
		return nil, 0, err
	}
	end := sampleAt(total)
	tl := newTimeline(stdin)
	var placed []float64
	feedErr := func() error {
		for i, p := range parts {
			if track >= len(p.audioFirst) {
				return fmt.Errorf("part %d has no audio track %d", p.index, track)
			}
			from, to := sampleAt(starts[i]), end
			if i+1 < len(parts) {
				to = sampleAt(starts[i+1])
			}
			at := sampleAt(starts[i] + p.audioFirst[track] - p.videoFirst)
			placed = append(placed, float64(at)/audioRate)
			var read int64
			err := g.decodeInto(ctx, dir, AudioDecodePipeline(globs[i], track, tracks), func(r io.Reader) error {
				var err error
				read, err = tl.place(r, at, from, to)
				return err
			})
			if err != nil {
				return fmt.Errorf("part %d: %w", p.index, err)
			}
			if read == 0 {
				return fmt.Errorf("part %d: no audio samples decoded", p.index)
			}
		}
		if err := tl.silence(end); err != nil {
			return err
		}
		return tl.w.Flush()
	}()
	stdin.Close()
	werr := enc.Wait()
	if err := ctx.Err(); err != nil {
		return nil, 0, err
	}
	if feedErr != nil {
		return nil, 0, fmt.Errorf("%v (encoder: %s)", feedErr, lastLine(encOut.String()))
	}
	if werr != nil || strings.Contains(encOut.String(), "ERROR:") {
		return nil, 0, fmt.Errorf("AAC encode failed (%v): %s", werr, lastLine(encOut.String()))
	}
	return placed, tl.peak, nil
}
