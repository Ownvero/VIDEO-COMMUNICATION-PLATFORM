# V1 completion progress

Working log for the V1 functional candidate on branch `claude/festive-cori-fqhjz4`. Started from checkpoint `f1101cc` (0.3.0). [BUILD_STATUS.md](BUILD_STATUS.md) remains the feature register; this file records what each session did, what it verified and how to continue.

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

Current state per workstream: [WORKSTREAM_STATUS.md](WORKSTREAM_STATUS.md).

### What this session delivered (continued after the usage-limit pause)

- **W1 export engine.** Adopted the owner's sync fixes (05d134a, D-007 to D-011). Fixed three benchmark faults (D-013) and one regression caught by the benchmark before it was pushed (D-012). The quick tier and the 10, 30 and 60-minute tier pass with sound within ±5 ms of where the source has it and every flash on the frame a player presents. The previous ±5 ms check against nominal times was wrong for stream-copied fixtures whose frames are off the output grid; see [docs/benchmark.md](docs/benchmark.md#how-sync-is-judged).
- **W2 audio** (`src/dsp.ts`, `src/sound.ts`). Loudness measurement within 0.1 LU of FFmpeg ebur128, normalisation with a -1 dBFS sample-peak ceiling, compressor, speech noise reduction, Sound profiles for precise movies and WAV.
- **W3 transcription** and **W4 sharing** merged after review of their diffs (no network calls beyond the pinned model host and the local server; staging is owner-scoped and never served; the Docker CA secret is build-only).
- **W6 Studio**: named versions, media relinking and linked-track offsets, carried through archives.
- Docs: [Studio export and versions](docs/studio.md), [architecture](docs/architecture.md#frame-by-frame-browser-export), [feature register](BUILD_STATUS.md), README.

### Verification at 2174dd8

Code unchanged since a4835de apart from one CSS rule (D-024):

| Check | Result |
| --- | --- |
| `TEST_GIF_BROWSER=1 npm test` | 103 passed, 0 failed, 0 skipped |
| `npm run package` | Succeeded |
| `npx playwright test` | 31 passed |
| Real speech journey (`TEST_SPEECH`, whisper.cpp c331e9ca, `ggml-base.en.bin`) | Passed, with the other five transcription journeys |
| `go vet ./... && go test ./...` in `native/linux` | Passed |
| Export benchmark, quick and long tiers | Passed earlier in the session with the export engine of 79577ff; see [docs/benchmark.md](docs/benchmark.md). Only `src/editor.css` has changed under `src`, `server` and `tools` since. |
| Native Mac checks | Not run (no macOS here) |

Screenshots of the new Sound, Versions and Track timing panels: `node scripts/screens.mjs` writes `docs/images/export-sound.png`, `versions.png` and `track-timing.png`. They are shown in the [release report](docs/release.md#v1-functional-candidate--14-december-2026).

### Exports and fixes after 2174dd8

- **Still images** (`src/stills.ts`): PNG or JPEG at an interval or one per chapter, from the movie's own picture path (`openPainter` in `src/exporter.ts`), streamed to disk-backed storage and checked by decoding the first and last images. A journey compares a still with the precise MP4 frame at the same time: mean RGB difference 0.87 of 255 (154 for a different frame).
- **Captions bundle**: a finished export offers the movie with SRT, VTT and a chapter list (titles and times only) in one ZIP. The journey checks the movie's bytes in the bundle by SHA-256.
- **ZIP writer** (`src/zip.ts`): stored entries with CRC-32 before the header, ZIP64 past 4 GiB or 65,535 entries. Checked with Python's zipfile and `unzip -t`.
- **D-025**: a second tab no longer marks a running export interrupted or deletes its file (Web Locks). The journey fails with the lock check disabled.
- **D-017** resolved (download cancelled on server close, polling retries, cache key) and the port part of **D-018** (free port per run). Each fix has a test that fails without it.

Verification on the commit that adds this section:

| Check | Result |
| --- | --- |
| `TEST_GIF_BROWSER=1 npm test` | 108 passed, 0 failed, 0 skipped |
| `npm run package` | Succeeded |
| `npx playwright test` | 33 passed |
| `node scripts/bench-export.mjs --quick` | Passed after the recovery scenario was corrected (see [benchmark re-run](docs/benchmark.md#re-run-after-the-shared-picture-path)) |
| 10-minute export | Passed: 120.99 s, sound within 1 ms, pictures within 0.33 ms |
| Real speech journey with whisper.cpp | Passed, with the other five transcription journeys |
| 30 and 60-minute exports | Not repeated after the picture-path change |
| Native Mac checks | Not run (no macOS here) |

## Continuation

```sh
git fetch origin claude/festive-cori-fqhjz4 && git checkout claude/festive-cori-fqhjz4
npm ci --ignore-scripts && npm run package
export OWNVERO_CHROMIUM=/path/to/chrome   # only if Playwright's own build is absent
TEST_GIF_BROWSER=1 npm test
npm run test:e2e
```
