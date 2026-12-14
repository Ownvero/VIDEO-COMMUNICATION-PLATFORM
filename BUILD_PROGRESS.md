# V1 completion progress

## 14 December 2026 · 0.4.0-rc.3

The [consolidation register](docs/reconciliation.md) accounts for both branches. New work covers Linux capture and recovery, video integrity checks, guarded private upload, encrypted storage migration, a single model manager, per-file timing, voice processing, export memory, stills and caption packages. See the [RC3 report](docs/rc3.md) for test scope and open gates.

Current integration branch **`codex/ownvero-1.0`**. The [RC2 handover](docs/rc2.md) records the evidence and remaining release gates.

## 14 December 2026 · 0.4.0-rc.2

Recovered the exact `e660df4` source, tagged it, verified the recovery bundle and reproduced 103 Node checks and 49 Chromium journeys. Integrated recording, recovery, editor, local intelligence, workspace, deployment and native development in parallel. The [commit history](https://github.com/kierantrestain/VIDEO-COMMUNICATION-PLATFORM/compare/e660df4...codex/ownvero-1.0) records each milestone. The [test evidence](docs/evidence/rc2/) distinguishes archive integrity from sustained capture and native cross-builds from execution. See [RESUME.md](RESUME.md) before continuing.

## Historical RC1 progress

Integration branch **`codex/ownvero-rc`**. For commands see [RESUME.md](RESUME.md). The earlier session below used `claude/festive-cori-fqhjz4`. Started from checkpoint `f1101cc` (0.3.0). [BUILD_STATUS.md](BUILD_STATUS.md) remains the feature register; this file records what each session did, what it verified and how to continue.

## Session 2026-12-14 (Linux container)

### Host

Linux 6.18 x86_64, 4 vCPU, 15 GiB RAM, no GPU, no display. Node 22.23.5, npm 10.9.9, Chrome for Testing 158.0.8127.88 (headless), FFmpeg/ffprobe, Rust, Go, Docker client. No Swift, Xcode, Windows, Android SDK or physical capture devices. No hardware video encoder is exposed to Chromium here.

### Recovery

- Remote `main` and the development branch both pointed at `f1101cc`. No advanced work existed beyond the checkpoint.
- `npm ci --ignore-scripts`, `npm run build` and `npm run package` succeeded. The Chromium ZIP, self-hosted ZIP and CycloneDX file reproduced the 0.3.0 SHA-256 values in [docs/release.md](docs/release.md) byte for byte before any change.
- Node suite: 67 of 67 passed once Playwright could find a browser ([D-001](DEFECT_REGISTER.md)).
- Chromium journeys: 25 are defined without speech configuration. 25 passed after [D-002](DEFECT_REGISTER.md). The 26th (real local Whisper) needs a whisper.cpp CLI and model.
- Native Mac checks (ten editor checks) need macOS and Swift: **blocked on this host**.
- Both precise MP4 journeys only checked the fallback here ([D-004](DEFECT_REGISTER.md)).

### Workstreams

| Workstream | Scope | State |
| --- | --- | --- |
| W1 Export engine | Streaming muxers, chunked audio mixing, disk-backed output, resolution/frame-rate presets, background jobs, output verification | In progress |
| W2 Audio | Loudness measurement and normalisation, compressor, noise reduction | Planned |
| W3 Transcription | Local whisper.cpp build, model manager, confidence, multilingual | Planned |
| W4 Sharing | Compose execution, S3-compatible live media, upload during recording | Planned |
| W5 Linux capture | XDG portal and PipeWire recorder | Planned |
| W6 Studio | Named versions, relinking, track offsets | Planned |

## Historical continuation

```sh
git fetch origin claude/festive-cori-fqhjz4 && git checkout claude/festive-cori-fqhjz4
npm ci --ignore-scripts && npm run package
export OWNVERO_CHROMIUM=/path/to/chrome   # only if Playwright's own build is absent
TEST_GIF_BROWSER=1 npm test
npm run test:e2e
```

## Codex integration, 14 December 2026

The original entries above are historical. Use [RESUME.md](RESUME.md) for the current branch and recovery instructions. Retrieved both original branch heads and the existing recovery tag, verified ancestry, tagged 05d134a and opened the separate integration branch. The recovered runtime install, type check, package and 75 Node tests passed. The benchmark failed at CDP process enumeration. The recovered sync check only reported measurements and did not assert them. See [defects](DEFECT_REGISTER.md) for reproduction and follow-up.

### Integration checkpoint

- Reconstructed the media, Studio, sharing and speech work on the original application. See [export measurements](docs/evidence/export.json) and [FFmpeg comparisons](docs/evidence/sync.txt). All 16 decoded MP4 and WebM fixtures passed. Maximum timing error was 1.1042 ms, including preservation of the intentional offset in the comparison. The recovered ten-minute 720p30 path delivered 18,000 frames and took 806.9 s under load.
- The earlier benchmark had a quota-failure object that was never used. The revised one exercises the exporter with a write failure, cancellation, an actual closed tab, a concurrent tab, a later project edit and journal cleanup. All nine conditions passed. Validated a padded 4.27 GiB MP4 independently with FFmpeg.
- Node integration on the 0.4.0-rc.1 worktree passed 98/98 with real local Whisper and rclone. Package smoke test passed. Chromium extension and WebKit failures and the VP8 capture tail miss are recorded in the [defect register](DEFECT_REGISTER.md).

### Browser and extended media checks

The first Chromium integration passed 41 of 42 journeys. The extension passed in a separate Chrome for Testing profile. WebKit now retains local media across reload in a private test context. Verified the same library, Studio and OVR1 journey across Chromium 156, Firefox 162 and WebKit 27.2. Two new browser tests caught lost versions and resurrected projects across tabs. Both passed after transactional version checks.

Preserved the [initial one-hour failure](docs/evidence/hour-before.txt). FFprobe showed -1 ms per loop in the generated source. The benchmark now verifies every generated timestamp, checks WebM packet counts, decodes a moving fixture and reopens the final packet beyond 4 GiB.

### Release integration

All 103 Node checks and 48 integrated Chrome for Testing journeys passed before the last walkthrough change. A separate test of the actual walkthrough in Linux WebKit reproduced a media process crash. Repackaging VP8 alone did not repair it. The additional H.264/AAC example in daa09cf opened and produced the expected three clips and four chapters in that engine. A new offline regression passed in Chromium. [Compatibility](docs/media-compatibility.md) distinguishes full journeys from individual codec checks.

The corrected 60-minute input passed packet timing validation and produced 86,400 frames. It took 674.11 s and peaked at 1,968.9 MiB of browser RSS under load. The improved 10-minute test finished in 544.26 s. [Recording verification](docs/performance.md) separately preserves the original VP8 failure and ten-minute VP9 success. All 16 deterministic synchronization checks, 103 Node tests and nine axe views passed on the integrated runtime.

### Delivery checkpoint

The final runtime at daa09cf passed all 49 integrated Chrome for Testing journeys including the offline lesson. The separate 30-minute run passed all 43,200 frames. The clean source archive at 035bef3 reproduced both ZIP files and the CycloneDX inventory byte for byte. Rechecked the extracted package and retained all three checksums. See the [readiness report](docs/release-candidate.md) for scope, remaining risks and the release tag.
