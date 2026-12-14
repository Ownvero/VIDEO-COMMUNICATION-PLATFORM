// Command ownvero-record captures the screen on Linux through the XDG ScreenCast portal and
// GStreamer, writing crash-resistant segments that are joined and verified on stop.
package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

var version = "dev"

const usage = `ownvero-record: native Linux screen recorder for Ownvero (XDG ScreenCast portal + GStreamer)

Usage:
  ownvero-record probe   [--source monitor|window] [--cursor embedded|hidden] [--encoder NAME]
  ownvero-record record  --out DIR [options]
  ownvero-record recover --out DIR [--full-decode] [--keep-segments]
  ownvero-record inspect FILE...

While recording: SIGUSR1 pauses or resumes, SIGINT/SIGTERM stops, joins and verifies.
Events are written to stdout as JSON lines; diagnostics go to stderr.
Run "ownvero-record record -h" for recording options.
`

func logf(format string, args ...any) {
	fmt.Fprintf(os.Stderr, "ownvero-record: "+format+"\n", args...)
}

func emit(event string, fields map[string]any) {
	if fields == nil {
		fields = map[string]any{}
	}
	fields["event"] = event
	fields["time_ms"] = nowMs()
	b, _ := json.Marshal(fields)
	fmt.Println(string(b))
}

// parseBytes accepts plain bytes or K/M/G suffixes (binary units), e.g. 512M or 1G.
func parseBytes(s string) (int64, error) {
	s = strings.TrimSuffix(strings.TrimSuffix(strings.ToUpper(strings.TrimSpace(s)), "B"), "I")
	mult := int64(1)
	switch {
	case strings.HasSuffix(s, "K"):
		mult = 1 << 10
	case strings.HasSuffix(s, "M"):
		mult = 1 << 20
	case strings.HasSuffix(s, "G"):
		mult = 1 << 30
	}
	if mult > 1 {
		s = s[:len(s)-1]
	}
	n, err := strconv.ParseFloat(s, 64)
	if err != nil || n < 0 || math.IsNaN(n) || n*float64(mult) >= 1<<63 {
		return 0, fmt.Errorf("invalid size %q", s)
	}
	return int64(n * float64(mult)), nil
}

type bytesFlag struct{ v *int64 }

func (b bytesFlag) String() string {
	if b.v == nil {
		return ""
	}
	return human(*b.v)
}
func (b bytesFlag) Set(s string) error {
	n, err := parseBytes(s)
	if err == nil {
		*b.v = n
	}
	return err
}

func main() {
	if len(os.Args) < 2 {
		fmt.Fprint(os.Stderr, usage)
		os.Exit(exitError)
	}
	var err error
	switch os.Args[1] {
	case "--version", "version":
		fmt.Println("ownvero-record", version)
		return
	case "probe":
		err = runProbe(os.Args[2:])
	case "record":
		err = runRecord(os.Args[2:])
	case "recover":
		err = runRecover(os.Args[2:])
	case "inspect":
		err = runInspect(os.Args[2:])
	case "-h", "--help", "help":
		fmt.Print(usage)
		return
	default:
		fmt.Fprint(os.Stderr, usage)
		os.Exit(exitError)
	}
	if err != nil {
		logf("%v", err)
		var e *codedError
		if errors.As(err, &e) {
			emit("error", map[string]any{"code": e.code, "message": e.Error()})
			os.Exit(e.code)
		}
		emit("error", map[string]any{"code": exitError, "message": err.Error()})
		os.Exit(exitError)
	}
}

func runProbe(args []string) error {
	fs := flag.NewFlagSet("probe", flag.ExitOnError)
	source := fs.String("source", "monitor", "source type to check: monitor or window")
	cursor := fs.String("cursor", "embedded", "cursor mode to check: embedded or hidden")
	encoder := fs.String("encoder", "auto", "encoder to check: auto, va, vaapi, openh264 or x264")
	fs.Parse(args)
	g := NewGst()
	missing := g.Missing()
	out := map[string]any{"missing_elements": missing}
	enc, notes, err := g.SelectEncoder(*encoder)
	out["encoder_notes"] = notes
	if err == nil {
		out["encoder"] = enc.Element
		out["encoder_hardware"] = enc.Hardware
		out["encoder_licence"] = enc.Licence
	} else {
		out["encoder_error"] = err.Error()
	}
	if aac, err := g.SelectAAC(); err == nil {
		out["aac"] = aac.Element
	}
	var result error
	if p, perr := ConnectPortal(); perr != nil {
		out["portal_error"] = perr.Error()
		result = fail(exitUnsupported, "%v", perr)
	} else {
		defer p.Close()
		info, ierr := p.Info()
		if ierr != nil {
			out["portal_error"] = ierr.Error()
			result = fail(exitUnsupported, "%v", ierr)
		} else {
			out["portal_version"] = info.Version
			out["source_types"] = maskNames(info.SourceTypes, sourceNames)
			out["cursor_modes"] = maskNames(info.CursorModes, cursorNames)
			if _, _, cerr := info.CheckRequest(*source, *cursor); cerr != nil {
				out["request_error"] = cerr.Error()
				result = fail(exitUnsupported, "%v", cerr)
			}
		}
	}
	if err != nil && result == nil {
		result = fail(exitUnsupported, "%v", err)
	}
	if len(missing) > 0 && result == nil {
		result = fail(exitUnsupported, "missing GStreamer elements: %s", strings.Join(missing, ", "))
	}
	emit("probe", out)
	return result
}

func runRecord(args []string) error {
	fs := flag.NewFlagSet("record", flag.ExitOnError)
	o := RecordOptions{MinFree: 1 << 30, Reserve: 256 << 20}
	fs.StringVar(&o.Root, "out", "", "directory that holds take-* folders (required)")
	fs.StringVar(&o.Source, "source", "monitor", "portal source type: monitor or window")
	fs.StringVar(&o.Cursor, "cursor", "embedded", "cursor mode: embedded or hidden")
	fs.IntVar(&o.FPS, "fps", 30, "constant output frame rate; refused if the source advertises less")
	fs.StringVar(&o.ExpectSize, "expect-size", "", "refuse unless the source negotiates exactly WIDTHxHEIGHT")
	fs.StringVar(&o.Mic, "mic", "", `record a microphone: "default" or a PulseAudio/PipeWire source name`)
	fs.StringVar(&o.Desktop, "desktop-audio", "", `record output audio: "default" (monitor of the default sink) or a source name`)
	fs.StringVar(&o.Encoder, "encoder", "auto", "H.264 encoder: auto, va, vaapi, openh264 or x264 (GPL)")
	fs.IntVar(&o.Kbps, "bitrate", 8000, "video bitrate in kbit/s")
	fs.DurationVar(&o.Segment, "segment", 4*time.Second, "segment length; a crash loses at most about this much")
	fs.Var(bytesFlag{&o.MinFree}, "min-free", "refuse to start below this much free space")
	fs.Var(bytesFlag{&o.Reserve}, "reserve", "stop when free space falls below this plus the space needed to join")
	fs.DurationVar(&o.Duration, "duration", 0, "stop automatically after this much recorded time (0 = until stopped)")
	fs.DurationVar(&o.FirstFrame, "first-frame-timeout", 10*time.Second, "stop if PipeWire delivers no video within this time")
	fs.BoolVar(&o.AllowReselect, "allow-reselect", false, "allow manual source reselection on resume when the portal cannot restore the same source")
	fs.BoolVar(&o.KeepSegments, "keep-segments", false, "keep segment files after a verified join")
	fs.BoolVar(&o.FullDecode, "full-decode", true, "decode every frame and audio packet before promoting the result")
	fs.Parse(args)
	if o.Root == "" {
		return fail(exitError, "--out is required")
	}
	if o.FPS < 1 || o.FPS > 240 || o.Kbps < 100 || o.Segment < time.Second {
		return fail(exitError, "--fps must be 1-240, --bitrate at least 100 and --segment at least 1s")
	}
	if o.Duration < 0 || o.FirstFrame <= 0 || o.Segment > 24*time.Hour {
		return fail(exitError, "invalid capture duration, first-frame timeout or segment length (maximum 24h)")
	}
	if o.MinFree < o.Reserve {
		return fail(exitError, "--min-free must be at least --reserve")
	}
	root, err := filepath.Abs(o.Root)
	if err != nil {
		return err
	}
	o.Root = root
	return Record(o, NewGst())
}

func runRecover(args []string) error {
	fs := flag.NewFlagSet("recover", flag.ExitOnError)
	root := fs.String("out", "", "directory that holds take-* folders (required)")
	full := fs.Bool("full-decode", true, "decode every frame and audio packet before promoting")
	keep := fs.Bool("keep-segments", false, "keep segment files after a verified join")
	reserve := int64(64 << 20)
	fs.Var(bytesFlag{&reserve}, "reserve", "free space that must remain after joining")
	fs.Parse(args)
	if *root == "" {
		return fail(exitError, "--out is required")
	}
	failed, err := NewGst().Recover(*root, JoinOptions{FullDecode: *full, KeepSegments: *keep, ReserveBytes: reserve}, logf)
	if err != nil {
		return err
	}
	if failed > 0 {
		return fail(exitJoinFailed, "%d take(s) could not be recovered; their segments were kept", failed)
	}
	return nil
}

func runInspect(args []string) error {
	for _, a := range args {
		info, err := Inspect(a)
		if err != nil {
			return err
		}
		b, _ := json.Marshal(info)
		fmt.Println(string(b))
	}
	return nil
}
