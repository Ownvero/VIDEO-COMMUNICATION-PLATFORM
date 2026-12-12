# Ownvero 0.1.0 release report

**Evaluation only · 12 December 2026.** The browser capture, edit, export, publish and review flow is available for local evaluation. The full V1 release remains open. See the [feature register](../BUILD_STATUS.md) for the status of individual requirements and the [platform matrix](platforms.md) for target-specific evidence.

## Evidence

Tests ran on a Mac with an Apple M2, 8 GiB RAM, macOS 27.2.1 and Swift 6.2.3. The web build used Node 22.23.4 and npm 10.9.9. Chromium automation used generated inputs. No personal screen, microphone or camera was recorded. No messages were sent to integrations. Tests published only synthetic fixtures to isolated loopback instances.

| Verification | Observed result |
| --- | --- |
| Clean install and build | npm ci with lifecycle scripts disabled, TypeScript checks, production bundle and package generation succeeded. The npm audit reported zero known vulnerabilities for this lockfile at the time of the run. |
| Node test suite | 47 passed, zero skipped with TEST_GIF_BROWSER=1. Includes real browser decoding of GIF frames, timeline and draft logic, API controls, upload recovery, isolated storage, licence verification, offline integration drafts, SDK, CLI and scoped MCP. |
| Chromium journeys | Nine passed. Covered MV3 loading and synthetic capture, macOS fixture import, split/delete/undo/redo, captions, archive re-import, masked WebM, link password, playback, comments, transcript, revocation, pause/resume, WAV, library restoration, offline shell, refusal, interrupted tab, linked audio and camera, GIF, MP4, zoom, names of controls and low-storage handling. See [browser checks](../tests/e2e/studio.spec.mjs) and [extension check](../tests/e2e/extension.spec.mjs). |
| Render and privacy | Decoded sampled WebM frames retained the opaque black mask and visible source pixels. A separate preview check verified mask coordinates under 2× zoom. Muted linked audio produced zero-valued WAV samples. The restored project rendered the enabled channel. Check every intended output manually before distribution. |
| Native Mac | Generated H.264/AAC media, two-part recovery, playback, incorrect segment and low-space handling tested. Universal image mounted read-only, both architecture slices identified, plist and ad hoc signature checked. [Native test and packaging details](macos.md). |
| Publishing and backup | SQLite and a private PostgreSQL 18.7 installation exercised real API paths. Recovery after server termination at 8 MiB in a 16 MiB upload preserved the file hash. Stopped-database restore was exercised. A local authenticated S3-compatible service handled encrypted snapshot round trips. [Operations](operations.md) and [snapshot storage](object-storage.md). |
| Local speech | Real CPU inference with a separately built whisper.cpp CLI and verified tiny.en model generated timed text from synthetic speech. A separate minimal local converter exercised the compressed-audio path. No model or converter is shipped. [Speech instructions](transcription.md). |
| Package integrity | Both ZIPs extracted outside the source tree. Verified health, assets, optional driver import, CLI upload, exact downloaded bytes and revocation. The packaged Mac launcher started the web service with a minimal Finder-like PATH. All four HTTP asset digests matched the checksum manifest. |

## Performance

The final browser run took 552 ms from the start of the test through local navigation and import of the two-second native MP4. The synthetic camera dialog appeared in 351 ms. A one-second masked WebM took 1,143 ms including the download event. These measurements do not include a real human permission decision.

The two 15-second synthetic 720p30 trials stored 433 of 452 and 455 of 455 requested video frames. The respective preview drop rates were 12.42% and 3.08%. The interrupted recording recovered 14.149 seconds. Variability and test duration preclude a sustained frame-loss claim. Audio and video timestamp spans cannot establish perceptual sync. See [performance measurements and reproduction](performance.md) for CPU, memory, timestamps and test limitations.

## Open gates

- Real screen picker, mic, camera, system sound, long recordings and hardware interruption journeys. Run on each OS. Include calibrated 60-minute A/V drift, two-hour durability, actual disk exhaustion, frame loss and hardware fallback.
- Native Windows, Linux and mobile clients and installers. Intel execution. Store signing and Apple notarization. The evaluation DMG may be blocked by Gatekeeper.
- Docker Compose execution, public HTTPS, a live object store for media, enterprise identity, security review and operational scale. The default service is local and accessible to local clients. Do not expose it as a public server.
- Full editor, intelligence, integration and collaboration coverage, accessibility review and independent commercial and codec review. No compliance or competitive superiority claim is supported.

## Evaluation files

The [packaging guide](packaging.md) lists archive contents and commands. Identifiers below apply to this particular build. Rebuilding can change checksums, especially for the native disk image. They establish byte equality only.

| File | SHA-256 |
| --- | --- |
| Ownvero-Chromium.zip | `060af56036d02dd34818b9b3f92b413be64d9e49fc6e05e10909fc2a779de050` |
| Ownvero-macOS-universal.dmg | `a07de68702e13e763e1a86112433ada418ffb3681581367f0b2475676970eef8` |
| Ownvero-runtime.cdx.json | `ec06c53296bb7f66bf8916374359fa59d7a2fe1285a51fe4a95726ddae801297` |
| Ownvero-self-hosted.zip | `df67ee5248773465ce68fd8eeba7a74857e15fc87fd2fab90ed82c3aa5f2198e` |

## Visual checks

The [library](images/library.png) and [Studio](images/studio.png) screenshots show the actual empty collection and generated movie. The red frame is intentional. The test uses known pixel colours to check masks. The browser test folder also captures the permission settings, recording dialog, library after import, share controls and mobile views. The Mac visual runner produces light and dark views using isolated data.

<img src="images/mac.png" width="340" alt="Native macOS recorder with display selection and both audio switches off">
<img src="images/viewer.png" width="260" alt="Mobile review with a masked frame, captions and transcript">
