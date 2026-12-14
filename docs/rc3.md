# Ownvero 0.4.0-rc.3

**Internal evaluation only · 14 December 2026.** Do not use this candidate for irreplaceable recordings. The ten-minute browser stress run failed its cadence and audio checks. Windows is unsigned, native macOS requires a Mac build, and Linux desktop capture is experimental.

[Reconciliation of both branches](reconciliation.md) · [Feature register](../BUILD_STATUS.md) · [Defect register](../DEFECT_REGISTER.md) · [Open actions and owners](remaining-actions.md) · [Installation](install.md)

## Evaluation kit

Compare the SHA-256 of `Ownvero-0.4.0-rc.3-internal.zip` with the separately delivered digest. Extract it into an empty directory and read **START HERE.txt**. From the extracted directory run `sha256sum -c SHA256SUMS` on Linux or `shasum -a 256 -c SHA256SUMS` on macOS. On Windows run `Get-FileHash -Algorithm SHA256` with the outer ZIP path, then verify Studio using the command below.

1. Install Node.js 22.22 or later. In **Studio**, run `node tools/install.mjs --verify`. Use the platform installer there or run `node server/index.mjs` from a separate clean extraction for portable testing. Keep portable server data separate from installer files. Open [local Studio](http://127.0.0.1:4173/) in a disposable Chromium profile. The local default lets other users of the same computer publish. Configure [authentication and HTTPS](operations.md) before network use.
2. Choose **Try Smart edit**, review the suggestions, save a named version, export an editable project and import it again. For a new recording, test the requested quality first. Verify motion, sound and the end of the take. Keep the original until a backup has been restored.
3. Test [voice choices](rc3-audio.md), [captions and local models](rc3-speech.md), [image sequences and caption packages](rc3-exports.md) and [private upload](rc3-staging.md). Grant publishing access only for disposable material. Revoke the review link afterward. Model weights and system codecs are separate prerequisites.
4. **Downloads** contains the same Studio ZIP for distribution, the Chromium extension, unsigned Windows x64 installer, Linux x64 CLI, runtime npm inventory and the server download manifest. **Engineering** contains the source, verification scripts and evidence. Read [Windows](windows.md), [Linux](linux.md) and [Mac](macos.md) before testing a native target. Never install the historical builds in the evidence archive.

For an upgrade, finish exports, download the results and close all old browser and extension windows. Back up the browser library separately from the server data. Finish active multipart uploads on a secondary preview server before the [offline storage migration](rc3-staging.md). Restore into an isolated copy first. Verify titles, permission scope, media digests and rollback. Use one service writer and retain the old volume and encryption keys until acceptance.

## Packaging and reproducibility

The Studio and native application sources are unchanged from `d7c60ef`. The outer kit includes the subsequent test evidence and its offline checking script. The [distribution manifest](evidence/rc3/SHA256SUMS) records all five downloads. [Packaging and installed checks](evidence/rc3/package-release.txt) covered the 121-file Studio inventory, 82 offline guide links, HTTP download checksums, extension contents, publication and revocation. On Linux the installer ran twice in a temporary profile. After the server stopped, Chromium reloaded from cache, edited a lesson and exported MP4. FFmpeg decoded it. Undo and redo survived a browser and service restart. An [independent build](evidence/rc3/package-repeat.txt) reproduced all five download hashes. The two walkthrough exports decoded to the same 364 video frames and 607 audio packets over 12.116396 seconds. Encoded file sizes differed. The timing criterion does not guarantee identical codec output bytes. The [unsigned Windows rebuild](evidence/rc3/windows-rebuild.txt) matched the distributed bytes. [Linux evidence](linux.md#test-scope) includes successful recovery and intermittent pause timing failures.

Use a full clean checkout of the candidate tag and the [native Windows](windows.md#build-and-reproduce) and [Linux](../native/linux/README.md) build prerequisites. The internal kit includes the tracked source tree. Offline Studio operation requires Node. Building and repeating the development tests requires separate dependencies and tools.

```sh
npm ci --ignore-scripts
node scripts/verify-consolidation.mjs
native/windows/package.sh
native/linux/package.sh
npm run build
OWNVERO_INCLUDE_WINDOWS=1 OWNVERO_INCLUDE_LINUX=1 node scripts/package.mjs
node scripts/verify-package.mjs
node scripts/verify-installed.mjs
python3 scripts/internal-kit.py
```

In an extracted kit, the following optional check uses only Node. It checks the downloads, recounts the archived tests, reads each long export and recomputes the capture gates. It leaves the production hold visible. Use [the test procedures](remaining-actions.md) for new measurements.

```sh
node Engineering/scripts/verify-rc3-evidence.mjs Downloads
```

Check the outer ZIP digest through a trusted channel. SHA-256 detects corruption. This internal kit has no publisher signature. Do not expose the Engineering directory or configure a web server to serve the extracted root. For server distribution, configure only the Downloads directory as described in the [operator guide](operations.md).

[Before](evidence/rc3/installer-before.txt) and [after](evidence/rc3/installer-after.txt) installer tests exposed and corrected two restart failures. Private recording files and model downloads are now recognised on upgrade. Only local accounts are accepted. The installed copy resumed unfinished media after restart and after an encrypted restore. Reinstall speech model weights separately after disaster recovery.

## Release evidence

The [evidence directory](evidence/rc3/) contains logs from individual milestones. These are isolated local exercises with generated media. Their coverage is limited to the identified software, profiles and source fixtures. No physical screen, microphone or camera qualification follows from a passing generated fixture.

- All [211 regression tests](evidence/rc3/reg-close.txt) passed with no skips. The [preceding run](evidence/rc3/reg-211.txt) added two installer upgrade scenarios to the [209-case run](evidence/rc3/reg-release.txt). Checks included real local speech, storage, recovery and ZIP64. The [PostgreSQL subset](evidence/rc3/pg.txt) exercised 29 checks including a fresh database rollback. These suites overlap.
- [20 deterministic sync checks](evidence/rc3/sync.txt) passed. Worst measured error was 1.1042 ms against the unchanged 2.5 ms limit. [Browser probes](evidence/rc3/compat.txt) covered Chromium 160, Firefox 162 and WebKit 27.2 on Linux. Available codecs differ. Linux WebKit lacked MediaRecorder.
- [22 Chromium accessibility scans](evidence/rc3/accessibility.txt) reported zero automated violations or page overflow. An [additional run](evidence/rc3/accessibility-timeout.txt) timed out waiting for the camera edit screen. The [recheck](evidence/rc3/accessibility-recheck.txt) waited for actual preview frames and accounted for the optional quality prompt. All 22 scans completed again. Contrast, active video captions, assistive technology and physical touch checks remain open. [npm audit](evidence/rc3/npm-audit.json) reported zero known vulnerabilities. Independent security review is still required.
- [Docker, TLS and cold restore](evidence/rc3/storage-integration.txt) ran against the service at `0cbe12f`. Local rclone provided an HTTPS S3-compatible endpoint. The [earlier storage migration](evidence/rc3/media-upgrade.txt) preserved the same share token and 12,583,986 media bytes in SQLite and PostgreSQL 17. Offsite operations and external storage providers remain unverified.
- [Native build and recovery checks](evidence/rc3/native.txt) covered portable Swift code and the Windows cross-build. They do not exercise ScreenCaptureKit, Windows Graphics Capture, real drivers, signing or installer permissions on target devices.
- The long tests ran at `2e1e286`. Later export changes covered storage messages and file lock compatibility. Long-duration and large-file results are milestone evidence. Repeat these checks on each intended release system. The [60-minute export](evidence/rc3/export-60m.txt) rendered 86,400 frames of 640×360 video at 24 fps in 440.68 seconds. The [memory analysis](rc3-memory.md) documents a controlled comparison of individual packet reads against the integrated windowed path. Use the full measurements before sizing a host.
- The [loaded 720p30 capture](evidence/rc3/capture/loaded-720p30-600s.json) decoded through 600.196 seconds with no partial tail. It averaged 24.28 fps. The source missed 2,505 drawing deadlines and its audio clock reached just 480.979 seconds. The capture saved 14,572 of 15,509 requested frames and matched 475 of 599 pulse pairs. The app warned about audio. [Follow-up checks](evidence/rc3/guard.txt) cover simultaneous warnings and interrupted packet salvage. Duration and matching container counts alone cannot clear D-018.

## Browser and export coverage

**Final application run.** All [98 Chromium journeys](evidence/rc3/chromium-close.txt) passed. The selected viewer, review, storage, sound, library, timeline and session checks passed [21 of 21 on Firefox](evidence/rc3/firefox-close.txt) and [21 of 21 on WebKit](evidence/rc3/webkit-close.txt). The latter two are subsets and overlap the Chromium coverage. These tests used Playwright on Linux. WebKit reported fullscreen unavailable and could not qualify that control. Viewport checks cannot certify physical phones.

Run the full Chromium suite with the test dependencies from the [verification guide](rc2.md#repeat-the-checks), including the upgrade fixture, local speech and Document Picture-in-Picture options. To repeat the selected checks use the same fixture environment and run the following in Bash from the source checkout after building.

```sh
for engine in firefox webkit
do
  OWNVERO_BROWSER="$engine" npx playwright test tests/e2e/{audience,audio-processing,playback,library-concurrency,library-search,library-storage,mobile-review,workspace,sign-out}.spec.mjs
done
```

[Two cross-version tests](evidence/rc3/preview-interop.txt) loaded each earlier branch’s actual export file writer in a separate tab. Both kept a 49,025-byte file intact during RC3 cleanup. Both left RC3’s completed MP4 available for a second identical download. The older code can still race during startup. Close all old tabs before changing versions.

The [first Chromium run](evidence/rc3/browser-integration.txt) passed 93 journeys. An additional [split-packet recovery case](evidence/rc3/guard.txt) passed on the updated recorder. In the [32-case recheck](evidence/rc3/recording-recheck.txt) the four-track annotation test waited for Play while Studio correctly displayed a quality warning at 21 fps under load. This behaviour falls under D-018. The revised test records the warning, acknowledges it and still inspects all four sources and the raw mask pixels. It cannot dismiss an early stop.

The [first Firefox run](evidence/rc3/firefox-first.txt) passed 19 of 20 journeys. Under load the offline lesson took too long to produce all thumbnails. Progressive rendering revealed a second [waveform delay](evidence/rc3/firefox-waves.txt). Starting the audio envelope alongside the first seeks cleared all [three Firefox workspace checks](evidence/rc3/firefox-film.txt). [WebKit](evidence/rc3/webkit.txt) passed all 20 selected journeys on the Linux engine. See [archive checks](evidence/rc3/archive-checks.txt) for format-specific coverage.

All [13 shorter export and recovery cases](evidence/rc3/export-short.txt) passed. The [large-file test](evidence/rc3/export-4gib.txt) wrote a 4,534,378,557-byte MP4 with 64-bit offsets and decoded it at four locations using FFmpeg. Its nine-second input uses valid filler data to cross the size boundary. A separate [encrypted backup](evidence/rc3/large-backup.txt) restored 4,294,969,408 bytes and a marker beyond 4 GiB. The [10, 30 and 60 minute exports](rc3-memory.md) delivered 18,000, 43,200 and 86,400 frames respectively. Across nine timing windows, maximum measured A/V error was 0.042 ms. Neither the 360p24 nor 720p30 synthetic exports certify sustained 4K capture.

The [94-journey Chromium run](evidence/rc3/browser-94.txt) and the [97-journey recheck](evidence/rc3/browser-97.txt) both passed. In a [Firefox recheck](evidence/rc3/firefox-signout.txt), navigating immediately after clicking sign out let a protected view appear before confirmation. RC3 keeps only the session revocation request alive during navigation. The test now verifies an unauthorised session response, the return to the key prompt and denial of protected playback. This passed twice per engine in [Firefox](evidence/rc3/auth-firefox.txt), [Chromium](evidence/rc3/auth-chromium.txt) and [WebKit](evidence/rc3/auth-webkit.txt).

An independent test navigated away in the same click event and verified the server rejected the original test session in [Firefox](evidence/rc3/logout-firefox.txt), [Chromium](evidence/rc3/logout-chromium.txt) and [WebKit](evidence/rc3/logout-webkit.txt). Wait for the sign-in prompt on a shared computer. An offline browser cannot confirm revocation.

## Recording integrity and timing

The [real-time runs](evidence/rc3/capture/quiet/run.txt) used a fixed Chromium 160 build on this Linux host. Only generated content was captured. The source painted at absolute deadlines and the flash followed the audio generator's clock. All runs below produced a decodable archive. None of the uninterrupted runs passed all motion and timing checks. The [review script](../scripts/check-capture.mjs) checks source scheduling, counts, endpoints and decoded signals separately.

| Generated input | Saved / requested | Missed deadlines | Saved fps | First sound minus picture, ms | Pairs | Peak offset, ms | Change, ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [720p30 · 10 min](evidence/rc3/capture/quiet/720p30-600s.json) | 17,994 / 17,995 | 11 | 29.98 | 198 | 599/599 | 66.52 | +42 |
| [720p30 · 12 s](evidence/rc3/capture/quiet/720p30-12s.json) | 327 / 357 | 6 | 27.07 | 911 | 10/11 | 54.52 | -33 |
| [720p60 · 12 s](evidence/rc3/capture/quiet/720p60-12s.json) | 688 / 688 | 35 | 57.17 | 880 | 10/11 | 49.48 | +6 |
| [1080p30 · 12 s](evidence/rc3/capture/quiet/1080p30-12s.json) | 360 / 359 | 4 | 29.80 | 868 | 10/11 | 52.52 | +11 |
| [1080p60 · 12 s](evidence/rc3/capture/quiet/1080p60-12s.json) | 660 / 660 | 65 | 54.74 | 811 | 10/11 | 37.52 | +31 |
| [2160p30 · 12 s](evidence/rc3/capture/quiet/2160p30-12s.json) | 319 / 319 | 47 | 26.22 | 710 | 11/11 | 69.48 | +4 |
| [2160p60 · 12 s](evidence/rc3/capture/quiet/2160p60-12s.json) | 447 / 583 | 154 | 36.54 | 292 | 11/11 | 270.48 | +13 |
| [720p30 · interrupted](evidence/rc3/capture/quiet/720p30-12s--recover.json) | 359 / 359 | 3 | 29.95 | 823 | 10/11 | 46.02 | -12 |
| [720p30 · active audio device](evidence/rc3/capture/quiet/active-sink-720p30-12s.json) | 354 / 353 | 10 | 29.33 | 41 | 11/11 | 22.52 | +17 |

The ten-minute run without competing export work missed the peak gate of less than 50 ms, even with 599 matched pulses. The short 720p30 audio packets spanned just 10.1 seconds, from 0.911 to 11.011 seconds. A separate 12-second trial played silence to the private PulseAudio null sink before and during capture. The first sound packet arrived 41 ms after the first picture, and the pulse checks passed. Ten source deadlines were still missed. This single comparison suggests a device scheduling effect. It does not identify the cause or justify keeping hardware awake.

The interrupted project reopened with 359 complete pictures. The first audio packet trailed the picture by 823 ms. The [initial integrity checks](evidence/rc3/capture/quiet/initial-gates.jsonl) allowed the shortfall under the tail allowance. The [revised checks on the same data](evidence/rc3/capture/quiet/gates.jsonl) now reject a start difference over 500 ms, including recovery. The original measurements precede the matching in-app warning. [Focused tests](evidence/rc3/capture/quiet/guard.txt) check both directions with a shifted container clock. This diagnostic cannot restore missing samples. Saved frame counts can exceed requests at boundaries and cannot establish that every picture is unique.

A separate [Chromium tab capture](evidence/rc3/capture/quiet/tab.json) used the actual browser capture API with a generated test tab. It preserved the archive hash and decoded 298 video and 169 audio packets. It reached 29.18 fps, had one unmatched tone, 93.83 ms peak error and 62.31 ms drift. The tab check exited 2. Keep D-018 open. A saved-frame status or a playable download alone cannot establish capture quality.

Two [rechecks on the distribution build](evidence/rc3/capture/recheck/run.txt) ran alongside other Chromium journeys. The private sink was already active. With [ordinary playback](evidence/rc3/capture/recheck/normal.json), sound started 38 ms after picture, 10 of 11 pulses matched and the recording averaged 26.48 fps. With [added low-latency silence](evidence/rc3/capture/recheck/active.json), sound started 42 ms late, all 11 pulses matched and the recording averaged 27.48 fps. Neither 12-second 720p30 run cleared the [capture requirements](evidence/rc3/capture/recheck/gates.jsonl). The app showed both the audio clock difference and low frame rate in its final quality review.

## Screenshots from the running application

[Private staging](evidence/rc3/settings-staging.png) · [Export options](evidence/rc3/export-light.png) · [Caption bundle](evidence/rc3/caption-bundle-light.png) · [Still images](evidence/rc3/stills-dark.png) · [Speech models](evidence/rc3/speech-models.png) · [Correction on a narrow screen](evidence/rc3/speech-review-dark-mobile.png)
