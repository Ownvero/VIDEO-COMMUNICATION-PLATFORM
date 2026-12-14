package main

import (
	"context"
	"fmt"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// GStreamer is driven through gst-launch-1.0 and gst-inspect-1.0 subprocesses, so this program
// links no GStreamer code. Every element below comes from the system's GStreamer installation.

type Encoder struct {
	Name     string // value for --encoder
	Element  string
	Hardware bool
	Licence  string
	Format   string // raw format fed to the encoder
	props    func(fps, kbps int) string
}

// Preference order for --encoder auto. Hardware first, then the permissively licensed software
// encoder. x264enc (GPL) is only used when it is the sole working encoder or chosen explicitly.
var encoders = []Encoder{
	{Name: "va", Element: "vah264enc", Hardware: true, Format: "NV12",
		Licence: "GStreamer va plugin (gst-plugins-bad, LGPL-2.1-or-later) with the system VA-API driver",
		props: func(fps, kbps int) string {
			return fmt.Sprintf("key-int-max=%d bitrate=%d rate-control=cbr b-frames=0", fps, kbps)
		}},
	{Name: "vaapi", Element: "vaapih264enc", Hardware: true, Format: "NV12",
		Licence: "gstreamer-vaapi (LGPL-2.1-or-later) with the system VA-API driver",
		props: func(fps, kbps int) string {
			return fmt.Sprintf("keyframe-period=%d bitrate=%d rate-control=cbr max-bframes=0", fps, kbps)
		}},
	{Name: "openh264", Element: "openh264enc", Format: "I420",
		Licence: "openh264enc plugin (gst-plugins-bad, BSD) with Cisco libopenh264 (BSD-2-Clause)",
		props: func(fps, kbps int) string {
			return fmt.Sprintf("gop-size=%d bitrate=%d rate-control=bitrate complexity=low enable-frame-skip=false multi-thread=0", fps, kbps*1000)
		}},
	{Name: "x264", Element: "x264enc", Format: "I420",
		Licence: "x264enc plugin (gst-plugins-ugly) with libx264: GPL-2.0-or-later. Optional; do not bundle in a non-GPL distribution",
		props: func(fps, kbps int) string {
			return fmt.Sprintf("key-int-max=%d bitrate=%d speed-preset=veryfast tune=zerolatency", fps, kbps)
		}},
}

type AACEncoder struct{ Element, Licence string }

var aacEncoders = []AACEncoder{
	{"voaacenc", "voaacenc plugin (gst-plugins-bad, LGPL) with VisualOn AAC (Apache-2.0)"},
	{"avenc_aac", "gst-libav (LGPL) with the system FFmpeg AAC encoder (LGPL-2.1-or-later)"},
	{"fdkaacenc", "fdkaacenc plugin (LGPL) with Fraunhofer FDK AAC (FDK AAC licence; review before use)"},
}

// Elements every recording needs, regardless of encoder choice.
var requiredElements = []string{"pipewiresrc", "videoconvert", "videorate", "h264parse",
	"splitmuxsink", "matroskamux", "splitmuxsrc", "matroskademux", "concat", "mp4mux", "qtdemux",
	"decodebin", "pngenc", "fakesink", "identity"}

// Needed only when audio is recorded: lossless FLAC segments, decoded, placed and encoded to
// AAC on join.
var audioElements = []string{"pulsesrc", "audioconvert", "audioresample", "flacenc", "flacparse",
	"flacdec", "audiorate", "fdsink", "fdsrc", "rawaudioparse", "aacparse"}

type Gst struct {
	Launch  string
	Inspect string
	// exists reports whether an element factory is installed. Replaced in tests.
	exists func(element string) bool
	// works runs a tiny encode to check an encoder can actually open its device or library.
	works func(enc Encoder) error
}

func NewGst() *Gst {
	g := &Gst{Launch: "gst-launch-1.0", Inspect: "gst-inspect-1.0"}
	g.exists = func(e string) bool {
		return exec.Command(g.Inspect, "--exists", e).Run() == nil
	}
	g.works = func(enc Encoder) error {
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		desc := fmt.Sprintf("videotestsrc num-buffers=5 ! video/x-raw,width=320,height=240,framerate=30/1 ! videoconvert ! video/x-raw,format=%s ! %s %s ! h264parse ! fakesink",
			enc.Format, enc.Element, enc.props(30, 2000))
		out, err := exec.CommandContext(ctx, g.Launch, append([]string{"-q"}, strings.Fields(desc)...)...).CombinedOutput()
		if err != nil {
			return fmt.Errorf("%s test encode failed: %v: %s", enc.Element, err, lastLine(string(out)))
		}
		return nil
	}
	return g
}

func lastLine(s string) string {
	lines := strings.Split(strings.TrimSpace(s), "\n")
	return lines[len(lines)-1]
}

func (g *Gst) Missing(extra ...string) []string {
	var missing []string
	for _, e := range append(append([]string{}, requiredElements...), extra...) {
		if !g.exists(e) {
			missing = append(missing, e)
		}
	}
	return missing
}

// SelectEncoder returns the requested encoder, or the first one that works for "auto".
// It never silently switches away from an explicitly requested encoder.
func (g *Gst) SelectEncoder(name string) (Encoder, []string, error) {
	var notes []string
	for _, enc := range encoders {
		if name != "auto" && enc.Name != name {
			continue
		}
		if !g.exists(enc.Element) {
			notes = append(notes, enc.Element+": not installed")
			continue
		}
		if err := g.works(enc); err != nil {
			notes = append(notes, err.Error())
			continue
		}
		return enc, notes, nil
	}
	if name != "auto" {
		for _, enc := range encoders {
			if enc.Name == name {
				return Encoder{}, notes, fmt.Errorf("requested encoder %q is unavailable: %s", name, strings.Join(notes, "; "))
			}
		}
		return Encoder{}, nil, fmt.Errorf("unknown encoder %q (choose auto, va, vaapi, openh264 or x264)", name)
	}
	return Encoder{}, notes, fmt.Errorf("no working H.264 encoder: %s", strings.Join(notes, "; "))
}

func (g *Gst) SelectAAC() (AACEncoder, error) {
	for _, a := range aacEncoders {
		if g.exists(a.Element) {
			return a, nil
		}
	}
	return AACEncoder{}, fmt.Errorf("no AAC encoder (fdkaacenc, voaacenc or avenc_aac) is installed")
}

type PartSpec struct {
	Node      uint32
	FPS       int
	Kbps      int
	SegmentNs int64
	Encoder   Encoder
	Audio     []AudioInput // in audio_N pad order
	Pattern   string       // splitmuxsink location, relative to the take directory
	Keepalive int          // ms; pipewiresrc re-sends the last frame when the screen is idle
}

type AudioInput struct {
	Kind   string // mic or desktop
	Device string // PulseAudio/PipeWire source name; empty means the default source
}

// PartPipeline returns gst-launch arguments for one recording part. The PipeWire remote fd is
// inherited as fd 3. Named capsfilters let the supervisor read negotiated caps from -v output.
func PartPipeline(s PartSpec) []string {
	p := fmt.Sprintf("pipewiresrc fd=3 path=%d do-timestamp=true always-copy=true keepalive-time=%d ! capsfilter name=ovsrc caps=video/x-raw"+
		" ! queue max-size-buffers=8 max-size-bytes=134217728 max-size-time=3000000000"+
		" ! videoconvert ! videorate name=ovrate silent=false ! capsfilter name=ovout caps=video/x-raw,format=%s,framerate=%d/1"+
		" ! %s %s ! h264parse ! queue ! sm.video",
		s.Node, s.Keepalive, s.Encoder.Format, s.FPS, s.Encoder.Element, s.Encoder.props(s.FPS, s.Kbps))
	for i, a := range s.Audio {
		dev := ""
		if a.Device != "" {
			dev = " device=" + a.Device
		}
		// Lossless in segments: a single AAC encode happens on join, after pauses are aligned.
		// Timestamp against the pipeline clock with capture latency compensation.
		// The default skew correction can wrap a 32-bit PulseAudio period counter.
		p += fmt.Sprintf(" pulsesrc%s provide-clock=false slave-method=re-timestamp client-name=ownvero-%s ! capsfilter name=ov%s caps=audio/x-raw"+
			" ! audioconvert ! audioresample ! audio/x-raw,format=S16LE,rate=48000,channels=2 ! flacenc ! queue max-size-time=3000000000 ! sm.audio_%d",
			dev, a.Kind, a.Kind, i)
	}
	p += fmt.Sprintf(" splitmuxsink name=sm muxer-factory=matroskamux location=%s max-size-time=%d send-keyframe-requests=true",
		s.Pattern, s.SegmentNs)
	return append([]string{"-e", "-m", "-v"}, strings.Fields(p)...)
}

// discard consumes a splitmuxsrc pad that a pass does not use. async=false keeps a blocked
// part from holding the pipeline in preroll.
func discard(pad string) string {
	return fmt.Sprintf(" %s ! queue ! fakesink sync=false async=false", pad)
}

// VideoJoinPipeline concatenates the H.264 of every part, without re-encoding, into an MP4.
// parts holds one splitmuxsrc glob per part; audio is the number of audio pads to discard.
func VideoJoinPipeline(parts []string, audio, fps int, out string) []string {
	// The source is constant frame rate. Quantise Matroska's millisecond PTS
	// to integer frame ticks before remux. Otherwise a fractional final sample
	// can fall outside the AAC/video edit list despite a correct MP4 sample count.
	p := fmt.Sprintf("concat name=c ! h264parse ! mp4mux trak-timescale=%d movie-timescale=%d ! filesink async=false location=%s", fps, fps, out)
	for i, glob := range parts {
		p += fmt.Sprintf(" splitmuxsrc location=%s name=s%d s%d.video_0 ! queue ! c.sink_%d", glob, i, i, i)
		for a := 0; a < audio; a++ {
			p += discard(fmt.Sprintf("s%d.audio_%d", i, a))
		}
	}
	return append([]string{"-q"}, strings.Fields(p)...)
}

// AudioDecodePipeline writes one part's audio track to stdout as raw S16LE, 48 kHz stereo.
// audiorate starts at the first buffer and then fills gaps or drops overlaps against the
// capture timestamps, so output sample n is n/48000 s after the track's first buffer.
func AudioDecodePipeline(glob string, track, audio int) []string {
	p := fmt.Sprintf("splitmuxsrc location=%s name=s s.audio_%d ! queue ! flacparse ! flacdec ! audioconvert ! audioresample"+
		" ! audio/x-raw,format=S16LE,rate=48000,channels=2,layout=interleaved ! audiorate skip-to-first=true ! fdsink fd=1 sync=false async=false", glob, track)
	p += discard("s.video_0")
	for a := 0; a < audio; a++ {
		if a != track {
			p += discard(fmt.Sprintf("s.audio_%d", a))
		}
	}
	return append([]string{"-q"}, strings.Fields(p)...)
}

// AudioEncodePipeline reads the assembled track (raw S16LE, 48 kHz stereo) from stdin and
// encodes it to AAC once. The channel count is pinned: left alone, voaacenc fixates to mono.
func AudioEncodePipeline(aac AACEncoder, out, faststart string) []string {
	p := fmt.Sprintf("fdsrc fd=0 ! rawaudioparse use-sink-caps=false format=pcm pcm-format=s16le sample-rate=48000 num-channels=2"+
		" ! audioconvert ! audio/x-raw,channels=2 ! %s ! aacparse ! mp4mux faststart=true faststart-file=%s ! filesink location=%s",
		aac.Element+aacProps(aac), faststart, out)
	return append([]string{"-q"}, strings.Fields(p)...)
}

func aacProps(a AACEncoder) string {
	if a.Element == "avenc_aac" || a.Element == "voaacenc" {
		return " bitrate=192000"
	}
	return ""
}

// MuxPipeline combines the joined video and the AAC tracks into the final MP4 without re-encoding.
func MuxPipeline(video string, audio []string, out, faststart string) []string {
	p := fmt.Sprintf("filesrc location=%s ! qtdemux name=v v.video_0 ! queue ! h264parse ! mp4mux name=m faststart=true faststart-file=%s ! filesink location=%s",
		video, faststart, out)
	for i, f := range audio {
		p += fmt.Sprintf(" filesrc location=%s ! qtdemux name=a%d a%d.audio_0 ! queue ! aacparse ! m.audio_%d", f, i, i, i)
	}
	return append([]string{"-q"}, strings.Fields(p)...)
}

// ---- gst-launch output parsing ----

var (
	reRate     = regexp.MustCompile(`GstVideoRate:ovrate: (duplicate|drop) = ([0-9]+)$`)
	reCaps     = regexp.MustCompile(`GstCapsFilter:(ov[a-z]+)\.GstPad:src: caps = (.+)$`)
	reFragment = regexp.MustCompile(`splitmuxsink-fragment-(opened|closed), (?:fragment-id=\(uint\)\d+, )?location=\(string\)"?([^",]+)"?, running-time=\(guint64\)(\d+)`)
	reError    = regexp.MustCompile(`^ERROR: (?:from element )?(.*)$`)
)

type GstEvent struct {
	Kind     string // caps, opened, closed, error, eos, duplicate, drop
	Frames   uint64
	Element  string
	Value    string
	Location string
	TimeNs   uint64
}

func ParseGstLine(line string) (GstEvent, bool) {
	if m := reFragment.FindStringSubmatch(line); m != nil {
		t, err := strconv.ParseUint(m[3], 10, 64)
		if err != nil || segmentPart(m[2]) == 0 {
			return GstEvent{}, false
		}
		return GstEvent{Kind: m[1], Location: m[2], TimeNs: t}, true
	}
	if m := reRate.FindStringSubmatch(line); m != nil {
		n, err := strconv.ParseUint(m[2], 10, 64)
		return GstEvent{Kind: m[1], Frames: n}, err == nil
	}
	if m := reCaps.FindStringSubmatch(line); m != nil {
		if m[2] == "NULL" {
			return GstEvent{}, false
		}
		return GstEvent{Kind: "caps", Element: m[1], Value: m[2]}, true
	}
	if m := reError.FindStringSubmatch(line); m != nil {
		return GstEvent{Kind: "error", Value: m[1]}, true
	}
	if strings.HasPrefix(line, "Got EOS from element") {
		return GstEvent{Kind: "eos"}, true
	}
	return GstEvent{}, false
}

// Caps is the subset of a raw video caps string the recorder reports and checks.
type Caps struct {
	Format       string `json:"format,omitempty"`
	Width        int    `json:"width"`
	Height       int    `json:"height"`
	Framerate    string `json:"framerate,omitempty"`
	MaxFramerate string `json:"max_framerate,omitempty"`
}

var reCapsField = regexp.MustCompile(`(\w[\w-]*)=\((\w+)\)("[^"]*"|[^,]+)`)

func ParseCaps(s string) Caps {
	var c Caps
	for _, m := range reCapsField.FindAllStringSubmatch(s, -1) {
		v := strings.Trim(m[3], `"`)
		switch m[1] {
		case "format":
			c.Format = v
		case "width":
			c.Width, _ = strconv.Atoi(v)
		case "height":
			c.Height, _ = strconv.Atoi(v)
		case "framerate":
			c.Framerate = v
		case "max-framerate":
			c.MaxFramerate = v
		}
	}
	return c
}

// Fraction parses "30/1" and returns ok=false for malformed values.
func Fraction(s string) (float64, bool) {
	n, d, found := strings.Cut(s, "/")
	if !found {
		return 0, false
	}
	a, err1 := strconv.Atoi(n)
	b, err2 := strconv.Atoi(d)
	if err1 != nil || err2 != nil || b == 0 {
		return 0, false
	}
	return float64(a) / float64(b), true
}

// CheckSourceCaps refuses a recording that cannot deliver what was asked for. Output is never
// scaled, so the source size is the output size; a frame rate above what the source advertises
// would only be reached by duplicating frames, which must be the user's explicit choice.
func CheckSourceCaps(c Caps, fps int, expect string) error {
	if c.Width <= 0 || c.Height <= 0 {
		return fmt.Errorf("source caps have no size")
	}
	if c.Width%2 != 0 || c.Height%2 != 0 {
		return fmt.Errorf("source is %dx%d; H.264 4:2:0 output needs even dimensions and this recorder does not crop or scale", c.Width, c.Height)
	}
	if expect != "" && expect != fmt.Sprintf("%dx%d", c.Width, c.Height) {
		return fmt.Errorf("source negotiated %dx%d but %s was requested; output is never scaled", c.Width, c.Height, expect)
	}
	limit := c.MaxFramerate
	if limit == "" {
		limit = c.Framerate
	}
	if max, ok := Fraction(limit); ok && max > 0 && float64(fps) > max+0.001 {
		return fmt.Errorf("source offers at most %s fps but %d fps was requested; choose --fps %d or lower", limit, fps, int(max))
	}
	return nil
}
