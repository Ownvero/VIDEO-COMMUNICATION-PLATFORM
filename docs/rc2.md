# Ownvero 0.4.0-rc.2

Historical RC2 report. Use the [consolidated RC3 instructions](rc3.md) for current installations.

**14 December 2026 · Internal evaluation only. Production release is blocked.** D-018 remains open. Under concurrent load the recorder can save a playable file with missing motion and sound. Native platforms, hardware acceleration, independent security review and deployment qualification also remain open.

[Remaining actions and owners](remaining-actions.md) · [Feature register](../BUILD_STATUS.md) · [Defect register](../DEFECT_REGISTER.md) · [Resume development](../RESUME.md) · [All evidence](evidence/rc2/)

## Start an evaluation

Use a private machine with Node 22.22 or later and a current desktop Chromium browser. Keep sensitive or irreplaceable material out of this pilot. Verify the [package checksums](evidence/rc2/SHA256SUMS) against a trusted repository revision before extracting. None of the packages has a production publisher signature.

| File | Intended use |
| --- | --- |
| `Ownvero-self-hosted.zip` | [Offline Studio installation](install.md) with Linux, macOS and Windows launchers, or run `node server/index.mjs` in a fresh extracted folder. Open the library on loopback. Anyone able to access that loopback service can act as its owner. Use the [operator guide](operations.md) for team access. |
| `Ownvero-Chromium.zip` | Extract, then load the directory as an unpacked MV3 extension in a disposable Chrome profile. The library belongs to that extension origin. Export private project backups before removing it. |
| `Ownvero-0.4.0-rc.2-windows-x64-setup.exe` | [Unsigned Windows recorder](windows.md) for controlled qualification. The x64 executable was built on Linux. It has never been run on Windows in this evaluation. |
| `Ownvero-runtime.cdx.json` | CycloneDX inventory of runtime npm dependencies. See [packaging](packaging.md) for the exclusions. The Mac build requires the Apple SDK and ships separately after qualification. |

Choose **Try Smart edit** to evaluate cuts, zoom suggestions and an illustrated guide without device permissions. For your own recording, test the requested quality first. Play back the beginning, middle and end before distributing anything. A private editable archive can contain every original frame, including material hidden in the exported movie. Share only a reviewed render. Studio keeps projects in browser storage. Make an independent backup even if server snapshots are enabled.

## What changed

- **Recording.** Local encoder calibration, hardware capability hints, rate reduction under measured pressure, floating controls, extension status and a return path to the active tab. New WebM diagnostics count complete saved packets. Opus sample time is checked against packet timestamps and slow captures prompt review. A supported interrupted stream can yield a playable prefix while retaining the raw fragments. Recovery depends on bytes reaching storage.
- **Studio and local intelligence.** Indexed preview for the joined Mac movie and the VP8 fixture, bounded audio buffering, export fallback, local long-timeline speech processing, transcript search, improved pause suggestions and review of guide pictures. Summary and action drafts use deterministic text rules. Whisper is optional. No mandatory hosted AI service or subscription was added.
- **Library and review.** Search can reopen a caption or guide step at its timestamp. Concurrent folder conflicts are detected. Storage and backup controls are accessible from the library. Mobile review includes keyboard and touch controls. Link management separates the private edit from the published copy.
- **Service.** Part integrity checks at upload and finalization, an authorized durable publication queue, optional authenticated encryption for live S3 media, large-file reads, single-writer protection and verified upgrade and restore paths. Background finalization begins only after the upload. Local video rendering and unsent data still require the browser.

## Verified scope

The starting branch and remote recovery tag both resolve to `e660df4fb74ba6c4cc3101d2984a171da86553be`. A separate clone from the recovery bundle passed `git fsck --full`. GitHub refused the tag protection ruleset with HTTP 403. The tag remains administratively mutable. See [F1](remaining-actions.md#founder-access-and-independent-checks).

The [candidate runtime](https://github.com/kierantrestain/VIDEO-COMMUNICATION-PLATFORM/commit/97a66f9d9879861a04bec3b9760f72c02c9ce3e0) was built from a clean archive. Later commits retain the distribution inputs and add evidence, documentation and tools. Tests used Linux x86_64, a shared four-CPU quota, Node 24.22.3, npm 11.19.1, FFmpeg 7.1.5 and Playwright 1.66.0. Each result covers its named configurations. Overlapping suites are listed separately.

| Area | Result and limits |
| --- | --- |
| Baseline | [Original checkpoint](evidence/rc2/baseline.txt) reproduced 103 Node tests and 49 Chromium journeys. Original release evidence remains in [RC1](release-candidate.md). |
| Candidate suites | [150/150 Node](evidence/rc2/node.txt) with zero skips and [75/75 Chromium journeys](evidence/rc2/playwright.txt) on Chrome for Testing 160.0.8195.19. Real local Whisper and S3-compatible tests were enabled. Device inputs in these journeys are generated. Document Picture-in-Picture and the popup fallback both operated an active take. |
| Other browsers | [Firefox 162](evidence/rc2/firefox.txt) and [Linux WebKit 27.2](evidence/rc2/webkit.txt) each passed the selected 20 journeys. All three engines passed the [common editing path](evidence/rc2/browsers.txt). WebKit lacked MediaRecorder and the fullscreen API on this host. Firefox and Chromium used Opus for MP4 because AAC encoding was unavailable. See [preview findings and prior failures](evidence/preview-rc2.txt). |
| Accessibility | [14 Chromium views](evidence/rc2/accessibility.txt) produced zero automated axe violations or horizontal overflow. [Mobile checks](evidence/rc2/mobile-and-library.txt) include four automated Chromium scans. Video captions, contrast, assistive technology and real devices need human review. |
| Timing | [20/20 exports](evidence/rc2/sync.txt) within 2.5 ms. Maximum absolute error was 1.1042 ms. The original sixteen checks remain, plus MP4 and WebM output at 24 and 60 fps. This measures deterministic export against known inputs. |
| Capture | [Concurrent matrix and ten-minute report](performance.md#rc2-sustained-capture-gate) and [video-only Firefox fix](evidence/rc2/recorder.txt). Playable archives, retained originals and recovery of tested fragments do not establish sustained frame rate. [Measurement tool checks](evidence/rc2/target-instrument.json) cover generated targets only. |
| Local intelligence | [CLI and model checks](evidence/rc2/node.txt) and [browser inference](evidence/rc2/playwright.txt) include speech after ten minutes of silence, SRT, manual correction, undo and guide review. [Model configuration](transcription.md) and [upstream register](references.md). Accuracy over continuous long speech or diverse languages was not measured. |
| Server | [Service results](evidence/rc2/service.txt) include six publishers across two workspaces, verified TLS, large-file backup and rollback, expiry, access scope and recovery after a killed process. [Registry audit](evidence/rc2/audit.json) reported zero known vulnerabilities for 60 dependencies at check time. Independent review remains open. |
| Recovery | [Docker Compose](evidence/rc2/compose.txt) and [three-container restore](evidence/rc2/stack.txt) ran against the candidate. PostgreSQL 17.12 used TLS 1.3. A cold restore into a new database, staging volume and encrypted rclone S3-compatible bucket recovered the original 1,074 bytes and completed a queued 49,025-byte team publication. Guest access was denied and repeat completion retained the token. Same host and keys. No public deployment. |
| Distribution | [Matching builds, 101 staged files, 59 offline links and HTTP downloads](evidence/rc2/package.txt). [Installed Linux smoke](evidence/rc2/installed.txt) stopped the service and disabled browser networking. Smart edit shortened 15.9564 s to 12.1164 s. FFmpeg decoded all 364 exported pictures. The cut and undo history survived browser and service restart. |
| Native | [Portable recovery and installer checks](evidence/rc2/native.txt) cover Linux Swift tests and x64 cross-build, extraction and a second Windows build. Truncated 120-frame fMP4 fixtures yielded 90 decodable frames with and without audio. No Apple SDK build, Windows execution, real device or signed installer verification. |
| Comparison | Reviewed [first-party workflows](competition.md) for Loom, Screen Studio, Tella, Descript, Guidde and OBS plus [pinned public implementations and licences](references.md). No signed-in comparative testing or performance ranking. |

## Capture and export benchmarks

**The final [600-second run at 720p30](evidence/rc2/repeat/720p30-600s.json) failed the [quality gate](evidence/rc2/repeat/long-check.jsonl).** The candidate stored 579 chunks and 48,009,425 bytes. FFmpeg decoded all 16,967 VP9 pictures and 9,439 Opus packets. Studio reopened 599.98 s. The last video timestamp was 599.955 s. The source missed 1,034 deadlines and the encoder saved one fewer frame than the 16,968 requests. Average rate was **28.28 fps**, with **560/599** pulse pairs, **190.98 ms** peak absolute offset and **44.5 ms** change between the first and last paired pulses. The app warned of a possible sound gap during recording and at completion.

The run started under concurrent test and export load with a lighter final interval. The Web Audio generator advanced 566.448 s over 600.061 s of wall time. Source starvation contributes to the result. This is a failure of the overall recording path in this environment. It cannot determine the individual contributions of the source, scheduler and encoder or establish a physical device limit.

The [initial live tab test](evidence/rc2/tab-first.json) used Chromium’s real `getDisplayMedia` path with a uniquely titled, generated motion-and-audio tab in a separate sandboxed browser. The API reported a 1280×720 browser surface at 30 fps with one shared audio track. Nine of ten pulses paired with a 101.6 ms peak offset. This exercise used automatic selection of the generated tab. Physical devices and the interactive OS picker were outside the test.

On the [instrumented repeat](evidence/rc2/tab-capture.json), Studio reopened the take and the exported original matched the SHA-256 of all ten persisted fragments. FFmpeg decoded 296 VP9 and 164 Opus packets. Nine of nine pulses paired. The 10.222 s file averaged **28.96 fps** with a **79.54 ms** peak offset, **38.94 ms** drift and a **330 ms** discrepancy between packet span and audio duration. The [live recorder](evidence/rc2/screenshots/tab-capture.png) and [saved-take prompt](evidence/rc2/screenshots/tab-capture-warning.png) exposed the problem. The [muted control](evidence/rc2/tab-muted.json) had 163 Opus packets and no detected tones. Both [regular](evidence/rc2/tab-capture.log) and [muted](evidence/rc2/tab-muted.log) tests exited 2 for quality. Repeat on Linux with a private PulseAudio null sink at 48 kHz, two channels, using `PULSE_SINK=ownvero node scripts/verify-tab-capture.mjs` and again with `--muted`.

### Short isolated capture trials

On the same candidate and Linux host, the six profiles ran sequentially after the concurrent suites stopped. Automatic selected VP9. The generated source used Chromium 160.0.8195.19. [Integrity and cadence exit codes](evidence/rc2/repeat/serial/status.txt) and [individual failures](evidence/rc2/repeat/serial/checks.jsonl) distinguish successful decoding from the motion and pulse checks. Two short trials met all screening criteria. Neither qualifies sustained capture. This is a single run per profile on a shared virtual host with no assigned capture hardware.

| Requested | Saved fps | Source deadlines missed | Requested frames absent | Paired pulses | Peak offset | 15 s check |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| [720p30](evidence/rc2/repeat/serial/720p30.json) | 29.05 | 16 | 0.00% | 14/14 | 40.02 ms | Fail |
| [720p60](evidence/rc2/repeat/serial/720p60.json) | 59.45 | 9 | 0.11% | 14/14 | 46.52 ms | Pass |
| [1080p30](evidence/rc2/repeat/serial/1080p30.json) | 30.00 | 2 | 0.00% | 14/14 | 45.52 ms | Pass |
| [1080p60](evidence/rc2/repeat/serial/1080p60.json) | 54.13 | 90 | 0.00% | 14/14 | 42.02 ms | Fail |
| [2160p30](evidence/rc2/repeat/serial/2160p30.json) | 24.18 | 88 | 0.54% | 14/15 | 61.48 ms | Fail |
| [2160p60](evidence/rc2/repeat/serial/2160p60.json) | 35.26 | 155 | 29.50% | 13/14 | 61.48 ms | Fail |

Repeat each row with `node scripts/soak.mjs --seconds 15 --height 720 --fps 30 --probe > trial.json`, substituting the requested height and rate. Run `node scripts/check-capture.mjs trial.json` after the capture process finishes. The gate uses the longer of requested and measured durations for nominal coverage. The failure pattern varied with contention. Different browser versions and durations make direct comparisons to earlier short trials approximate.

### Export measurements

[Export measurements and source revisions](evidence/rc2/export.json) include software and browser-selected codecs. The short runs used `97a66f9`, the three extended runs used `e5e2e07`, and the large-file check used `170a548`. The extended run preceded the last recorder diagnostics change. The large-file writer and demuxer were unchanged between those builds. The extended fixtures use simple generated imagery and three flash-and-tone comparisons per output. Throughput varies with concurrent work and source complexity.

| Input and MP4 output | Frames | Export time | Peak sampled process RSS | Largest sampled absolute offset |
| --- | ---: | ---: | ---: | ---: |
| 10 s 1080p30 | 300 | 3.21 s | 1,639 MiB | 0 ms |
| 10 s 2160p30 | 300 | 13.40 s | 1,735 MiB | 0 ms |
| 10 min 720p30 | 18,000 | 98.76 s | 1,529 MiB | 0.042 ms |
| 30 min 360p24 | 43,200 | 126.02 s | 1,792 MiB | 0.021 ms |
| 60 min 360p24 | 86,400 | 248.89 s | 1,635 MiB | 0.021 ms |

The 4,534,378,557-byte MP4 used padded real keyframes to cross the 32-bit boundary. The application read the last keyframe at byte 4,517,584,546 and FFmpeg decoded four sampled positions. The [export harness](../scripts/bench-export.mjs) also exercised WebM, WAV, motion, multiple tracks, gaps, silent output, cancellation, quota failure, abandoned-job cleanup and recovery of the original edit snapshot. An environment restart interrupted an earlier batch. Only completed case results are included.

## Screenshots

[Recording settings](evidence/rc2/screenshots/settings.png) · [Encoder check](evidence/rc2/capture/quality-test.png) · [Storage](evidence/rc2/screenshots/storage.png) · [Library search](evidence/rc2/screenshots/search.png) · [Studio](evidence/rc2/screenshots/studio-dark.png) · [Smart edit](evidence/rc2/screenshots/smart-edit.png) · [Guide](evidence/rc2/screenshots/guide.png) · [Export](evidence/rc2/screenshots/export-dark.png) · [Mobile review](evidence/rc2/screenshots/chromium-mobile-chapters.png) · [Fullscreen](evidence/rc2/screenshots/chromium-mobile-fullscreen.png)

## Repeat the checks

Use the [source handover](../RESUME.md). Keep this checkout separate from a portable ZIP installation. Install FFmpeg and FFprobe, Chromium, Firefox and WebKit with their OS dependencies. On headless Linux supply a working audio sink and GStreamer codecs. For the full counts prepare the [two verified Whisper models, CLI and test WAV](transcription.md#linux-recovery-check-14-december-2026), a trusted rclone binary on PATH and a dedicated clean Chrome for Testing profile. The opt-in commands below require those prerequisites.

```sh
npm ci --ignore-scripts
npx playwright install chromium firefox webkit
npm run package
node scripts/verify-package.mjs
node scripts/verify-installed.mjs
previous="$(mktemp -d)"
git archive e660df4fb74ba6c4cc3101d2984a171da86553be | tar -xC "$previous"
(cd "$previous" && npm ci --ignore-scripts && npm run build)
export OWNVERO_CHROMIUM="$(node --input-type=module -e 'import {chromium} from "@playwright/test"; console.log(chromium.executablePath())')"
export TEST_RCLONE="$(command -v rclone)"
export TEST_UPGRADE_FROM="$previous" TEST_GIF_BROWSER=1 TEST_DOCUMENT_PIP=1
npm test
npm run test:e2e
npm run verify:sync
npm run verify:browsers
for browser in firefox webkit; do
  OWNVERO_BROWSER="$browser" npx playwright test tests/e2e/{audience,audio-processing,playback,library-concurrency,library-search,library-storage,mobile-review,workspace}.spec.mjs
done
axe_dir="$(mktemp -d)"
npm install --prefix "$axe_dir" --ignore-scripts axe-core@4.14.1
OWNVERO_AXE="$axe_dir/node_modules/axe-core/axe.min.js" node scripts/verify-accessibility.mjs
```

Run the large suites separately with sufficient temporary storage. Use Bash for brace expansion. Stop unrelated workloads for controlled performance measurements and record workload details when testing contention.

```sh
node scripts/bench-export.mjs
TEST_LARGE_BACKUP=1 node --test tests/server-files.mjs
node --test native/test-measure-capture.mjs
docker build -t ownvero-local:tested .
export OWNVERO_TEST_IMAGE=ownvero-local:tested
node scripts/verify-compose.mjs
node scripts/verify-stack.mjs
```

The stack verifier needs Docker Compose, a local `postgres:17-bookworm` image, OpenSSL and a static Linux rclone executable. Use [private CA setup](operations.md#build-behind-a-private-certificate-authority) if necessary. See the [two-hour measurement instructions](../native/README.md), [recording checks](performance.md), [native checklists](platforms.md) and [operator drills](operations.md). Capture checks against the checked-in loaded trials intentionally return a failing status. Do not remove a loaded or interrupted trial to obtain a passing result.
