package main

import (
	"encoding/binary"
	"fmt"
	"io"
	"os"
)

// With 10 ms PulseAudio buffers, wrapping the 32-bit capture period counter
// adds exactly 42,949,672.96 seconds to an affected FLAC stream. Only repair
// this signature when the same fragment has a nearby, unwrapped video clock.
const pulseWrapMS = int64(1<<32) * 10

type clusterCorrection struct {
	offset int64
	width  int
	value  int64
}

func (info *MediaInfo) correctPulseWrap() error {
	if len(info.corrections) == 0 {
		return nil
	}
	v := info.Kind("video")
	if len(v) != 1 || v[0].First < 0 || v[0].Last >= float64(pulseWrapMS)/1000 {
		return fmt.Errorf("unsupported video timeline")
	}
	corrected := false
	for i := range info.Tracks {
		t := &info.Tracks[i]
		if t.Kind != "audio" || t.Samples == 0 || t.First < float64(pulseWrapMS)/1000 {
			continue
		}
		if t.Codec != "flac" {
			return fmt.Errorf("unexpected wrapped audio codec")
		}
		t.First -= float64(pulseWrapMS) / 1000
		t.Last -= float64(pulseWrapMS) / 1000
		if t.First < v[0].First-2 || t.First > v[0].Last+2 || t.Last > v[0].Last+2 {
			return fmt.Errorf("wrapped audio outside video timeline")
		}
		corrected = true
	}
	if !corrected {
		return fmt.Errorf("unsupported cluster timecode")
	}
	return nil
}

// Copy only affected fragments into the private join directory. Keep original
// files and checksums intact. No packet content, byte offset or length changes.
func stageSegment(dir, source, dest string, corrections []clusterCorrection) error {
	if len(corrections) == 0 {
		return os.Symlink("../../"+source, dest)
	}
	src, err := os.Open(dir + "/" + source)
	if err != nil {
		return err
	}
	defer src.Close()
	out, err := os.OpenFile(dest, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer out.Close()
	if _, err = io.Copy(out, src); err != nil {
		return err
	}
	for _, c := range corrections {
		if c.width < 5 || c.width > 8 || c.value < pulseWrapMS {
			return fmt.Errorf("invalid wrapped timecode")
		}
		var buf [8]byte
		binary.BigEndian.PutUint64(buf[:], uint64(c.value-pulseWrapMS))
		if _, err = out.WriteAt(buf[8-c.width:], c.offset); err != nil {
			return err
		}
	}
	return out.Sync()
}
