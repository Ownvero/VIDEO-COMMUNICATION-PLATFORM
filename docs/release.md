# Ownvero 0.3.0 release report

**Evaluation only · 12 December 2026.** The browser capture, edit, export, publish and review flow is available for local evaluation. The full V1 release remains open. See the [feature register](../BUILD_STATUS.md) for the status of individual requirements and the [platform matrix](platforms.md) for target-specific evidence.

## V1 functional candidate · 14 December 2026

**Development branch `claude/festive-cori-fqhjz4` only. Not a release.** The version stays 0.3.0 and nothing has been published, signed or tagged as stable. The sections after this one are the 0.3.0 report from a Mac and describe that build. Where they conflict with this section, this section describes the candidate.

Changes since 0.3.0, with the full list in [BUILD_PROGRESS.md](../BUILD_PROGRESS.md):

- Frame-accurate MP4 and WebM have no length limit. They render in the background to disk-backed browser storage, survive a reload as a recoverable job, and are decoded again before saving. The 60-second browser limit is gone. The Mac's five-minute native export limit is unchanged.
- The Sound choice applies loudness normalisation, a compressor and voice noise reduction to precise movies and WAV.
- Named versions, media relinking and per-track timing offsets in Studio, carried through editable archives.
- whisper.cpp model management with verified downloads, per-cue confidence and language choice.
- Resumable uploads during recording, optional S3-compatible live media and a Docker Compose deployment.
- Still-image sequences (PNG or JPEG) and a ZIP bundle of a finished movie with its SRT, VTT and chapter list.
- A command-line Linux recorder, tested on a headless rig only.

| Verification on a Linux x86_64 container (4 vCPU, 15 GiB, no GPU, Chrome for Testing 158, FFmpeg 6.1.1, Go 1.24.7) | Observed result |
| --- | --- |
| Node suite (`TEST_GIF_BROWSER=1 npm test`) | 108 passed, 0 failed, 0 skipped. |
| Chromium journeys (`npx playwright test`) | 33 passed. The real-speech journey is only defined when a whisper.cpp CLI, model and speech file are configured. Run separately with whisper.cpp c331e9ca and `ggml-base.en.bin` on a generated English clip, it passed with the rest of the speech file (6 of 6). It recognised “Welcome to the project. Today we will record a short walk through of the zoo.” |
| Export benchmark | 20 s to 60 min exports and a 4.5 GB MP4. Sound within ±5 ms of the source, pictures on the presented frame. The quick tier, 4 GiB and 10-minute cases were repeated after the picture path was shared with still images. [Report](benchmark.md). |
| Linux recorder | `go vet` and `go test` pass. `native/linux/test.sh` scenarios pass on the headless rig described in [Linux capture](linux.md). |
| Native Mac | Not run. This host has no macOS or Swift. The ten editor checks above are from 0.3.0. |

Open before any release: everything under [Open gates](#open-gates). Also open are [D-021](../DEFECT_REGISTER.md) (browser memory grows during long exports) and [D-023](../DEFECT_REGISTER.md) (Linux rig only). MP3 and animated WebP or APNG exports are not implemented. A stable commercial release needs the owner's approval.

<img src="images/export-sound.png" width="320" alt="Export dialog with the Sound choice set to clear voice with less noise">
<img src="images/versions.png" width="320" alt="Versions tab with two saved versions">
<img src="images/track-timing.png" width="320" alt="Linked tracks panel with shared audio delayed by 250 ms">

Images come from `node scripts/screens.mjs` with a generated test pattern and tone.

## What changed

Choose **Try Smart edit** in the browser library. Compare an original walkthrough to a proposed cut. Keep any combination of zooms, shorter pauses, framing and chapter suggestions. Apply once and undo once. The analysis works offline and collects no click history.

- [Record](recording.md) with chapter marks and restart from a chosen point without throwing away the earlier take.
- [Edit](studio.md) the video and an illustrated guide together. Pick a still independently of each chapter start, point out a detail and review the pictures before saving an offline HTML checklist or text-only Markdown.
- [Generate captions](transcription.md) from edited audio through a separately configured local Whisper engine. Correct the draft before applying or exporting it.
- Save with [Precise MP4](studio.md#choose-an-export) in a compatible browser for edits up to 60 seconds and 1080p30. The [Mac app](macos.md) also imports MP4s and can now render edits offline with AVFoundation for timelines up to five minutes and 1080p24.
- Ask for a decision on a [review link](api.md#review-rounds). Viewers can pin frame comments, approve or ask for changes. The first accepted response closes that round. Names are self-reported. Only chapter titles and times are copied from a guide, and only if selected. Guide instructions and guide pins stay private.

## Evidence

Tests ran on a Mac with an Apple M2, 8 GiB RAM, macOS 27.2.1 and Swift 6.2.3. The web build used Node 22.23.4 and npm 10.9.9. Chromium automation used generated inputs. No personal screen, microphone or camera was recorded. No messages were sent to integrations. Tests published only synthetic fixtures to isolated loopback instances.

| Verification | Observed result |
| --- | --- |
| Clean install and build | npm ci with lifecycle scripts disabled, TypeScript checks, production bundle and package generation succeeded. The clean build produced identical browser JS and CSS. The npm production dependency audit reported zero known vulnerabilities at the time of the run. |
| Node test suite | 67 passed, zero skipped with TEST_GIF_BROWSER=1. Includes real browser decoding of GIF frames, timeline and draft logic, API controls, upload recovery, isolated storage, licence verification, offline integration drafts, SDK, CLI and scoped MCP. |
| Chromium journeys | 26 passed including real local CPU transcription, the extracted MV3 recorder, synthetic capture, permission refusal and release, low storage, offline restart, fragment recovery and edited four-track exports. [Smart edit](../tests/e2e/smart.spec.mjs), [MP4](../tests/e2e/precise.spec.mjs), [speech](../tests/e2e/transcription.spec.mjs), [review](../tests/e2e/review.spec.mjs), [Studio](../tests/e2e/studio.spec.mjs), [recording](../tests/e2e/recorder.spec.mjs), [extension](../tests/e2e/extension.spec.mjs) and [workspace](../tests/e2e/workspace.spec.mjs). |
| Walkthrough | 48 local frame samples, three proposed zooms, two shorter pauses and four draft chapters. Edited duration fell from 15.9564 s to 12.1164 s. Deselection, audition, comparison, applying and undo were exercised offline. After fixing the recording duration used to inspect a streaming WebM, five consecutive retake runs retained the marker near the end. |
| Guide privacy | A downloaded HTML guide contained one selected masked picture with a pin. The excluded image and a private test note were absent. No network requests on open. Restored a four-step editable archive with all four picture positions and pins. |
| Precise MP4 | Reordered a trimmed two-colour fixture and re-opened the 1.88 s file after cancellation and retry. Pixel samples and 440 Hz then 220 Hz tones confirmed the cut and masks. Explicit silent export produced video without an audio track. The 1360 × 820 walkthrough decoded in Chromium and AVFoundation. The latter read 364 frames and 534,333 audio samples at 44.1 kHz. Both tracks measured 12.116395 s. |
| Render and privacy | The framed four-track take was decoded at 0, 60, 400 and 1,000 ms. The opaque region was present before editing. Separate camera and audio inputs are outside this mask. Sampled rendered WebM frames retained the opaque black mask and visible source pixels. A separate preview check verified mask coordinates under 2× zoom. Muted linked audio produced zero-valued WAV samples. The restored project rendered the enabled channel. Check every intended output manually before distribution. |
| Native Mac | Generated media, two-part recovery, playback, incorrect segment and low-space handling tested. Ten editor checks passed serially including reordered H.264/AAC, fractional trimming, masks, gain, fades, 1080p silent video and cancellation. An early run tried to read a 1080p download before completion. The harness now waits for WebKit’s download callback and passed all ten checks again. Mounted read-only, verified both architecture slices and strict ad hoc signature, compared editor bytes with tested assets. [Details](macos.md). |
| Upgrade | An isolated 0.2.0 service and Chromium profile created a split project and published a generated clip. After restarting 0.3.0 at the same origin and activating its worker, the saved title, split, undo history, link and comment persisted. Chapter updates and revocation succeeded. |
| Publishing and backup | SQLite and a private PostgreSQL 18.7 installation exercised real review API paths. In the 0.1.0 backup and recovery checks, recovery after server termination at 8 MiB in a 16 MiB upload preserved the file hash. Stopped-database restore was exercised. A local authenticated S3-compatible service handled encrypted snapshot round trips. [Operations](operations.md) and [snapshot storage](object-storage.md). |
| Local speech | With a separately installed whisper.cpp CLI and tiny.en model, one local request contained 4.5 seconds of the edited synthetic speech mix. The corrected words reached the downloaded SRT. Muted audio, cancellation, replacement, discard and undo were exercised. No model, CLI or converter is shipped. [Setup](transcription.md). |
| Package integrity | Both ZIPs extracted outside the source tree. Verified health, assets, optional driver import, CLI upload, exact downloaded bytes and revocation. The packaged Mac launcher started the web service with a minimal Finder-like PATH. All four HTTP asset digests matched the checksum manifest. |

## Performance

In the last Chromium run, navigation through import of the native MP4 fixture took 213 ms. The synthetic camera start took 167 ms. A one-second masked WebM took 1,414 ms including download. Creating the bundled practice project and preparing the first Smart edit comparison offline took 2,937 ms. These figures exclude real human permission decisions and are single observations on this Mac.

The same walkthrough rendered in 17.7 seconds on the first precise export trial and 25.9 seconds with additional concurrent build and test work during the final trial. Standard real-time browser MP4 produced a 12.3767 s file in one run, about 260 ms longer than the timeline. The precise writer schedules every image and the audio mix explicitly. It also signals AAC decoder recovery for consistent sample counts in AVFoundation. Prefer the precise option when timing matters. These measurements do not establish long-session A/V sync.

In the 0.1.0 baseline the two 15-second synthetic 720p30 trials stored 433 of 452 and 455 of 455 requested video frames. The respective preview drop rates were 12.42% and 3.08%. The interrupted recording recovered 14.149 seconds. Variability and test duration preclude a sustained frame-loss claim. Audio and video timestamp spans cannot establish perceptual sync. See [performance measurements and reproduction](performance.md) for CPU, memory, timestamps and test limitations.

## Open gates

- Real screen picker, mic, camera, system sound, long recordings and hardware interruption journeys. Run on each OS. Include calibrated 60-minute A/V drift, two-hour durability, actual disk exhaustion, frame loss and hardware fallback.
- Native Windows, Linux and mobile clients and installers. Intel execution. Store signing and Apple notarization. The evaluation DMG may be blocked by Gatekeeper.
- Docker Compose execution, public HTTPS, a live object store for media, enterprise identity, security review and operational scale. The default service is local and accessible to local clients. Do not expose it as a public server.
- Full editor, intelligence, integration and collaboration coverage, accessibility review and independent commercial and codec review. No compliance or competitive superiority claim is supported.

## Evaluation files

The [packaging guide](packaging.md) lists archive contents and commands. Identifiers below apply to this particular build. Rebuilding can change checksums, especially for the native disk image. They establish byte equality only.

| File | SHA-256 |
| --- | --- |
| Ownvero-Chromium.zip | `9af49f9e10bdf5ddaab354ec06c52ecf58f65a25e7f8d773eec1d8a6c1bead8e` |
| Ownvero-macOS-universal.dmg | `10755fb510618067532958272331c55cafbbe6851ed92b8e7b6ca3f203c91065` |
| Ownvero-runtime.cdx.json | `c77af14b7348020ac27e41f829f3de161ff561b2641d79876c28aecf5f020320` |
| Ownvero-self-hosted.zip | `d425872e0163044da7eb28187797b54e9378f06cf4eb556bf5150d8e42b4bcfe` |

## Visual checks

[Library](images/library.png), [Smart edit](images/smart.png), [Studio](images/studio.png) and [Guide](images/guide.png) show the same workflow in the running application. [Recording](images/recording.png) shows the generated test pattern, mask and live tools. [Desktop review](images/review.png) and [mobile review](images/viewer.png) show a generated local link with a review decision. Mac captures use an isolated catalogue with generated media.

<img src="images/mac.png" width="320" alt="Native macOS recorder">
<img src="images/mac-library.png" width="320" alt="Mac library with local Studio action">
