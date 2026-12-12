# Ownvero 0.2.0 release report

**Evaluation only · 12 December 2026.** The browser capture, edit, export, publish and review flow is available for local evaluation. The full V1 release remains open. See the [feature register](../BUILD_STATUS.md) for the status of individual requirements and the [platform matrix](platforms.md) for target-specific evidence.

## What changed

- [Record](recording.md) with a fixed crop and privacy masks, then draw, spotlight a detail or reposition the camera while presenting.
- [Edit](studio.md) with decoded thumbnails, waveforms, snapping, trim handles, clip replacement, saved designs, click-to-zoom and selectable history. Three offline projects let you try the editor without opening a device.
- Open the editor from the [Mac library](macos.md). The native build can save an unchanged MP4 or an editable project. Render edits in Chrome or Edge by importing the private project there. In native WebKit a two-second split timeline produced 2.92–3.07 seconds of media with incorrect early frames. That encoding path is disabled.
- Organize projects into folders and move or archive a selection. Add chapters and a description to an existing publication. Reviewers can navigate the transcript, reply to a timestamp and leave a reaction.

## Evidence

Tests ran on a Mac with an Apple M2, 8 GiB RAM, macOS 27.2.1 and Swift 6.2.3. The web build used Node 22.23.4 and npm 10.9.9. Chromium automation used generated inputs. No personal screen, microphone or camera was recorded. No messages were sent to integrations. Tests published only synthetic fixtures to isolated loopback instances.

| Verification | Observed result |
| --- | --- |
| Clean install and build | npm ci with lifecycle scripts disabled, TypeScript checks, production bundle and package generation succeeded. The clean build produced identical browser JS and CSS. The npm production dependency audit reported zero known vulnerabilities at the time of the run. |
| Node test suite | 55 passed, zero skipped with TEST_GIF_BROWSER=1. Includes real browser decoding of GIF frames, timeline and draft logic, API controls, upload recovery, isolated storage, licence verification, offline integration drafts, SDK, CLI and scoped MCP. |
| Chromium journeys | Sixteen passed. Covered MV3 loading and synthetic capture, macOS fixture import, split/delete/undo/redo, captions, archive re-import, masked WebM, link password, playback, comments, transcript, revocation, pause/resume, WAV, library restoration, offline shell, refusal, interrupted tab, linked audio and camera, GIF, MP4, zoom, names of controls and low-storage handling. See [browser checks](../tests/e2e/studio.spec.mjs), [extension check](../tests/e2e/extension.spec.mjs), [live tools](../tests/e2e/recorder.spec.mjs), [workspace](../tests/e2e/workspace.spec.mjs) and [review](../tests/e2e/review.spec.mjs). |
| Render and privacy | The framed four-track take was decoded at 0, 60, 400 and 1,000 ms. The opaque region was present before editing. Separate camera and audio inputs are outside this mask. Sampled rendered WebM frames retained the opaque black mask and visible source pixels. A separate preview check verified mask coordinates under 2× zoom. Muted linked audio produced zero-valued WAV samples. The restored project rendered the enabled channel. Check every intended output manually before distribution. |
| Native Mac | Generated H.264/AAC media, two-part recovery, playback, incorrect segment and low-space handling tested. Embedded Studio passed preview colour checks, split, autosave, reload, byte-identical unedited MP4 and editable project export. Universal image mounted read-only, both architecture slices identified, plist and ad hoc signature checked. [Native test and packaging details](macos.md). |
| Upgrade | An isolated 0.1.0 service and Chromium profile created a split project and published a generated clip. After restarting 0.2.0 at the same origin and activating its worker, the saved title, split, undo history, link and comment persisted. Chapter updates and revocation succeeded. |
| Publishing and backup | SQLite and a private PostgreSQL 18.7 installation exercised real review API paths. In the 0.1.0 backup and recovery checks, recovery after server termination at 8 MiB in a 16 MiB upload preserved the file hash. Stopped-database restore was exercised. A local authenticated S3-compatible service handled encrypted snapshot round trips. [Operations](operations.md) and [snapshot storage](object-storage.md). |
| Local speech | The 0.1.0 baseline used real CPU inference with a separately built whisper.cpp CLI and verified tiny.en model to generate timed text from synthetic speech. A separate minimal local converter exercised the compressed-audio path. No model or converter is shipped. [Speech instructions](transcription.md). |
| Package integrity | Both ZIPs extracted outside the source tree. Verified health, assets, optional driver import, CLI upload, exact downloaded bytes and revocation. The packaged Mac launcher started the web service with a minimal Finder-like PATH. All four HTTP asset digests matched the checksum manifest. |

## Performance

The final browser run took 227 ms from the start of the test through local navigation and import of the two-second native MP4. The synthetic camera dialog appeared in 180 ms. A one-second masked WebM took 1,166 ms including the download event. These measurements do not include a real human permission decision.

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
| Ownvero-Chromium.zip | `8634e14266f14e48e36a4c38f4c41f12ff47657dc2071785f59e45c117bcf299` |
| Ownvero-macOS-universal.dmg | `b5fecc8b22f56631ae8891c8aee79802930feece34b2b0e49095cdad285ee168` |
| Ownvero-runtime.cdx.json | `8cbcedc52dfa4baf7d91b107170e72756e376e3bffa33a82d4c66c21cb9a5901` |
| Ownvero-self-hosted.zip | `ef904308744da3d28d7c3581357342ccb56cd4fc2c8e1dcb3a42d84080ce51d7` |

## Visual checks

[Library](images/library.png) and [Studio](images/studio.png) show the bundled practice projects in the running application. [Recording](images/recording.png) shows the generated test pattern, mask and live tools. [Desktop review](images/review.png) and [mobile review](images/viewer.png) use an upgraded local link. Mac captures use an isolated catalogue with generated media.

<img src="images/mac.png" width="320" alt="Native macOS recorder">
<img src="images/mac-library.png" width="320" alt="Mac library with local Studio action">
