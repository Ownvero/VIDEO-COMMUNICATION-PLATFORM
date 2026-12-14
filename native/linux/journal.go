package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"syscall"
	"time"
)

// Take states written to take.json. Only "complete" means a promoted, verified movie exists.
const (
	StateStarting  = "starting"
	StateRecording = "recording"
	StatePausing   = "pausing" // part is closing after a pause request
	StatePaused    = "paused"
	StateStopping  = "stopping"
	StateJoining   = "joining"
	StateComplete  = "complete"
	StateFailed    = "failed"    // join or verification failed; segments kept
	StateCancelled = "cancelled" // portal picker cancelled before any media
)

const journalName = "take.json"

type Segment struct {
	File   string `json:"file"`
	Part   int    `json:"part"`
	Closed bool   `json:"closed"`
	Bytes  int64  `json:"bytes,omitempty"`
	// Pipeline running time at which splitmuxsink closed the fragment.
	EndNs uint64 `json:"end_ns,omitempty"`
}

type Part struct {
	Index     int    `json:"index"`
	Started   int64  `json:"started_ms"`
	Ended     int64  `json:"ended_ms,omitempty"`
	EndReason string `json:"end_reason,omitempty"`
	// Caps as negotiated by GStreamer for this part, copied from gst-launch -v.
	SourceCaps string `json:"source_caps,omitempty"`
	OutputCaps string `json:"output_caps,omitempty"`
}

type StreamInfo struct {
	Node       uint32 `json:"node"`
	SourceType string `json:"source_type,omitempty"`
	Width      int32  `json:"width,omitempty"`
	Height     int32  `json:"height,omitempty"`
	X          int32  `json:"x,omitempty"`
	Y          int32  `json:"y,omitempty"`
	ID         string `json:"id,omitempty"`
}

type PortalRecord struct {
	Version     uint32       `json:"version"`
	SourceTypes []string     `json:"available_source_types"`
	CursorModes []string     `json:"available_cursor_modes"`
	Streams     []StreamInfo `json:"streams,omitempty"`
}

type Request struct {
	Source       string `json:"source"`
	Cursor       string `json:"cursor"`
	FPS          int    `json:"fps"`
	ExpectSize   string `json:"expect_size,omitempty"`
	Mic          string `json:"mic,omitempty"`
	Desktop      string `json:"desktop_audio,omitempty"`
	Encoder      string `json:"encoder"`
	BitrateKbps  int    `json:"bitrate_kbps"`
	SegmentNs    int64  `json:"segment_ns"`
	MinFreeBytes int64  `json:"min_free_bytes"`
	ReserveBytes int64  `json:"reserve_bytes"`
}

type TrackResult struct {
	Kind     string  `json:"kind"` // video, mic, desktop
	File     string  `json:"file"`
	Codec    string  `json:"codec"`
	Samples  int64   `json:"samples"`
	Duration float64 `json:"duration_s"`
	Width    int     `json:"width,omitempty"`
	Height   int     `json:"height,omitempty"`
	Channels int     `json:"channels,omitempty"`
}

type Result struct {
	Movie    string        `json:"movie"`
	Poster   string        `json:"poster,omitempty"`
	Tracks   []TrackResult `json:"tracks"`
	Segments int           `json:"segments_joined"`
	// Offset applied to each part's audio on the joined timeline. Audio files share the video's
	// zero, so Studio can import mic.m4a and desktop.m4a without shifting them.
	PartStarts  []float64 `json:"part_audio_offsets_s,omitempty"`
	Skipped     []string  `json:"segments_skipped,omitempty"`
	FullDecode  bool      `json:"full_decode"`
	VerifiedAt  int64     `json:"verified_ms"`
	SegmentsDel bool      `json:"segments_removed"`
}

type Journal struct {
	Version  int           `json:"version"`
	ID       string        `json:"id"`
	State    string        `json:"state"`
	Created  int64         `json:"created_ms"`
	Updated  int64         `json:"updated_ms"`
	Request  Request       `json:"request"`
	Encoder  string        `json:"encoder_element,omitempty"`
	Licence  string        `json:"encoder_licence,omitempty"`
	Audio    []string      `json:"audio_tracks,omitempty"` // order of audio_N pads: "mic", "desktop"
	Portal   *PortalRecord `json:"portal,omitempty"`
	Parts    []Part        `json:"parts"`
	Segments []Segment     `json:"segments"`
	Result   *Result       `json:"result,omitempty"`
	Issues   []string      `json:"issues,omitempty"`
}

func nowMs() int64 { return time.Now().UnixMilli() }

func (j *Journal) issue(format string, args ...any) {
	j.Issues = append(j.Issues, fmt.Sprintf(format, args...))
}

func (j *Journal) segment(file string) *Segment {
	for i := range j.Segments {
		if j.Segments[i].File == file {
			return &j.Segments[i]
		}
	}
	return nil
}

func (j *Journal) part(index int) *Part {
	for i := range j.Parts {
		if j.Parts[i].Index == index {
			return &j.Parts[i]
		}
	}
	return nil
}

// Save writes take.json atomically: temp file, fsync, rename, fsync directory.
// A power cut leaves either the previous or the new journal, never a torn one.
func (j *Journal) Save(dir string) error {
	j.Updated = nowMs()
	data, err := json.MarshalIndent(j, "", "  ")
	if err != nil {
		return err
	}
	tmp := filepath.Join(dir, "."+journalName+".tmp")
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	if _, err = f.Write(append(data, '\n')); err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, filepath.Join(dir, journalName)); err != nil {
		return err
	}
	return syncDir(dir)
}

func LoadJournal(dir string) (*Journal, error) {
	data, err := os.ReadFile(filepath.Join(dir, journalName))
	if err != nil {
		return nil, err
	}
	var j Journal
	if err := json.Unmarshal(data, &j); err != nil {
		return nil, fmt.Errorf("%s: %w", filepath.Join(dir, journalName), err)
	}
	if j.Version != 1 {
		return nil, fmt.Errorf("%s: unsupported journal version %d", dir, j.Version)
	}
	return &j, nil
}

func syncFile(path string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	return f.Sync()
}

func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	if err := d.Sync(); err != nil && !errors.Is(err, syscall.EINVAL) {
		return err
	}
	return nil
}

// TakeLock holds an exclusive advisory lock for the lifetime of a recording or recovery.
// The kernel releases it when the process dies, so recovery can tell live takes from crashed ones.
type TakeLock struct{ f *os.File }

var errLocked = errors.New("take is in use by another process")

func lockTake(dir string) (*TakeLock, error) {
	f, err := os.OpenFile(filepath.Join(dir, "take.lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		f.Close()
		if errors.Is(err, syscall.EWOULDBLOCK) {
			return nil, errLocked
		}
		return nil, err
	}
	return &TakeLock{f}, nil
}

func (l *TakeLock) Release() {
	if l != nil && l.f != nil {
		l.f.Close()
		l.f = nil
	}
}

func freeBytes(path string) (int64, error) {
	var s syscall.Statfs_t
	if err := syscall.Statfs(path, &s); err != nil {
		return 0, err
	}
	return int64(s.Bavail) * int64(s.Bsize), nil
}
