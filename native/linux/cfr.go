package main

import (
	"encoding/binary"
	"fmt"
	"math"
	"os"
)

// normaliseVideoTicks runs only on our disposable, video-only MP4, before AAC
// alignment. The encoder emits fixed-rate H.264 without B frames. Matroska's
// millisecond precision and concat's per-part timestamps can give the final
// packet zero duration when MP4 edit lists are remuxed. Restore one tick per
// encoded frame. No sample bytes, offsets, box lengths or originals change.
func normaliseVideoTicks(path string, fps int, frames int64) error {
	f, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		return err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return err
	}
	moov, ok := child(f, box{end: st.Size()}, "moov")
	if !ok {
		return fmt.Errorf("missing video moov")
	}
	tracks, err := readBoxes(f, moov.start, moov.end)
	if err != nil {
		return err
	}
	var track box
	for _, b := range tracks {
		if b.typ == "trak" {
			if track.typ != "" {
				return fmt.Errorf("unexpected extra track")
			}
			track = b
		}
	}
	stbl, ok := child(f, track, "mdia", "minf", "stbl")
	if !ok {
		return fmt.Errorf("missing video sample table")
	}
	if _, ok := child(f, stbl, "ctts"); ok {
		return fmt.Errorf("unexpected reordered frames")
	}
	stts, ok := child(f, stbl, "stts")
	if !ok {
		return fmt.Errorf("missing video sample durations")
	}
	if err := normaliseRuns(f, stts, frames); err != nil {
		return err
	}
	for _, field := range []struct {
		parent box
		path   []string
	}{
		{moov, []string{"mvhd"}}, {track, []string{"tkhd"}}, {track, []string{"mdia", "mdhd"}},
	} {
		b, ok := child(f, field.parent, field.path...)
		if !ok {
			return fmt.Errorf("missing %v", field.path)
		}
		if err := normaliseDuration(f, b, fps, frames); err != nil {
			return err
		}
	}
	// The intermediate has one track starting at frame zero. A single edit
	// can describe it, but no gaps, padding or rate changes are expected.
	if _, ok := child(f, track, "edts"); ok {
		edit, ok := child(f, track, "edts", "elst")
		if !ok {
			return fmt.Errorf("missing edit list")
		}
		if err := normaliseDuration(f, edit, fps, frames); err != nil {
			return err
		}
	}
	return f.Sync()
}

func normaliseRuns(f *os.File, stts box, frames int64) error {
	hdr, err := readAt(f, stts, 0, 8)
	if err != nil {
		return err
	}
	n := int64(binary.BigEndian.Uint32(hdr[4:]))
	if n <= 0 || n > frames || stts.end-stts.start != 8+8*n {
		return fmt.Errorf("invalid video time table")
	}
	var total int64
	var block [32768]byte
	for pos := stts.start + 8; pos < stts.end; {
		buf := block[:min(int64(len(block)), stts.end-pos)]
		if _, err := f.ReadAt(buf, pos); err != nil {
			return err
		}
		for i := 0; i < len(buf); i += 8 {
			count := int64(binary.BigEndian.Uint32(buf[i:]))
			if count == 0 || count > frames-total {
				return fmt.Errorf("invalid video run")
			}
			total += count
			binary.BigEndian.PutUint32(buf[i+4:], 1)
		}
		if _, err := f.WriteAt(buf, pos); err != nil {
			return err
		}
		pos += int64(len(buf))
	}
	if total != frames {
		return fmt.Errorf("video timing table covers %d frames, expected %d", total, frames)
	}
	return nil
}

func normaliseDuration(f *os.File, b box, fps int, frames int64) error {
	header, err := readAt(f, b, 0, 1)
	if err != nil {
		return err
	}
	if header[0] > 1 {
		return fmt.Errorf("unsupported %s version", b.typ)
	}
	width := 4 + int(header[0])*4
	offset := int64(8 + 2*width)
	switch b.typ {
	case "tkhd":
		offset += 4
	case "elst":
		offset = 8
		entries, err := readAt(f, b, 4, 4+2*width+4)
		if err != nil {
			return err
		}
		if binary.BigEndian.Uint32(entries) != 1 || binary.BigEndian.Uint32(entries[4+2*width:]) != 1<<16 {
			return fmt.Errorf("unsupported edit list")
		}
		for _, v := range entries[4+width : 4+2*width] {
			if v != 0 {
				return fmt.Errorf("unexpected media offset")
			}
		}
	default:
		scale, err := readAt(f, b, offset-4, 4)
		if err != nil {
			return err
		}
		if int(binary.BigEndian.Uint32(scale)) != fps {
			return fmt.Errorf("unexpected %s timescale", b.typ)
		}
	}
	if _, err := readAt(f, b, offset, width); err != nil {
		return err
	}
	if width == 4 && frames > math.MaxUint32 {
		return fmt.Errorf("video duration overflows %s", b.typ)
	}
	var buf [8]byte
	binary.BigEndian.PutUint64(buf[:], uint64(frames))
	_, err = f.WriteAt(buf[8-width:], b.start+offset)
	return err
}
