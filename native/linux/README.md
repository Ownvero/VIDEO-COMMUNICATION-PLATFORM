# Ownvero native Linux recorder

`ownvero-record` is a command-line screen recorder for Wayland desktops. It asks for a screen through the [XDG Desktop Portal ScreenCast interface](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.ScreenCast.html), records the PipeWire stream with GStreamer into crash-resistant segments, and on stop joins them into one MP4 that Studio can import. It also records the microphone and desktop audio as separate tracks if you ask.

The Linux build uses the terminal. To work in Studio, import `take.mp4`, or `mic.m4a` and `desktop.m4a` as separate tracks.

## Linux x86-64 internal installer

Install the runtime packages below first. On a Wayland desktop with its normal ScreenCast portal backend, extract the Linux archive and run these commands from the extracted directory.

```sh
sha256sum --check SHA256SUMS
./install.sh
"$HOME/.local/bin/ownvero-record" --version
"$HOME/.local/bin/ownvero-record" probe
"$HOME/.local/bin/ownvero-record" record --out "$HOME/Videos/Ownvero" --duration 15s --mic default
```

The installer verifies the files and places the binary in `~/.local/bin` without root access. Verify the outer archive against the supplied checksum before extracting. Keep the licence notices with your archive. Back up an existing recorder and run `./install.sh --upgrade` to replace it. To roll back, rerun the previous package's installer with `--upgrade`. To uninstall, remove only `~/.local/bin/ownvero-record`. Keep the take directories until you verify the imported movie and audio.

For internal testing, watch the movie, listen separately to every requested audio track and check the final JSON event for warnings. Keep the complete take directory for a failed join or partial capture. Use `recover --out` on the directory **containing** the takes. The binary is unsigned and uses system codecs. The test portal patches, test media and GStreamer binaries are excluded.

## Evidence status

The table below preserves the earlier Ubuntu results. The consolidated build's Debian results, known startup stalls and hardware requirements are recorded separately in the repository at `docs/linux.md` and `docs/evidence/rc3/linux.txt`.


| Level | What it covers |
| --- | --- |
| Built | Go 1.24.7 on Ubuntu 24.04.5 (x86_64) with GStreamer 1.24.2. `go vet` and `go test` pass. |
| Ran on headless sway with xdg-desktop-portal-wlr | Every scenario in [`test.sh`](test.sh) was run on a headless rig, using real portal, PipeWire and GStreamer processes with no GPU. The rig ran sway 1.9 with the pixman renderer, PipeWire 1.0.5, WirePlumber 0.4.17, xdg-desktop-portal 1.18.4 and xdg-desktop-portal-wlr 0.7.1. That xdg-desktop-portal-wlr build carried a [one-line rig patch](rig/xdpw-shm-only.patch) so it can share memory buffers without a GPU. The scenarios cover monitor capture, microphone and desktop audio, SIGKILL and recovery, backend loss, low disk, the caps refusal and pause/resume with A/V alignment. Results are in [docs/linux.md](../../docs/linux.md#evidence). |
| Untested | GNOME (xdg-desktop-portal-gnome) and KDE (xdg-desktop-portal-kde) are untested. So are any real GPU, monitor or desktop session, hardware encoders (`vah264enc` and `vaapih264enc` were not available on the test machine), window capture and the portal picker with a person choosing or cancelling. Also untested: HiDPI scaling, multiple monitors, hotplug, suspend, Flatpak sandboxing, power loss, and takes longer than 55 seconds. **Do not claim support for any Linux desktop from this evidence.** |

## Requirements

Runtime requirements:

- A Wayland session with `xdg-desktop-portal` and a backend that implements ScreenCast.
- PipeWire.
- `gst-launch-1.0` and `gst-inspect-1.0` (`gstreamer1.0-tools`).
- `gstreamer1.0-pipewire` and `gstreamer1.0-plugins-{base,good,bad}`.
- For audio, `pactl` (`pulseaudio-utils`) and a PulseAudio-compatible server such as pipewire-pulse.
- Optional: `gstreamer1.0-plugins-ugly` for x264, `gstreamer1.0-libav` for `avenc_aac`, and a VA-API driver for hardware encoding.

To build, you need Go 1.24.7 or later (the `go.mod` minimum). From this directory:

```sh
go build -trimpath -o ownvero-record .
./ownvero-record probe
```

`probe` prints the portal version, the source types and cursor modes on offer, the encoder that `auto` would pick, and any missing GStreamer elements. It exits 2 if the requested source cannot be recorded.

## Recording

```sh
./ownvero-record record --out ~/Videos/Ownvero --mic default --desktop-audio default
# SIGUSR1 pauses or resumes; Ctrl-C or SIGTERM stops, joins and verifies.
./ownvero-record recover --out ~/Videos/Ownvero      # after a crash, power loss or failed join
./ownvero-record inspect take.mp4 seg-001-00000.mkv  # independent container summary as JSON
```

| Flag | Default | Meaning |
| --- | --- | --- |
| `--out DIR` | required | Holds one `take-YYYYMMDD-HHMMSS-xxxx/` folder per recording. |
| `--source` | `monitor` | `monitor` or `window`. Refused (exit 2) unless the portal advertises it. |
| `--cursor` | `embedded` | `embedded` or `hidden`. Refused unless the portal advertises it. |
| `--fps` | 30 | Constant output rate. Refused if the source advertises a lower maximum rate. |
| `--expect-size WxH` | none | Refuse (exit 6) unless the stream negotiates exactly this size. |
| `--mic` | off | `default` (the default source, refused if it is a monitor) or a source name from `pactl list short sources`. |
| `--desktop-audio` | off | `default` (monitor of the default sink) or a source name. Captures everything played on that output. |
| `--encoder` | `auto` | `auto`, `va`, `vaapi`, `openh264` or `x264`. An explicit choice never falls back. |
| `--bitrate` | 8000 | Video kbit/s. |
| `--segment` | 4s | Target fragment length. An interruption can lose unflushed media. |
| `--min-free` | 1G | Refuse to start below this free space (exit 3). |
| `--reserve` | 256M | Stop gracefully when free space falls below this plus one segment's worth. |
| `--duration` | none | Stop after this much recorded time. |
| `--first-frame-timeout` | 10s | Stop if PipeWire delivers no frame. |
| `--keep-segments` | off | Keep segments after a verified join. |
| `--full-decode` | on | Decode the movie and compare the decoded video count with the source segments. Setting `--full-decode=false` keeps the originals. |
| `--allow-reselect` | off | Allow manual reselection if the portal supplies neither a restore token nor a stable stream ID. |

Exit codes:

| Code | Meaning |
| --- | --- |
| 0 | Saved and verified. |
| 1 | Error. |
| 2 | Unsupported: portal, source type, cursor mode, encoder or GStreamer elements. |
| 3 | Low disk at start. |
| 4 | Cancelled in the picker or before start. |
| 5 | Join or verification failed, segments kept. |
| 6 | Refused after negotiation (size or rate), segments kept. |

stdout carries one JSON object per line. Events are `take`, `stream`, `caps` (negotiated source and output caps), `recording`, `segment`, `cadence`, `paused`, `resumed`, `resume-refused`, `saved`, `recovered` and `error`. Diagnostics go to stderr. Each part's GStreamer output is kept in `gst-part-NNN.log`.

A take folder holds:

- `take.json`, the journal;
- `take.lock`;
- `seg-PPP-NNNNN.mkv` segments (H.264 and FLAC), deleted after a verified join unless `--keep-segments`;
- `take.mp4` (H.264 video, plus one AAC track per audio input);
- `mic.m4a` and `desktop.m4a` (the same AAC tracks as separate files);
- `poster.png` (the first decoded frame).

## How it works

### Portal

The portal checks happen before any file or session exists:

1. Ping the portal and resolve its unique bus name. Signals from any other sender are ignored.
2. Read `version`, `AvailableSourceTypes` and `AvailableCursorModes`, and refuse requests the portal does not advertise.

Then the session itself:

1. `CreateSession`.
2. `SelectSources` with one source, the requested type and `cursor_mode`. On portal version 4 and later it also sends `persist_mode=1`.
3. `Start`.
4. `OpenPipeWireRemote`. The fd is passed to `gst-launch-1.0` as fd 3 and recorded with `pipewiresrc fd=3 path=<node>`.

The recorder also subscribes to the session's `Closed` signal.

### Caps

Negotiated source caps and output caps are reported as `caps` events and stored per part in the journal. The output is never scaled.

- **Size.** Odd sizes are refused. So is a mismatch with `--expect-size`.
- **Frame rate.** A source whose advertised maximum rate is below `--fps` is refused rather than silently recorded at a lower rate. Sources that advertise a variable rate (`framerate=0/1`, as xdg-desktop-portal-wlr does) are converted to a constant rate by `videorate`. `pipewiresrc keepalive-time` repeats the last frame while the screen is static. The journal and `cadence` event include the numbers of frames dropped and repeated by `videorate`. They cannot measure frames lost upstream in a compositor or driver. The raw queue applies backpressure at eight buffers or 128 MiB, whichever is reached first.

### Segments and journal

`splitmuxsink` writes Matroska segments of about `--segment` each. Matroska stays demuxable when truncated.

- **When a segment closes**, the recorder fsyncs it, streams its SHA-256 and saves its size and digest in `take.json`, then saves `take.json` atomically (temp file, fsync, rename, directory fsync).
- **While recording**, an exclusive `flock` on `take.lock` stops `recover` from touching a live take.
- **Audio** is stored as lossless FLAC in segments and encoded to AAC once, at join time.

### Stop, join and verify

On stop, each part receives EOS so the last segment is finalised. The join then runs in three passes:

1. **Video.** Per-part `splitmuxsrc` feeds `concat`, then `h264parse` and `mp4mux`. The recorder copies the compressed frames, normalises the video-only sample durations to the requested constant frame rate and reads timestamps only at part boundaries. This prevents a final sample being clipped by fractional edit-list rounding.
2. **Audio, per input.** Each part's FLAC is decoded to raw PCM by its own `gst-launch-1.0` process. `audiorate` keeps the sample count consistent with the capture timestamps. Go places the samples on a timeline exactly as long as the joined video:
   - each part starts at the joined time of its first video frame, plus that part's measured audio offset;
   - audio before a part's first frame, or past the start of the next part, is dropped, so sound from around a pause never overlaps the resumed part;
   - gaps become silence.

   One encoder process reads the timeline from a pipe and writes AAC. No temporary PCM files are written.
3. **Mux.** The final MP4 is muxed from the joined video and audio.

An earlier design mixed the parts with `audiomixer`. It was replaced because, on the rig, it deadlocked once and once wrote a smaller file from identical segments. See [docs/linux.md](../../docs/linux.md#defects-found-and-fixed).

Everything is written to `.staging-*` files. Verification uses this program's own dependency-free MP4 and Matroska readers, not GStreamer:

- the video frame count equals the sum over the segments that were used;
- the size matches the negotiated size;
- the duration matches frames ÷ fps;
- each audio track is stereo AAC, non-empty and within 0.1 s of the video duration, and matches its `.m4a`;
- the first frame decodes, which writes `poster.png`;
- with `--full-decode`, every packet decodes.

Only then are the staging files renamed into place and the journal set to `complete`. Originals are removed only after full verification with no skips and without `--keep-segments`. If any step fails, the take is marked `failed`, every segment is kept and the exit code is 5.

Missing, unreadable or changed segments are listed in the journal. If any segment is skipped, all available originals are kept. A partial movie saved during recording is reported with exit 5. A recovered partial movie lists the skipped names in `result.segments_skipped`. A near-silent PCM track adds a warning to `issues` before promotion.

### Recovery

`recover` scans `--out` for takes that are not `complete`. It locks each take before reading the journal and only removes a directory containing recorder metadata without any referenced segments or other files. For the rest, it joins both journaled segments and any `seg-*.mkv` on disk that the journal does not list yet. A segment left open by SIGKILL is used if GStreamer can demux it.

### Pause and resume

**Pause** sends EOS to the current part and closes the portal session, so the desktop's sharing indicator goes away.

**Resume** opens a new session that passes the restore token. A backend can show the picker again. A different reported stream ID, type or size stops the take. Without a token or stable ID the operator must explicitly opt into reselection with `--allow-reselect`. A backend that silently ignores a token and supplies no ID cannot be distinguished from a successful restore.

A new session per part is deliberate. On the rig, a second PipeWire consumer on the same xdg-desktop-portal-wlr session received no frames.

### Disk space

Recording is refused below `--min-free`. While recording, free space is checked every second. Below `--reserve` plus one segment's estimated size, the take stops gracefully and joins.

The join itself refuses to start without room for the output and keeps the segments. `recover` can finish it later, once space has been freed.

### Revocation and failures

Several events end the take, and what was recorded is finalised:

- the portal `Closed` signal;
- a PipeWire stream error, such as "target not found" when the backend or node disappears;
- a stall longer than 3 × segment + 5 s;
- a GStreamer `ERROR`.

The child pipeline runs in its own process group with `Pdeathsig=SIGINT`, and a 20 s watchdog kills it if EOS never arrives.

## Encoders

`--encoder auto` tries the encoders in the order below. Each one must pass a real test encode before it is used, not merely be installed. Probe notes go to stderr.

| Order | Element | Kind | Licence |
| --- | --- | --- | --- |
| 1 | `vah264enc` | Hardware (VA-API) | gst-plugins-bad, LGPL-2.1-or-later, plus the system VA driver |
| 2 | `vaapih264enc` | Hardware (VA-API) | gstreamer-vaapi, LGPL-2.1-or-later, plus the system VA driver |
| 3 | `openh264enc` | Software, the documented fallback | gst-plugins-bad plugin (BSD), libopenh264 (BSD-2-Clause) |
| 4 | `x264enc` | Software, optional | gst-plugins-ugly (LGPL) wrapper around **libx264, GPL-2.0-or-later** |

`auto` reaches x264 only when nothing above it works. Ownvero must not bundle x264 in a non-GPL distribution. Ship it only as the user's own system package, or exclude it with `--encoder openh264`.

Cisco's patent licence applies only to the OpenH264 binaries that Cisco distributes. Distribution builds such as Ubuntu's `libopenh264-7 2.4.1+dfsg` do not carry it.

The AAC encoder is chosen in this order: `voaacenc`, `avenc_aac`, `fdkaacenc`. FDK is used only if the other two are absent. Its licence is not an OSI licence and needs review before any distribution.

H.264 and AAC patent exposure is outside the scope of any open-source licence. See [docs/references.md](../../docs/references.md#media-distribution-checks).

## Dependencies and licences

Nothing from GStreamer, PipeWire or FFmpeg is linked into `ownvero-record`. It runs the system's `gst-launch-1.0`, `gst-inspect-1.0` and `pactl` as child processes. A distribution that bundles GStreamer (Flatpak, AppImage) must apply the LGPL obligations and the project's own policy in [docs/references.md](../../docs/references.md).

| Dependency | Used for | Licence | Linked? |
| --- | --- | --- | --- |
| Go standard library 1.24.7 | Everything | BSD-3-Clause | Yes |
| [github.com/godbus/dbus/v5](https://github.com/godbus/dbus/blob/v5.2.4/LICENSE) v5.2.4 | Portal D-Bus calls | BSD-2-Clause | Yes |
| golang.org/x/sys v0.27.0 | Listed in `go.mod` as an indirect requirement of godbus. `go list -deps` shows it is not compiled into the Linux binary. | BSD-3-Clause | No |
| GStreamer core and gst-plugins-base and good (`videoconvert`, `videorate`, `splitmuxsink`, `splitmuxsrc`, `matroskamux` and `matroskademux`, `concat`, `mp4mux`, `qtdemux`, `audiorate`, `rawaudioparse`, `fdsrc` and `fdsink`, `flacenc`, `flacdec`, `pulsesrc`, `pngenc`) | Pipelines | LGPL (Ubuntu's copyright files record LGPL-2+). libFLAC is BSD-3-Clause; libpng is under the libpng licence. | No, system subprocess |
| gst-plugins-bad (`h264parse`, `vah264enc`, `openh264enc`, `voaacenc`) | Parsing and encoding | LGPL-2+, except the openh264 plugin, which is BSD. libopenh264 is BSD-2-Clause; vo-aacenc is Apache-2.0. | No, system subprocess |
| PipeWire `pipewiresrc` (`gstreamer1.0-pipewire`) | Screen frames | MIT | No, system subprocess |
| gstreamer-vaapi (`vaapih264enc`) | Optional hardware encoder | LGPL-2.1-or-later | No, system subprocess |
| gst-plugins-ugly `x264enc` with libx264 | Optional software encoder | **GPL-2.0-or-later** | No, and must stay optional |
| gst-libav `avenc_aac` with FFmpeg | Optional AAC encoder | LGPL-2.1-or-later (configuration-dependent) | No, system subprocess |
| `pactl` (pulseaudio-utils) | Resolving default audio devices | LGPL-2.1-or-later | No, subprocess |
| xdg-desktop-portal, backends, D-Bus | Portal service | LGPL-2+ (portal), MIT (xdg-desktop-portal-wlr) | No, system services |

Test-only tools are not shipped. `ffprobe` and `ffmpeg` (FFmpeg, LGPL or GPL depending on the build) are the independent verifier in `test.sh` and `rig/sync.py`. The rig also uses sway (MIT), WirePlumber (MIT) and a [patched](rig/xdpw-shm-only.patch) xdg-desktop-portal-wlr (MIT).

## Tests

```sh
native/linux/test.sh                       # unit tests, build, then the rig with the stock backend
UNIT_ONLY=1 native/linux/test.sh           # no rig
XDPW=$(native/linux/rig/build-xdpw.sh /tmp/xdpw) native/linux/test.sh
```

`go test` covers the following, with GStreamer test sources and a fake portal on a private `dbus-daemon`:

- journal atomicity and locking;
- caps and portal capability checks;
- encoder selection;
- pipeline construction;
- a two-part join with audio offsets;
- corrupt and truncated segments;
- recovery, including a locked take;
- join refusal on low space;
- portal signal sender checks.

The rig ([rig/rig.sh](rig/rig.sh)) needs these packages: `sway pipewire wireplumber pipewire-pulse pulseaudio-utils xdg-desktop-portal xdg-desktop-portal-wlr dbus gstreamer1.0-tools gstreamer1.0-pipewire gstreamer1.0-x gstreamer1.0-libav gstreamer1.0-plugins-{base,good,bad,ugly} ffmpeg python3`. The disk-fill and subsequent recovery scenarios require a private tmpfs mount. The free-space refusal runs without it.

Everything runs under a private `XDG_RUNTIME_DIR` and D-Bus with `chooser_type=none`, so no real session is touched.

Stock xdg-desktop-portal-wlr 0.7.1 refuses `Start` without a GPU. In that case `test.sh` checks that the recorder reports the refusal (exit 2) and stops. [rig/build-xdpw.sh](rig/build-xdpw.sh) builds the patched backend from the Ubuntu source package. The patch is a test-rig change only. On Debian trixie, set `XDPW_SOURCE_VERSION=0.7.1-2`. For a separate compatibility run with PipeWire 1.4.2, set `XDPW_EMPTY_CORRUPT=1` on the build script and use a fresh work directory. This second rig patch sets the length of a corrupt shared-memory buffer to zero until a valid frame arrives. Report these results separately. Neither patch is installed on a user's desktop.
