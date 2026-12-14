# Ownvero 0.4.0-rc.3

**Internal evaluation only · 14 December 2026.** Do not use this candidate for irreplaceable recordings. The ten-minute browser stress run failed its cadence and audio checks. Windows is unsigned, native macOS requires a Mac build, and Linux desktop capture is experimental.

[Reconciliation of both branches](reconciliation.md) · [Feature register](../BUILD_STATUS.md) · [Defect register](../DEFECT_REGISTER.md) · [Open actions and owners](remaining-actions.md) · [Installation](install.md)

## Evaluation kit

Extract `Ownvero-0.4.0-rc.3-internal.zip` into an empty directory and read **START HERE.txt**. Compare its SHA-256 with the separately delivered digest. From the extracted directory run `sha256sum -c SHA256SUMS` on Linux or `shasum -a 256 -c SHA256SUMS` on macOS. On Windows run `Get-FileHash -Algorithm SHA256` with the outer ZIP path, then verify Studio using the command below.

1. Install Node.js 22.22 or later. In **Studio**, run `node tools/install.mjs --verify`. Use the platform installer there or run `node server/index.mjs` for portable testing. Open [local Studio](http://127.0.0.1:4173/) in a disposable Chromium profile. The local default lets other users of the same computer publish. Configure [authentication and HTTPS](operations.md) before network use.
2. Choose **Try Smart edit**, review the suggestions, save a named version, export an editable project and import it again. For a new recording, test the requested quality first. Verify motion, sound and the end of the take. Keep the original until a backup has been restored.
3. Test [voice choices](rc3-audio.md), [captions and local models](rc3-speech.md), [image sequences and caption packages](rc3-exports.md) and [private upload](rc3-staging.md). Grant publishing access only for disposable material. Revoke the review link afterward. Model weights and system codecs are separate prerequisites.
4. **Downloads** contains the same Studio ZIP for distribution, the Chromium extension, unsigned Windows x64 installer, Linux x64 CLI, runtime npm inventory and the server download manifest. **Engineering** contains the source, verification scripts and evidence. Read [Windows](windows.md), [Linux](linux.md) and [Mac](macos.md) before testing a native target. Never install the historical builds in the evidence archive.

For an upgrade, back up the browser library separately from the server data. Finish active multipart uploads on a secondary preview server before the [offline storage migration](rc3-staging.md). Restore into an isolated copy first. Verify titles, permission scope, media digests and rollback. Use one service writer and retain the old volume and encryption keys until acceptance.

## Release evidence

The [evidence directory](evidence/rc3/) contains logs from individual milestones. These are isolated local exercises with generated media. Their coverage is limited to the identified software, profiles and source fixtures. No physical screen, microphone or camera qualification follows from a passing generated fixture.

- All [207 regression tests](evidence/rc3/reg-final.txt) passed with no skips, adding a clock-discontinuity case since the [initial run](evidence/rc3/reg.txt). Checks included real local speech, storage, recovery and ZIP64. The [PostgreSQL subset](evidence/rc3/pg.txt) exercised 29 checks including a fresh database rollback. These suites overlap.
- [20 deterministic sync checks](evidence/rc3/sync.txt) passed. Worst measured error was 1.1042 ms against the unchanged 2.5 ms limit. [Browser probes](evidence/rc3/compat.txt) covered Chromium 160, Firefox 162 and WebKit 27.2 on Linux. Available codecs differ. Linux WebKit lacked MediaRecorder.
- [22 Chromium accessibility scans](evidence/rc3/accessibility.txt) reported zero automated violations or page overflow. Contrast, active video captions, assistive technology and physical touch checks remain open. [npm audit](evidence/rc3/npm-audit.json) reported zero known vulnerabilities. Independent security review is still required.
- [Docker, TLS and cold restore](evidence/rc3/storage-integration.txt) ran against the service at `0cbe12f`. Local rclone provided an HTTPS S3-compatible endpoint. The [earlier storage migration](evidence/rc3/media-upgrade.txt) preserved the same share token and 12,583,986 media bytes in SQLite and PostgreSQL 17. Offsite operations and external storage providers remain unverified.
- [Native build and recovery checks](evidence/rc3/native.txt) covered portable Swift code and the Windows cross-build. They do not exercise ScreenCaptureKit, Windows Graphics Capture, real drivers, signing or installer permissions on target devices.
- The [60-minute export](evidence/rc3/export-60m.txt) rendered 86,400 frames of 640×360 video at 24 fps in 440.68 seconds. The [memory analysis](rc3-memory.md) documents a controlled comparison of individual packet reads against the integrated windowed path. Use the full measurements before sizing a host.
- The [loaded 720p30 capture](evidence/rc3/capture/loaded-720p30-600s.json) decoded through 600.196 seconds with no partial tail. It averaged 24.28 fps. The source missed 2,505 drawing deadlines and its audio clock reached just 480.979 seconds. The capture saved 14,572 of 15,509 requested frames and matched 475 of 599 pulse pairs. The app warned about audio. [Follow-up checks](evidence/rc3/guard.txt) cover simultaneous warnings and interrupted packet salvage. Duration and matching container counts alone cannot clear D-018.

## Browser and export coverage

The [first Chromium run](evidence/rc3/browser-integration.txt) passed 93 journeys. An additional [split-packet recovery case](evidence/rc3/guard.txt) passed on the updated recorder. In the [32-case recheck](evidence/rc3/recording-recheck.txt) the four-track annotation test waited for Play while Studio correctly displayed a quality warning at 21 fps under load. This behaviour falls under D-018. The revised test records the warning, acknowledges it and still inspects all four sources and the raw mask pixels. It cannot dismiss an early stop.

The [first Firefox run](evidence/rc3/firefox-first.txt) passed 19 of 20 journeys. Under load the offline lesson took too long to produce all thumbnails. Progressive rendering revealed a second [waveform delay](evidence/rc3/firefox-waves.txt). Starting the audio envelope alongside the first seeks cleared all [three Firefox workspace checks](evidence/rc3/firefox-film.txt). [WebKit](evidence/rc3/webkit.txt) passed all 20 selected journeys on the Linux engine. See [archive checks](evidence/rc3/archive-checks.txt) for format-specific coverage.

All [13 shorter export and recovery cases](evidence/rc3/export-short.txt) passed. The [large-file test](evidence/rc3/export-4gib.txt) wrote a 4,534,378,557-byte MP4 with 64-bit offsets and decoded it at four locations using FFmpeg. Its nine-second input uses valid filler data to cross the size boundary. A separate [encrypted backup](evidence/rc3/large-backup.txt) restored 4,294,969,408 bytes and a marker beyond 4 GiB. The [10, 30 and 60 minute exports](rc3-memory.md) delivered 18,000, 43,200 and 86,400 frames respectively. Across nine timing windows, maximum measured A/V error was 0.042 ms. Neither the 360p24 nor 720p30 synthetic exports certify sustained 4K capture.

## Screenshots from the running application

[Private staging](evidence/rc3/settings-staging.png) · [Export options](evidence/rc3/export-light.png) · [Caption bundle](evidence/rc3/caption-bundle-light.png) · [Still images](evidence/rc3/stills-dark.png) · [Speech models](evidence/rc3/speech-models.png) · [Correction on a narrow screen](evidence/rc3/speech-review-dark-mobile.png)
