# Browser recording measurements

The [real-time recorder harness](../scripts/soak.mjs) runs only on explicit invocation. It drives the built app with Playwright, using an isolated Chromium profile, a temporary data directory and an ephemeral loopback listener. It generates its own picture and audio. No screen, camera or microphone permissions are requested. The test disables service workers, skips device enumeration, rejects physical media requests and blocks network requests outside the local app. It never publishes the recording.

## Run

Use Node 22.23.4, the locked dependencies and Playwright Chromium. Build once and leave that build unchanged through a run. The commands below start short synthetic runs.

```sh
npm ci
npx playwright install chromium
npm run build
node scripts/soak.mjs --seconds 15
node scripts/soak.mjs --seconds 15 --recover
node scripts/soak.mjs --seconds 15 --codec vp9 --probe
```

Set `OWNVERO_CHROMIUM=/path/to/chromium` to select an installed browser for this harness and avoid downloading Playwright’s Chromium build.

For a dedicated machine with sufficient storage, the longer trials are separate commands. Keep the machine awake and avoid unrelated workloads. Standard output contains a JSON report. Progress and warnings go to standard error. Compare results only under similar system load, browser version, resolution and frame rate.

```sh
node scripts/soak.mjs --seconds 3600 --height 1080 --fps 30 --probe > one-hour.json
node scripts/soak.mjs --seconds 7200 --height 1080 --fps 30 --probe > two-hour.json
node scripts/check-capture.mjs one-hour.json two-hour.json
```

- Duration is required in whole seconds from 5 to 86,400. Supported heights are 720, 1080, 1440 and 2160 at 16:9. Frame rates are 24, 30 and 60. Defaults are 720p and 30 fps.
- `--codec vp9` selects the optional VP9 control in Recording settings. The default is `auto`. Use `--software` to pass Chromium `--disable-gpu` for comparison. It does not certify which encoder ran.
- `--probe` requires FFmpeg and FFprobe on PATH. After playback it downloads Studio’s editable project into the throwaway profile, checks the OVR1 payload length, compares both FFprobe packet counts with the IndexedDB block counts, checks dimensions and an explicit VP9 selection, and decodes both tracks with FFmpeg and `-xerror`. The measurement excludes this verification from recording CPU and memory samples. Allow space for the additional archive. A partial recovery tail can fail strict decoding.
- The initial disk check budgets at least 1.1 MB per second for media or 125% of the selected profile’s estimated bitrate, whichever is higher. It requires twice that amount plus 1 GiB for the temporary filesystem, and one media allocation plus 128 MiB against the [browser storage estimate](https://developer.mozilla.org/en-US/docs/Web/API/StorageManager/estimate). For two hours at 1080p30, allow more than 17 GB of free space and 8.1 GB of available browser quota. Estimates are approximate. During capture the harness checks both at least every five seconds under normal scheduling. It aborts below 1 GiB free disk or 128 MiB browser quota remaining.
- A normal run clicks Start and Stop, waits for Studio and reads the persisted recording. With `--recover`, the test closes the recording tab without Stop, immediately opens the library in a new tab and clicks Recover. Chromium releases the recorder’s Web Lock when the original tab closes. The last in-flight fragment can be lost. In recovery mode the block counter reports incomplete trailing bytes separately. Normal completion rejects any incomplete trailing block. Both runs reload the library and play the saved project near the beginning and near the end.
- A nonzero exit indicates a failed check, browser problem, unsupported format, cancellation or insufficient storage. The acceptance checks require stored bytes to match catalogue size, audio and video blocks, correct dimensions, advancing playback after reopening and at least the requested duration minus one second on both encoded tracks. Recovery allows 2.5 seconds of tail loss. The temporary profile, media and local service are removed at normal exit, including handled failures. A forced process kill can leave a temporary directory.

## RC2 sustained capture gate

The [ten-minute trial](evidence/rc2/capture/720p30-600s.json) used an isolated build of `704833d` on Chromium Headless Shell 160.0.8195.19, Node 24.22.3 and FFmpeg 7.1.5. It ran under concurrent build, test and export load on the same four-CPU Linux host. Automatic chose VP9. Studio replayed 600.22 s, FFmpeg decoded the archive and both independent packet counts matched. The saved picture ended at 600.082 s. The video and audio packet spans differed by 12 ms.

**D-018 remains open.** The browser generated 16,805 frame requests and missed 1,203 source deadlines. The file contained 16,800 pictures at 27.99 fps. The source audio clock advanced only 540.112 s during 600.247 s of wall time. Of 599 expected pulse periods, 538 paired, with 185.48 ms peak absolute offset and −12.5 ms first-to-last change. This test cannot attribute all missed pulses to the encoder. It demonstrates that successfully decoding a complete archive is insufficient to establish recording quality.

```sh
node scripts/soak.mjs --seconds 600 --height 720 --fps 30 --probe > trial.json
node scripts/check-capture.mjs trial.json
node scripts/check-capture.mjs docs/evidence/rc2/capture/*.json
```

The [checked-in result](evidence/rc2/capture-checks.jsonl) exits 1. All nine reports pass the integrity checks. All eight uninterrupted runs fail the stricter capture checks. The interrupted trial measures recovery only. For generated continuous motion we require fewer than 1% missed source deadlines, fewer than 1% missing requested pictures, at least 99% nominal frame rate, a complete last block, every expected pulse paired and both peak absolute offset and absolute drift below 50 ms. These are engineering screening criteria for real-time capture. The separate deterministic export limit remains **2.5 ms**. Test physical sources with an independent clock and frame numbers before making a hardware support claim.

## Reading the report

The synthetic source draws a moving bar and frame number at absolute real-time deadlines. A white flash follows the phase of the Web Audio source clock. Under load this source clock can slow down, so compare sourceAudioMs with elapsedMs as well as checking the encoded output. It calls [requestFrame](https://developer.mozilla.org/en-US/docs/Web/API/CanvasCaptureMediaStreamTrack/requestFrame) on a canvas capture track. The audio track is a 660 Hz pulse lasting 100 ms each second from a 48 kHz Web Audio buffer. Browser scheduling and encoder output can vary. The trial uses the production screen and single shared audio input path, WebM encoding, IndexedDB storage, recovery and Studio playback.

| Field | Interpretation |
| --- | --- |
| loadMs | Navigation until the Start recording button appears. Browser and server startup are excluded. |
| recordingUiMs, previewMs | Time from the Playwright click action until the recording dialog and then a decoded preview are visible. A real permission picker would add user-dependent latency. |
| finalizeMs | Time from Stop to Studio being playable, or from tab closure through opening the recovery control to Studio. |
| requests, missed | Synthetic frames requested and deadlines skipped by the generator. Skipped deadlines are separate from encoder losses. |
| saved.video, saved.audio | Counts and first and last presentation timestamps in milliseconds, measured directly from the stored WebM blocks. The parser reads one chunk at a time and expects non-laced Chromium WebM. |
| requestShortfallPercent | Positive gap between requested frames and stored video blocks divided by requests. Estimates source-to-encoder losses, including startup and stop boundaries. Omitted as null on recovery because the missing final fragment is expected. |
| previewDroppedPercent | [Dropped preview frames](https://developer.mozilla.org/en-US/docs/Web/API/VideoPlaybackQuality/droppedVideoFrames) divided by total preview frames. This measures display performance. |
| archive.pulses | FFmpeg downsamples decoded video to 32 × 18 and selects average luma above 160. It measures tone onsets from the end of at least 400 ms of silence below −45 dB. The comparison skips the partial first and final pulses, pairs events in time order within half a second, reports unmatched events and compares counts to elapsed wall-clock periods. Positive offsets mean audio follows video. Frame scheduling latency, missing markers and whole-period ambiguity limit interpretation. |
| endpointDeltaMs | Video timestamp span minus audio timestamp span. Different audio packet and video frame lengths affect this value. It cannot establish lip sync or the 50 ms drift gate. |
| chromiumCpuPercentOneCore | Chromium DevTools SystemInfo process CPU seconds divided by elapsed sampling time. 100% represents one fully occupied logical core. Short-lived processes between samples can be missed. |
| peakSampledRssMiB | Largest sum of browser process RSS collected via ps on macOS or Linux. Shared pages can be counted more than once. Null means unavailable. |
| encodedFps, encodedKbps | Encoded video blocks and total container kilobits per second of saved project duration. |

Resource samples exclude the Node controller and start after preview. Timing thresholds and frame-loss targets are reported for review. They are not automatically declared passed by a successful smoke run.

## RC2 concurrent capture matrix

These eight 12-second trials used the browser sources from `704833d` on 14 December 2026, Chromium 156.0.8078.79, FFmpeg and a shared four-core Linux container. Other jobs including a ten-minute capture ran concurrently. Repeat with `OWNVERO_CHROMIUM=/usr/bin/chromium node scripts/soak.mjs --seconds 12 --height 720 --fps 30 --probe`, changing height and fps per row. Extra flags are included in the linked report names. Automatic selected VP9 in all eight. [All eight exit codes](evidence/rc2/capture/status.txt) were zero for the existing integrity, duration and replay assertions. Every exported archive decoded fully and matched the independent packet counts.

| Trial | Source deadlines missed | Requested frames | Saved frames | Saved fps | Request shortfall | Video minus audio span (ms) | Pulse pairs / expected | Worst paired offset (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [720p30](evidence/rc2/capture/720p30.json) | 48 | 317 | 315 | 26.23 | 0.63% | 99 | 10/11 | 61.52 |
| [720p30 --recover](evidence/rc2/capture/720p30--recover.json) | 8 | 353 | 351 | 29.51 | — | 79 | 11/11 | 42.02 |
| [720p30 --software](evidence/rc2/capture/720p30--software.json) | 21 | 348 | 345 | 28.26 | 0.86% | 17 | 10/11 | 54.52 |
| [720p60](evidence/rc2/capture/720p60.json) | 28 | 696 | 696 | 57.88 | 0% | 64 | 11/11 | 108.48 |
| [1080p30](evidence/rc2/capture/1080p30.json) | 36 | 327 | 327 | 27.09 | 0% | 20 | 11/11 | 71.48 |
| [1080p60](evidence/rc2/capture/1080p60.json) | 177 | 565 | 487 | 39.70 | 13.81% | −433 | 10/12 | 65.52 |
| [2160p30](evidence/rc2/capture/2160p30.json) | 112 | 268 | 118 | 9.39 | 55.97% | −1096 | 8/12 | 73.48 |
| [2160p60](evidence/rc2/capture/2160p60.json) | 547 | 233 | 95 | 7.44 | 59.23% | −1513 | 7/12 | 288.48 |

**D-018 remains open.** The 1080p60 and both UHD runs lost significant motion. All three displayed low-cadence warnings during recording and a review prompt after saving. The generated canvas uses manual frame requests and exposes no delivered-frame counter, so this matrix exercises warning behaviour without enabling device constraint adaptation. The 2160p60 video ended at 11.114 seconds, above the harness minimum of 11.000 seconds but 1.659 seconds before the recorded project duration. No row establishes sustained nominal frame rate or physical A/V sync. The 2.5 ms deterministic export checks are independent.

## Historical observations on 12 December 2026

These are short smoke checks on one 8 GiB Apple M2 running macOS 27.2.1, Node 22.23.4 and headless Playwright Chromium 160.0.8195.19. Each recording requested 15 seconds at 1280 × 720 and 30 fps, with Opus and VP8. Other workloads were running. The measurements cannot be generalized to an idle desktop or native capture.

| Observation | Standard stop | Standard stop with Web Locks | Immediate recovery with Web Locks |
| --- | ---: | ---: | ---: |
| Navigation to Start button | 240 ms | 290 ms | 713 ms |
| Start action to recording dialog | 326 ms | 396 ms | 702 ms |
| Start action to preview | 347 ms | 425 ms | 729 ms |
| Completion to Studio | 215 ms | 678 ms | 1,691 ms |
| Saved duration | 14.962 s | 15.081 s | 14.149 s |
| Fragments | 15 | 15 | 14 |
| Video blocks | 433 | 455 | 427 |
| Audio blocks | 249 | 251 | 235 |
| Preview frame drops | 56 / 451 | 14 / 454 | 45 / 454 |
| Endpoint span difference | 48 ms | 70 ms | 111 ms |
| CPU relative to one logical core | 169.62% | 117.24% | 135.32% |
| Peak sampled RSS sum | 539.39 MiB | 525.73 MiB | 483.11 MiB |

The first normal run generated 452 frame requests and missed one generator deadline. Its 433 stored video blocks imply a 4.20% request shortfall, above the 1% target. A second trial following the change to Web Locks generated 455 requests, missed two generator deadlines and stored 455 video blocks. The trials were too short and variable to attribute the difference to the code change or establish a reliable frame-loss rate.

The recovery check opened a new library tab immediately after closing the recorder. One trailing partial byte remained after the last complete WebM element. All three listed recordings reopened and played at both sampled positions. During harness development, an initial recovery assertion rejected partial trailing data. Recovery mode now reports those bytes, requires complete persisted audio and video blocks, and checks tail playback. Standard stop still rejects trailing partial data. Keep the build unchanged during a trial. A separate attempt during a rebuild timed out waiting for the initial page.

The one-hour synchronization trial, two-hour endurance run and physical capture measurements remain open. A calibrated audio and visual marker comparison is required to assess drift. Neither the timestamp span comparison nor a brief playable recording establishes those gates.

## Historical RC1 Linux recording checks on 14 December 2026

[Generated media trials](evidence/recording-comparisons.json) ran in headless Chromium 156.0.8078.79 on a shared Linux machine limited to four CPU cores and 16 GiB. Every trial requested a 1280 × 720 display, 30 fps and a shared audio pulse. The machine also ran builds, exports and browser tests. Load varied across runs. A pass here covers the script’s integrity, duration, replay and tail checks. Evaluate preview drops and encoded losses separately.

| Recorder and conditions | Saved duration | Encoded fps | Request shortfall | Preview drops | Video span minus audio span | Harness |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| 05d134a, VP8 recovery after 12 s | 10.198 s | 14.41 | — | 65.53% | +97 ms | Passed |
| 05d134a, VP8, 600 s | 600.827 s | 6.87 | 71.52% | 86.93% | −1,848 ms | Failed |
| 5a91ca0, VP8, 15 s alongside long capture | 20.215 s | 2.13 | 82.73% | 92.31% | −6,887 ms | Failed |
| 5a91ca0, VP8, 15 s after long capture | 15.605 s | 5.70 | 76.20% | 83.06% | −868 ms | Passed |
| 5a91ca0 with preview blur removed, VP8, 15 s | 15.128 s | 7.14 | 72.93% | 1.76% | −1,528 ms | Failed |
| Same change, VP8 with Chromium GPU disabled, 15 s | 15.218 s | 4.93 | 77.13% | 3.69% | −2,341 ms | Failed |
| Same change, explicit VP9, 15 s | 15.618 s | 23.69 | 0.54% | 4.59% | +42 ms | Passed |
| 9590766 recording logic, explicit VP9, 600 s | 600.672 s | 26.13 | 0.19% | 2.25% | +93 ms | Passed |

The original ten-minute VP8 take saved 534 fragments and reopened near both ends. Its video stopped at 598.879 s, below the 599 s minimum. Chromium used 134.17% of one CPU core and peaked at 1,161 MiB sampled RSS. The generator missed 3,528 deadlines in addition to the shortfall between requested and encoded frames. High loss continued on the short VP8 runs. The 15-second VP9 trial saved 370 of 372 requested frames, while the source missed 99 deadlines. Even that trial fell short of 30 fps. These results support offering a codec choice. They cannot establish one preferred encoder across systems.

All five 15-second trials exported real single-source editable projects. FFprobe 7.1.5 matched the encoded packet counts and dimensions. FFmpeg 7.1.5 decoded both tracks even on the trials that failed the tail check. A decodable file can still be missing footage. The application now omits redundant backdrop blur on the opaque recording dialog and exposes a VP9 choice on supported browsers. Automatic keeps the existing preference for VP8. The [recording regression log](evidence/recording-tests.txt) covers four unit tests and eight Chromium journeys on 9590766, including a separate microphone with VP9 and a recovered four-track recording.

### Ten-minute VP9 repeat

`OWNVERO_CHROMIUM=/usr/bin/chromium node scripts/soak.mjs --seconds 600 --height 720 --fps 30 --codec vp9 --probe` passed the duration, replay, packet-count and decode checks. The isolated 077b1f0 build had the recording logic and harness committed in 9590766. Two selectors styling the settings panel changed before commit. Studio reopened the 567-fragment take, including playback near the end. FFprobe counted 15,696 VP9 and 8,742 Opus packets in the 45,570,239-byte WebM source exported in the editable archive. FFmpeg decoded both streams in full. The final video timestamp was 600.652 s. Chromium averaged 76.36% of one CPU core, with a sampled peak of 856 MiB RSS.

The source missed 2,296 deadlines, then 30 of 15,726 requested frames did not reach the file. The measured 26.13 fps therefore falls below the requested 30 fps even with less than 1% request shortfall. The 93 ms difference in timestamp spans is not a calibrated synchronisation measurement. The automatic VP8 path still needs qualification under load. Test on the intended hardware before relying on either codec for long recordings.
