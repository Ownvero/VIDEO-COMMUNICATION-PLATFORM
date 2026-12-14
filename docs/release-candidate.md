# Ownvero 0.4.0-rc.1 readiness report

Historical RC1 report. [Open the current release report](rc3.md).

**READY_FOR_INTERNAL_TESTING** · 14 December 2026

The browser application, self-hosted service and unpacked Chromium extension are ready for a controlled internal evaluation. Use recent desktop Chromium, backed-up test media, a single service process and a private deployment. A failed VP8 recording under load and missing real-device and external security qualification rule out production approval.

## Deliverables

| Need | Evidence or guide |
| --- | --- |
| Inspect the scope | [Feature register](../BUILD_STATUS.md) · [Workstreams](../WORKSTREAM_STATUS.md) · [Defects](../DEFECT_REGISTER.md) |
| Install a portable build | [Packaging and offline use](packaging.md) · [SHA-256](evidence/SHA256SUMS) · [Independent rebuild](evidence/package.txt) |
| Deploy and recover | [Operations, Docker, TLS, upgrade and rollback](operations.md) · [S3 and encrypted snapshots](object-storage.md) · [Security assessment](infrastructure-verification.md) |
| Evaluate the experience | [Capture](recording.md) · [Studio](studio.md) · [Versions and relinking](versions.md) · [Local speech](transcription.md) · [Sharing API](api.md) |
| Choose a browser and codec | [Media compatibility](media-compatibility.md) · [Recording results](performance.md) · [Export report](export-benchmarks.md) |
| Resume development | [Recovery and reproduction commands](../RESUME.md) · [Progress log](../BUILD_PROGRESS.md) |

Extract the self-hosted ZIP into a private directory with Node 22.23.4 or a compatible later runtime. Run `node server/index.mjs` there and visit [the local library](http://127.0.0.1:4173/). Choose **Try Smart edit** to evaluate editing without recording a device. For a team pilot, first configure HTTPS, distinct per-user keys, private storage and recovery according to the operator guide. Local mode grants owner rights on loopback. Keep the default listener private.

## Verification

| Check | Result | Evidence |
| --- | --- | --- |
| Recovered baseline | 75 Node checks passed before implementation. The original browser benchmark failed at CDP enumeration. | [Recovery log](../BUILD_PROGRESS.md), D-012 |
| Final integration | **103/103 Node** with zero skips and **49/49 Playwright** journeys on Chrome for Testing 160.0.8195.19, one worker. These include local Whisper, MV3, linked recovery, Studio conflicts, publication and revocation. | [Node output](evidence/node.txt) · [Browser output](evidence/playwright.txt) |
| Browser coverage | Chromium 156, Firefox 162 and Linux WebKit 27.2 passed the common editing and archive workflow. Each passed four sharing scenarios in targeted runs. | [Cross-browser run](evidence/browsers.txt) · [Audience checks](evidence/sharing.txt) |
| Accessibility | Nine Chromium views had zero axe-core 4.14.1 violations and no horizontal page overflow. Some contrast and video-caption items still require human judgement. | [Scan results](evidence/accessibility.json) |
| Audio | Stereo worklet parity, AAC tone order and FFmpeg loudness checks. Chromium normalized WAV and precise MP4 measured −16.0 LUFS. WebM measured −15.9 LUFS. | [DSP evidence](evidence/audio.txt) |
| Deterministic media | 16/16 MP4 and WebM exports met the 2.5 ms target. Maximum error 1.1042 ms. The known 33 ms offset was preserved. | [FFmpeg comparisons](evidence/sync.txt) |
| Extended export | 720p30 for ten minutes, 360p24 for 30 and 60 minutes, short 1080p and UHD cases, moving pattern, pause, four tracks, silence, quota and crash recovery passed. A 4.22 GiB padded H.264 file passed 64-bit offset, browser read and independent decode checks. | [Export measurements](evidence/export.json) · [Previous failure](evidence/hour-before.txt) |
| Extended capture | A ten-minute generated VP9 take reopened and decoded completely at 26.13 fps. Under load, automatic VP8 missed the duration requirement, ending at 598.879 s. | [Capture trials including failures](evidence/recording-comparisons.json) |
| Infrastructure | Earlier integration milestones verified Compose, PostgreSQL, SQLite, local HTTPS, authorization boundaries, S3 through rclone, revocation, restoration, upgrade and rollback. No npm advisories reported at audit time. | [Evidence, revisions and proxy-specific build setup](infrastructure-verification.md) |
| Distribution | Independent clean install and source builds produced identical self-hosted ZIP, unpackable Chromium ZIP and CycloneDX inventory. Verified extracted service startup, app assets, CLI publication, download and revocation. | [Rebuild log](evidence/package.txt) |

These are Linux test results collected across integration milestones. Extended workloads are synthetic. The release does not include a new native Mac build, trusted signing, vendor cloud provisioning or a public deployment.

## Limits for the pilot

1. **Capture quality.** Synthetic video generation missed deadlines. The VP9 pass does not certify sustained 30 fps or live A/V drift. Test a short take first. Check real pickers, device changes, shared audio and extended sessions under representative load. Keep independent copies of irreplaceable recordings.
2. **Browser support.** The bundled MP4 fallback repairs the Smart edit lesson on the tested WebKit build. Direct import of its original VP8 file, intermittent WebKit monitoring and initial Firefox seeks into joined Mac clips remain concerns. See D-018 and D-027 through D-029.
3. **Storage and recovery.** Completed playback links and active local projects are separate. Back up both. Export jobs need an open tab and restart from the saved snapshot after interruption. The server resumes staged uploads and retries pending purges. One process owns the storage and session state.
4. **Security and operations.** Before public use, qualify real cloud permissions, TLS, capacity, backups, restores and revocations in the intended environment. Obtain independent security and privacy review. Treat editable archives as confidential. Playback restrictions cannot prevent the recipient making a copy.
5. **Intelligence and accessibility.** Review captions, summaries and actions before publication. English synthetic speech checks do not establish multilingual or long-form recognition quality. Complete manual keyboard, screen-reader, contrast and touch-device evaluation.

## Source and rollback references

Use [codex/ownvero-rc](https://github.com/kierantrestain/VIDEO-COMMUNICATION-PLATFORM/tree/codex/ownvero-rc) or the annotated [ownvero-v0.4.0-rc.1 tag](https://github.com/kierantrestain/VIDEO-COMMUNICATION-PLATFORM/tree/ownvero-v0.4.0-rc.1). Runtime and test changes end at `daa09cf418be7e78fe0e5e2220f6098301482196`. The independently packaged source tree was `035bef3e1cd6a31626434cdd342ba4914a425954`. Later changes document the build. Use `git rev-parse ownvero-v0.4.0-rc.1^{}` to resolve the delivery commit.

The source recovery checkpoint is `recovery-05d134a`. The older tag `recovery-checkpoint-c857e26` and both starting branches are unchanged. GitHub refused the tag ruleset with HTTP 403. The separate verified read-only bundle provides an independent recovery copy. For service rollback use the pre-upgrade data backup, matching binary and [documented restore procedure](operations.md).
