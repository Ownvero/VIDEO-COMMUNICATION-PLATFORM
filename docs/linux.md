# Linux capture

Reviewed 14 December 2026. [native/linux](../native/linux/README.md) contains `ownvero-record`, a command-line recorder for Wayland desktops. It uses the XDG Desktop Portal ScreenCast interface and PipeWire, and runs GStreamer as subprocesses. It writes crash-resistant segments, then joins and verifies them into an MP4 with separate microphone and desktop audio tracks that Studio can import.

**Internal testing only.** The Linux recorder is a standalone Wayland CLI. Import its files into Studio. GNOME, KDE, physical monitors, GPUs and a human-operated portal picker still need hardware verification.

## Consolidated candidate 0.4.0-rc.3

Extract `Ownvero-0.4.0-rc.3-linux-x64.tar.gz`, check the manifest and run `./install.sh` as your normal user. See [installation and runtime packages](../native/linux/README.md#linux-x86-64-internal-installer). Build with `native/linux/package.sh` from a checkout. System codecs, GStreamer, the desktop backend and the two test-only portal patches are excluded from the binary archive.

The Debian x86-64 build passed 36 Go tests including real GStreamer media, plus `go vet` and module verification. Both package builds matched byte for byte. The installer checks its manifest, refuses implicit replacement of a different executable and supports an explicit upgrade.

| Reconciliation | Decision |
| --- | --- |
| `9058bf5`, `8f5da24` | Retain the portal client, microphone and monitor discovery, restricted names, capability reporting, hardware preference, software fallback and separate recordings. Check resume identity or require explicit manual reselection if the portal cannot identify or restore the stream. |
| `615572f` | Retain the headless rig and bounded subprocesses. Wait for backend ownership on the private bus and force a private Pulse socket. Independently verify every closed segment digest. Keep the original lab results below. |
| `33111a7` | Retain deterministic stereo PCM placement, FLAC segments and a single AAC encode per track. Warn about near-silent joined audio. Retry a timed-out audio pass once from the source. |
| `0c731b4`, `c0ea498` | Preserve historical evidence, licence review and the existing test instructions as one Linux implementation. The secondary merge adds no separate runtime. |

### Recording integrity

- GStreamer 1.26.2 inserts `fragment-id` before the file location. The old parser missed the open and close notifications. The recorder now accepts both observed layouts and flushes and hashes each closed segment. Old version-1 journals remain readable.
- Recovery locks before reading, checks file names and links, preserves existing movies and unknown files, and reports absent or changed segments. It publishes the movie last. A skipped segment or a reduced verification pass keeps all surviving segments. SHA-256 detects accidental changes. It cannot authenticate a journal that an attacker can also edit.
- A stress case produced a 135-sample MP4 with only 134 frames decodable in both FFprobe and GStreamer. The recorder now uses the constant-rate frame clock in the video-only staging MP4, streams sample timing tables at part boundaries, and counts decoded video buffers separately before promotion. Originals are never rewritten.
- When a saved take ends immediately after a fragment boundary, its last few frames may share audio with the preceding fragment. The joiner allows a sealed final tail of up to one FLAC packet plus a frame only when earlier audio exists in the same part. It reports the gap and retains the originals.
- A loaded desktop monitor produced a timestamp 42,949,672.96 seconds ahead of its video. The recorder now asks the Pulse source to use the pipeline clock. For existing recordings, recovery recognises the 32-bit period wrap near the corresponding video timeline and changes only the staged copy. Other timing anomalies still require manual review.
- Raw queue limits are eight buffers or 128 MiB. The `cadence` event reports GStreamer rate conversion. Physical display updates, driver losses and unexpected source switching by a backend without stable identifiers still need a real-device oracle.

### Test scope

The [consolidated Linux test log](evidence/rc3/linux.txt) records 13 passing checks, one failure and two unavailable privileged disk scenarios. The installed package decoded 242 of 242 original frames and recovered 264 of 264 decodable frames after SIGKILL. A continuous flash and beep control passed with 42.0 ms spread. A four-part pause and resume take failed at 81.3 ms spread against the 50 ms capture criterion, with both extremes inside part two. The source FLAC timestamps jump by 48 ms in the same interval. Keep this gate open and preserve original fragments on internal tests.

A second quiet comparison alternated the installed recorder with an isolated sample-position build on the same playing fixture. Both continuous controls passed. The installed recorder passed two of three pause trials (38.0, 24.0 and 83.3 ms spread). The alternative passed one of three (68.0, 34.6 and 62.7 ms). The alternative removed the measured FLAC timing steps but did not reliably improve A/V alignment. The tested installer remains unchanged.

On a dedicated test host, rerun the same fixture with reference loopback audio and device timestamps. Exercise both an idle system and the expected concurrent workload. Require the existing continuous and pause thresholds, complete frame recovery and no unexplained gaps before marking Linux desktop capture supported. Also exercise the two disk-fill cases on a disposable private filesystem.

The Ubuntu results below precede consolidation. The original default for full decode and the original unrestricted reselection behaviour are superseded by the candidate. The Debian rig showed startup stalls and poor timing under heavy concurrent browser workloads. Do not infer a Linux support guarantee, the deterministic export synchronisation gate or physical-device compatibility from a headless capture.

## Historical Ubuntu baseline

## Evidence levels

| Level | Scope |
| --- | --- |
| Built | Go 1.24.7 with godbus/dbus v5.2.4, on Ubuntu 24.04.5 x86_64 with GStreamer 1.24.2. `go vet` passes, and `go test` passes its unit and media tests. |
| Ran on headless sway with xdg-desktop-portal-wlr | Every scenario in [`native/linux/test.sh`](../native/linux/test.sh). See the rig specification below. |
| Untested | GNOME (xdg-desktop-portal-gnome), KDE (xdg-desktop-portal-kde) and other backends. Real GPUs, VA-API hardware encoders (`vah264enc` and `vaapih264enc` were not available), window capture and the picker with a person choosing or cancelling. Also HiDPI, fractional scaling, multiple monitors, hotplug, resizing, suspend, Flatpak, power loss, and takes longer than 55 seconds. |

Rig specification:

- sway 1.9, headless with the pixman renderer, one 1280×720 output;
- PipeWire 1.0.5, WirePlumber 0.4.17 and pipewire-pulse;
- xdg-desktop-portal 1.18.4 with xdg-desktop-portal-wlr 0.7.1 and `chooser_type=none`;
- a private D-Bus session and `XDG_RUNTIME_DIR`;
- no GPU, in a 4-vCPU virtual machine.

Stock xdg-desktop-portal-wlr 0.7.1 refuses `Start` there, logging "unable to receive a valid format from wlr_screencopy". It requires a DMA-BUF screencopy format whenever the screencast version is 3 or later. [A one-line test patch](../native/linux/rig/xdpw-shm-only.patch) skips that requirement when no GBM device exists. Without the patch, `test.sh` checks that the recorder reports the refusal with exit code 2. The patch is a rig change only and is not shipped.

## Evidence

On the patched rig, `XDPW=… native/linux/test.sh` reported every scenario as PASS. ffprobe 6.1.1 checked the outputs independently.

| Scenario | Result |
| --- | --- |
| Capability check | `probe --source window` exits 2 with `AvailableSourceTypes: monitor`, before any session is created. |
| Basic, 8 s with microphone and desktop audio | `take.mp4`: H.264 1280×720, 8.033667 s; ffprobe reads 241 frames, matching the journal and the sum of the two segments. Two AAC tracks, 48 kHz stereo, 8.021333 s each. Separate `mic.m4a` and `desktop.m4a` both decode. Negotiated source caps were `BGRx 1280x720 framerate=0/1 max-framerate=0/1`, a variable rate, converted to constant 30 fps and reported as a `caps` event. |
| Audio content | The microphone (an 880 Hz rig tone) and desktop audio (a 440 Hz tone on the default sink) both measure −13.5 dB mean. |
| No silent downgrade | `--expect-size 1920x1080` exits 6: "source negotiated 1280x720 but 1920x1080 was requested". |
| SIGKILL, then `recover` | The journal was left in state `recording`, with 2 segments journaled closed and 3 on disk. ffmpeg could decode 264 frames from them. `recover` joined 264 frames from all 3 segments, including the unclosed one: video 8.801 s, AAC 8.789 s. |
| Backend loss | The xdg-desktop-portal-wlr process was killed after 6 s. pipewiresrc reported "stream error: target not found", and the recorder finalised by itself with 150 frames (5.000667 s). |
| Low disk at start | A 64 MiB tmpfs with `--min-free 100M` exits 3 before any portal request. |
| Disk filling during a take | The take stopped when free space fell below the reserve. The join refused to start for lack of space (exit 5) and kept both segments. After space was freed, `recover --reserve 4M` saved 180 frames. |
| Continuous A/V control, 14 s | Flash/beep offsets ranged from −11.3 to +23.7 ms across 13 pairs (spread 35.0 ms). |
| Pause and resume three times | 4 parts in 4 portal sessions, resumed with the restore token without a picker. Video 14.065333 s (422 frames), audio 14.058667 s. Flash/beep offsets were constant within each part and ranged from +15.7 to +64.0 ms across parts (spread 48.3 ms, limit 50 ms). |

The A/V measurement uses [rig/sync.py](../native/linux/rig/sync.py). It plays a generated movie on the output (a white flash with a 1 kHz beep once per second) and compares each flash onset in `take.mp4` with the beep onset in `desktop.m4a`. At 30 fps each flash onset is quantised to a 33 ms frame. The offsets include the rig player's own latency, so the absolute value is not the recorder's latency.

The pause result passed with little margin: 48.3 ms against a 50 ms limit. Ten earlier 30 fps pause runs started within 3 s of the rig gave spreads of 64 to 116 ms. One of them measured 144 ms before `sync.py` learned to ignore a flash already lit on the first frame, and 85 ms after. Most of that came from the rig, not from pausing:

- **Rig player startup.** For about 15 s after it starts, the rig's own media player has a picture/sound offset that ramps by 60–100 ms. A continuous 20 s recording started 3 s after the rig showed the same ramp (spread 66 ms) with no pause at all. A 55 s continuous recording ramped for about 12 s, then held between +2 and +37 ms, alternating by one frame. After a 20 s settle, a continuous 25 s recording held between +30.4 and +32.4 ms. `test.sh` now waits 20 s. Two settled pause runs gave spreads of 31 and 33 ms before the final run.
- **Old audio join.** Before the change described under [Defects found and fixed](#defects-found-and-fixed), one run gave 244 ms. A beep from before a pause overlapped the resumed part.
- **Higher frame rate.** Recording 60 fps media at `--fps 60` on an unsettled rig did not reduce the spread (68–92 ms).

## Behaviour on the rig worth knowing

- **Restore tokens.** xdg-desktop-portal-wlr 0.7.1 offers only monitor sources and portal version 5. It honours `persist_mode=1` and returns restore tokens, so the 4-part resume needed no picker.
- **The `Closed` signal.** xdg-desktop-portal-wlr 0.7.1 never emits the session `Closed` signal; no emission exists in its source. A killed backend or a removed node shows up as a PipeWire stream error, which the recorder treats as revocation. The `Closed` handler, including rejection of a forged signal from another sender, is tested only against a fake portal on a private `dbus-daemon`.
- **One consumer per session.** A second PipeWire consumer on the same xdg-desktop-portal-wlr session received no frames. Its log showed about 1.1 million "out of buffers" warnings. This is why pause ends the session and resume opens a new one.
- **Output removal.** In a manual run, `swaymsg output HEADLESS-1 disable` made the patched backend crash with a segmentation fault after it destroyed the stream. The recorder still finalised and saved 150 frames. Resize handling could not be tested because the backend was gone.

## Defects found and fixed

- **Audio join.** Joined audio used `audiomixer` with per-part offsets. On the rig it deadlocked once: the join timed out, exited 5 and kept the segments. In 25 repeated runs on identical segments, it also once wrote a smaller file: 264,942 bytes instead of 334,086. Audio is now placed sample by sample in Go and encoded once. Placement is deterministic, and audio from around a pause can no longer overlap the resumed part.
- **Mono output.** Joined AAC tracks were mono because `voaacenc` fixated the channel count, so stereo was silently downmixed. The channel count is now pinned, and verification fails unless every track is stereo and within 0.1 s of the video duration.

## Historical open defects and risks

| Severity | Issue |
| --- | --- |
| S2 | Untested on GNOME, KDE and real hardware. Portal behaviour there is unknown: picker, restore tokens, the `Closed` signal, cursor modes, DMA-BUF formats and frame pacing. |
| S2 | Without a restore token, resume shows the picker again. The person can then choose a different source of the same size, which the recorder accepts as the next part. A different size stops the take. |
| S3 | Only monitor capture was exercised. Window capture and source resizing are untested. The rig backend crashed on output removal, so hotplug is untested too. |
| S3 | Hardware encoders are untested. All rig takes used `openh264enc`, chosen because no VA-API encoder was present. |
| S3 | Long-run stability, CPU use, dropped frames and drift beyond 55 s are unmeasured. The two-hour release check in [platforms.md](platforms.md#common-evidence-required-for-release) has not been run. |
| S3 | The video join runs one `splitmuxsrc` per part into `concat`. A failure there is caught by the frame-count check and keeps the segments, but it was not stress-tested the way the audio join was. |
| S3 | Power loss is untested. Durability relies on fsync of each closed segment and of the atomic journal. |
| S4 | The AAC encoder delay is not compensated. The offsets on the rig include it. |
| S4 | Audio is always recorded as 48 kHz stereo. A mono microphone is duplicated to two channels; multichannel output is downmixed. |
| S4 | `--full-decode` is off by default, so a default stop only decodes the first frame of the joined video. |
| S4 | The gst-launch child gets `Pdeathsig`, which is tied to the starting OS thread rather than the process. |
| S4 | The recorder uses the portal's node id on the restricted PipeWire remote. It does not read a PipeWire stream serial. |

## Next validation steps

1. On GNOME and KDE on real hardware, run `probe`, then a basic take, pause and resume, a cancelled picker, `--cursor hidden`, window capture, monitor hotplug and a resized window. Record portal and backend versions with each result.
2. Exercise VA-API on Intel and AMD with `--encoder va` and `--encoder vaapi`. Compare CPU use and dropped frames against `openh264`.
3. Run the two-hour drift and dropped-frame protocol with the flash and beep media, and a real power-cut test on a disposable volume.
4. Decide on packaging (distribution package, Flatpak or AppImage) together with the LGPL and x264 policy in [references.md](references.md).
