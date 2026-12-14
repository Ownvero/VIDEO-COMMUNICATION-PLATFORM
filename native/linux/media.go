package main

// Small, dependency-free container readers used to verify joins independently of GStreamer:
// a Matroska block counter (tolerates files truncated by a crash) and an MP4 sample table reader.

import (
	"bufio"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"os"
	"sort"
	"strings"
)

type TrackInfo struct {
	Number uint64 `json:"number"`
	Kind   string `json:"kind"` // video or audio
	Codec  string `json:"codec"`
	Width  int    `json:"width,omitempty"`
	Height int    `json:"height,omitempty"`
	// Channels is read from MP4 audio sample entries only.
	Channels int   `json:"channels,omitempty"`
	Samples  int64 `json:"samples"`
	// First and last presentation time in seconds; Duration is media duration where known.
	First    float64 `json:"first_s"`
	Last     float64 `json:"last_s"`
	Duration float64 `json:"duration_s"`
	// Decode times of requested part boundaries only, independent of the frame count.
	Starts []float64 `json:"-"`
}

type MediaInfo struct {
	corrections []clusterCorrection
	Path        string      `json:"path"`
	Container   string      `json:"container"`
	Tracks      []TrackInfo `json:"tracks"`
	Truncated   bool        `json:"truncated"`
}

func (m *MediaInfo) Kind(kind string) []TrackInfo {
	var out []TrackInfo
	for _, t := range m.Tracks {
		if t.Kind == kind {
			out = append(out, t)
		}
	}
	return out
}

func Inspect(path string) (*MediaInfo, error) {
	return inspectBoundaries(path, nil)
}
func inspectBoundaries(path string, boundaries []uint64) (*MediaInfo, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	head := make([]byte, 8)
	if _, err := io.ReadFull(f, head); err != nil {
		return nil, fmt.Errorf("%s: too short to be media", path)
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return nil, err
	}
	if binary.BigEndian.Uint32(head) == 0x1A45DFA3 {
		return inspectMatroska(path, f)
	}
	if string(head[4:8]) == "ftyp" {
		st, err := f.Stat()
		if err != nil {
			return nil, err
		}
		return inspectMP4(path, f, st.Size(), boundaries)
	}
	return nil, fmt.Errorf("%s: unrecognised container", path)
}

// ---- Matroska ----

const (
	mkvSegment     = 0x18538067
	mkvCluster     = 0x1F43B675
	mkvTimecode    = 0xE7
	mkvSimpleBlock = 0xA3
	mkvBlockGroup  = 0xA0
	mkvBlock       = 0xA1
	mkvTracks      = 0x1654AE6B
	mkvTrackEntry  = 0xAE
	mkvTrackNumber = 0xD7
	mkvTrackType   = 0x83
	mkvCodecID     = 0x86
	mkvVideo       = 0xE0
	mkvPixelWidth  = 0xB0
	mkvPixelHeight = 0xBA
	mkvInfo        = 0x1549A966
	mkvTimecodeSc  = 0x2AD7B1
)

// Master elements whose children are read inline. Reading them "flat" handles unknown sizes
// written by live muxers and clusters cut short by a crash.
var mkvMasters = map[uint32]bool{mkvSegment: true, mkvCluster: true, mkvBlockGroup: true,
	mkvTracks: true, mkvTrackEntry: true, mkvVideo: true, mkvInfo: true}

// Leaf elements whose payload is read; everything else is skipped by size.
var mkvWanted = map[uint32]bool{mkvTimecode: true, mkvSimpleBlock: true, mkvBlock: true, mkvTrackNumber: true,
	mkvTrackType: true, mkvCodecID: true, mkvPixelWidth: true, mkvPixelHeight: true, mkvTimecodeSc: true}

var errShort = errors.New("short read")

func readVint(r *bufio.Reader, keepMarker bool) (uint64, int, error) {
	b, err := r.ReadByte()
	if err != nil {
		return 0, 0, err
	}
	n := 1
	for mask := byte(0x80); n <= 8 && b&mask == 0; mask >>= 1 {
		n++
	}
	if n > 8 {
		return 0, 1, fmt.Errorf("invalid EBML varint")
	}
	v := uint64(b)
	if !keepMarker {
		v &= uint64(0xFF >> n)
	}
	for i := 1; i < n; i++ {
		c, err := r.ReadByte()
		if err != nil {
			return 0, i, errShort
		}
		v = v<<8 | uint64(c)
	}
	return v, n, nil
}

func unknownSize(v uint64, n int) bool { return v == (uint64(1)<<(7*n))-1 }

func beUint(b []byte) uint64 {
	var v uint64
	for _, c := range b {
		v = v<<8 | uint64(c)
	}
	return v
}

func inspectMatroska(path string, f *os.File) (*MediaInfo, error) {
	r := bufio.NewReaderSize(f, 1<<16)
	info := &MediaInfo{Path: path, Container: "matroska"}
	tracks := map[uint64]*TrackInfo{}
	var order []uint64
	var current *TrackInfo
	scale := 1_000_000.0 // ns per timecode tick
	var cluster int64
	seen := map[uint64]bool{}
	first := true
	for {
		id, _, err := readVint(r, true)
		if err == io.EOF {
			break
		}
		if err != nil {
			info.Truncated = true
			break
		}
		if first && id != 0x1A45DFA3 {
			return nil, fmt.Errorf("%s: missing EBML header", path)
		}
		size, n, err := readVint(r, false)
		if err != nil {
			info.Truncated = true
			break
		}
		if first {
			first = false
		}
		if mkvMasters[uint32(id)] {
			if uint32(id) == mkvTrackEntry {
				current = &TrackInfo{}
			}
			continue
		}
		if unknownSize(size, n) {
			return nil, fmt.Errorf("%s: unknown-size non-master element %x", path, id)
		}
		if !mkvWanted[uint32(id)] || size > 64<<20 {
			if _, err := r.Discard(int(size)); err != nil {
				info.Truncated = true
				break
			}
			continue
		}
		buf := make([]byte, size)
		if _, err := io.ReadFull(r, buf); err != nil {
			info.Truncated = true // a block cut by the crash is not counted
			break
		}
		switch uint32(id) {
		case mkvTimecode:
			cluster = int64(beUint(buf))
			if scale == 1e6 && cluster >= pulseWrapMS {
				pos, err := f.Seek(0, io.SeekCurrent)
				if err != nil {
					return nil, err
				}
				info.corrections = append(info.corrections, clusterCorrection{pos - int64(r.Buffered()+len(buf)), len(buf), cluster})
			}
		case mkvTimecodeSc:
			scale = float64(beUint(buf))
		case mkvTrackNumber, mkvTrackType, mkvCodecID, mkvPixelWidth, mkvPixelHeight:
			if current == nil {
				continue
			}
			switch uint32(id) {
			case mkvTrackNumber:
				current.Number = beUint(buf)
				if !seen[current.Number] {
					seen[current.Number] = true
					tracks[current.Number] = current
					order = append(order, current.Number)
				}
			case mkvTrackType:
				switch beUint(buf) {
				case 1:
					current.Kind = "video"
				case 2:
					current.Kind = "audio"
				default:
					current.Kind = "other"
				}
			case mkvCodecID:
				current.Codec = strings.TrimRight(string(buf), "\x00")
			case mkvPixelWidth:
				current.Width = int(beUint(buf))
			case mkvPixelHeight:
				current.Height = int(beUint(buf))
			}
		case mkvSimpleBlock, mkvBlock:
			br := bufio.NewReader(bytesReader(buf))
			num, n, err := readVint(br, false)
			if err != nil || len(buf) < n+3 {
				return nil, fmt.Errorf("%s: malformed block", path)
			}
			rel := int16(binary.BigEndian.Uint16(buf[n : n+2]))
			flags := buf[n+2]
			frames := int64(1)
			if flags&0x06 != 0 && len(buf) > n+3 { // laced: first byte after flags is frame count - 1
				frames = int64(buf[n+3]) + 1
			}
			t := tracks[num]
			if t == nil {
				return nil, fmt.Errorf("%s: block for undeclared track %d", path, num)
			}
			ts := float64(cluster+int64(rel)) * scale / 1e9
			if t.Samples == 0 || ts < t.First {
				t.First = ts
			}
			if t.Samples == 0 || ts > t.Last {
				t.Last = ts
			}
			t.Samples += frames
		}
	}
	for _, n := range order {
		t := tracks[n]
		t.Codec = mkvCodec(t.Codec)
		info.Tracks = append(info.Tracks, *t)
	}
	if len(info.Tracks) == 0 {
		return nil, fmt.Errorf("%s: no tracks", path)
	}
	return info, nil
}

func mkvCodec(id string) string {
	switch id {
	case "V_MPEG4/ISO/AVC":
		return "h264"
	case "A_AAC", "A_AAC/MPEG4/LC", "A_AAC/MPEG2/LC":
		return "aac"
	case "A_OPUS":
		return "opus"
	case "A_FLAC":
		return "flac"
	}
	return id
}

type sliceReader struct {
	b []byte
	i int
}

func (s *sliceReader) Read(p []byte) (int, error) {
	if s.i >= len(s.b) {
		return 0, io.EOF
	}
	n := copy(p, s.b[s.i:])
	s.i += n
	return n, nil
}

func bytesReader(b []byte) io.Reader { return &sliceReader{b: b} }

// ---- MP4 ----

type box struct {
	typ        string
	start, end int64 // payload range
}

func readBoxes(f *os.File, start, end int64) ([]box, error) {
	var out []box
	hdr := make([]byte, 16)
	for pos := start; pos+8 <= end; {
		if _, err := f.ReadAt(hdr[:8], pos); err != nil {
			return nil, err
		}
		size := int64(binary.BigEndian.Uint32(hdr))
		typ := string(hdr[4:8])
		payload := pos + 8
		switch size {
		case 0:
			size = end - pos
		case 1:
			if _, err := f.ReadAt(hdr[8:16], pos+8); err != nil {
				return nil, err
			}
			size = int64(binary.BigEndian.Uint64(hdr[8:16]))
			payload = pos + 16
		}
		if size < payload-pos || size > end-pos || len(out) >= 1<<20 {
			return nil, fmt.Errorf("box %q at %d overruns its parent", typ, pos)
		}
		out = append(out, box{typ, payload, pos + size})
		pos += size
	}
	return out, nil
}

func child(f *os.File, parent box, path ...string) (box, bool) {
	cur := parent
	for _, name := range path {
		kids, err := readBoxes(f, cur.start, cur.end)
		if err != nil {
			return box{}, false
		}
		found := false
		for _, k := range kids {
			if k.typ == name {
				cur, found = k, true
				break
			}
		}
		if !found {
			return box{}, false
		}
	}
	return cur, true
}

func readAt(f *os.File, b box, off int64, n int) ([]byte, error) {
	if b.start+off+int64(n) > b.end {
		return nil, fmt.Errorf("%s box too short", b.typ)
	}
	buf := make([]byte, n)
	_, err := f.ReadAt(buf, b.start+off)
	return buf, err
}

func inspectMP4(path string, f *os.File, size int64, boundaries []uint64) (*MediaInfo, error) {
	top, err := readBoxes(f, 0, size)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	var moov *box
	for i := range top {
		if top[i].typ == "moov" {
			moov = &top[i]
		}
	}
	if moov == nil {
		return nil, fmt.Errorf("%s: no moov box (unfinalised MP4)", path)
	}
	kids, err := readBoxes(f, moov.start, moov.end)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	info := &MediaInfo{Path: path, Container: "mp4"}
	for _, trak := range kids {
		if trak.typ != "trak" {
			continue
		}
		var t TrackInfo
		if tkhd, ok := child(f, trak, "tkhd"); ok {
			v, _ := readAt(f, tkhd, 0, 1)
			off := int64(12)
			if len(v) == 1 && v[0] == 1 {
				off = 20
			}
			if id, err := readAt(f, tkhd, off, 4); err == nil {
				t.Number = uint64(binary.BigEndian.Uint32(id))
			}
		}
		hdlr, ok := child(f, trak, "mdia", "hdlr")
		if !ok {
			return nil, fmt.Errorf("%s: track without handler", path)
		}
		h, err := readAt(f, hdlr, 8, 4)
		if err != nil {
			return nil, err
		}
		switch string(h) {
		case "vide":
			t.Kind = "video"
		case "soun":
			t.Kind = "audio"
		default:
			t.Kind = "other"
		}
		mdhd, ok := child(f, trak, "mdia", "mdhd")
		if !ok {
			return nil, fmt.Errorf("%s: track without mdhd", path)
		}
		v, err := readAt(f, mdhd, 0, 1)
		if err != nil {
			return nil, err
		}
		var timescale uint32
		if v[0] == 1 {
			b, err := readAt(f, mdhd, 20, 4)
			if err != nil {
				return nil, err
			}
			timescale = binary.BigEndian.Uint32(b)
		} else {
			b, err := readAt(f, mdhd, 12, 4)
			if err != nil {
				return nil, err
			}
			timescale = binary.BigEndian.Uint32(b)
		}
		stbl, ok := child(f, trak, "mdia", "minf", "stbl")
		if !ok {
			return nil, fmt.Errorf("%s: track without sample table", path)
		}
		if stsd, ok := child(f, stbl, "stsd"); ok {
			if e, err := readAt(f, stsd, 8, 36); err == nil {
				switch string(e[4:8]) {
				case "avc1", "avc3":
					t.Codec = "h264"
					t.Width = int(binary.BigEndian.Uint16(e[32:34]))
					t.Height = int(binary.BigEndian.Uint16(e[34:36]))
				case "mp4a":
					t.Codec = "aac"
					t.Channels = int(binary.BigEndian.Uint16(e[24:26]))
				case "Opus":
					t.Codec = "opus"
				default:
					t.Codec = string(e[4:8])
				}
			}
		}
		stsz, ok := child(f, stbl, "stsz")
		if !ok {
			return nil, fmt.Errorf("%s: track without stsz", path)
		}
		b, err := readAt(f, stsz, 8, 4)
		if err != nil {
			return nil, err
		}
		t.Samples = int64(binary.BigEndian.Uint32(b))
		if stts, ok := child(f, stbl, "stts"); ok && timescale > 0 {
			nb, err := readAt(f, stts, 4, 4)
			if err != nil {
				return nil, err
			}
			n := uint64(binary.BigEndian.Uint32(nb))
			if stts.end-stts.start < 8+int64(n)*8 {
				return nil, fmt.Errorf("truncated stts")
			}
			entries := bufio.NewReader(io.NewSectionReader(f, stts.start+8, int64(n)*8))
			var ticks, count uint64
			var buf [8]byte
			for i := uint64(0); i < n; i++ {
				if _, err := io.ReadFull(entries, buf[:]); err != nil {
					return nil, err
				}
				c := uint64(binary.BigEndian.Uint32(buf[:4]))
				d := uint64(binary.BigEndian.Uint32(buf[4:]))
				if count+c > uint64(t.Samples) || c == 0 {
					return nil, fmt.Errorf("%s: invalid sample count in stts", path)
				}
				// Long constant-rate movies can describe millions of frames in a single run.
				// Expand only the timestamps needed by the audio alignment pass.
				for t.Kind == "video" && len(t.Starts) < len(boundaries) && boundaries[len(t.Starts)] < count+c {
					index := boundaries[len(t.Starts)]
					if index < count {
						return nil, fmt.Errorf("video part boundaries out of order")
					}
					t.Starts = append(t.Starts, float64(ticks+(index-count)*d)/float64(timescale))
				}
				ticks += c * d
				count += c
			}
			if int64(count) != t.Samples {
				return nil, fmt.Errorf("%s: stts covers %d samples but stsz has %d", path, count, t.Samples)
			}
			t.Duration = float64(ticks) / float64(timescale)
			t.Last = t.Duration
		}
		info.Tracks = append(info.Tracks, t)
	}
	sort.SliceStable(info.Tracks, func(a, b int) bool { return info.Tracks[a].Number < info.Tracks[b].Number })
	if len(info.Tracks) == 0 {
		return nil, fmt.Errorf("%s: no tracks", path)
	}
	return info, nil
}
