# Resume state

- **Branch**: `claude/festive-cori-fqhjz4` (development only; no stable release, version still 0.3.0). Recovery tag: `recovery-checkpoint-c857e26`.
- **State**: V1 functional candidate. All six workstreams (W1 to W6) are merged. Windows, iOS and Android companions are not started. Mac work is unchanged from 0.3.0. See [WORKSTREAM_STATUS.md](WORKSTREAM_STATUS.md), [BUILD_STATUS.md](BUILD_STATUS.md) and [DEFECT_REGISTER.md](DEFECT_REGISTER.md).
- **Last verified host**: Linux x86_64 container, 4 vCPU, 15 GiB, no GPU, Node 22.23.5, Chrome for Testing 158 at `/opt/pw-browsers/chromium`, FFmpeg 6.1.1, Go 1.24.7.

## Last recorded results (14 December 2026)

| Command | Result |
| --- | --- |
| `TEST_GIF_BROWSER=1 npm test` | 108 passed, 0 failed, 0 skipped |
| `npm run package` | Succeeded |
| `npx playwright test` | 33 passed |
| Real speech journey (see below) | Passed (6 of 6 transcription journeys with whisper.cpp c331e9ca and `ggml-base.en.bin`) |
| `cd native/linux && go vet ./... && go test ./...` | Passed at 2174dd8; unchanged since |
| `node scripts/bench-export.mjs --quick`, `--only 4gib`, `--only 10m-mp4` | Passed ([re-run](docs/benchmark.md#re-run-after-the-shared-picture-path)) |
| 30 and 60-minute exports | Passed on the export engine of 79577ff; not repeated since the picture path was shared with stills |
| Native Mac editor checks | Not run since 0.3.0 (needs macOS and Swift) |

The commit that added this table is the one these results describe.

## Continue

```bash
git fetch origin claude/festive-cori-fqhjz4 && git checkout claude/festive-cori-fqhjz4
```

```bash
npm ci --ignore-scripts && npm run package
```

Set `OWNVERO_CHROMIUM` only when Playwright's own browser build is absent ([D-001](DEFECT_REGISTER.md)). Set `LANG=C.UTF-8` on hosts without a locale ([D-002](DEFECT_REGISTER.md)).

```bash
export OWNVERO_CHROMIUM=/opt/pw-browsers/chromium LANG=C.UTF-8
```

```bash
TEST_GIF_BROWSER=1 npm test
```

```bash
npx playwright test --trace off
```

Real local speech needs a whisper.cpp CLI, a model and a generated speech WAV longer than five seconds ([docs/transcription.md](docs/transcription.md)):

```bash
OWNVERO_WHISPER_CLI=/path/whisper-cli OWNVERO_WHISPER_MODEL=/path/ggml-base.en.bin TEST_SPEECH=/path/speech.wav npx playwright test tests/e2e/transcription.spec.mjs --trace off
```

Export benchmark, quick tier:

```bash
node scripts/bench-export.mjs --quick
```

Long tier. Its three exports took 716 s here, plus fixture generation. Browser memory peaked at 1,889 MiB:

```bash
node scripts/bench-export.mjs --only 10m-mp4,30m-mp4,60m-mp4
```

Screenshots of the Sound, Versions and Track timing panels:

```bash
node scripts/screens.mjs
```

Linux recorder unit checks, and the headless rig in [docs/linux.md](docs/linux.md) for capture scenarios:

```bash
cd native/linux && go vet ./... && go test ./...
```

## Next work, in order

1. Mac on Apple Silicon and Intel: run the ten native editor checks and the [Mac checklist](docs/macos.md). Decide whether to raise the five-minute native export limit with segmented AVFoundation rendering.
2. Find the source of the renderer's anonymous memory growth during long exports ([D-021](DEFECT_REGISTER.md): about 5 to 6 MiB per output minute, not live JS objects) with heap snapshots and Chromium memory tracing, then run a two-hour export.
3. Linux recorder on GNOME and KDE with real hardware and a person at the picker ([D-023](DEFECT_REGISTER.md)).
4. Remaining export formats: MP3 (needs an encoder decision: write one, or add a dependency), animated WebP or APNG, image sequences as background jobs. Resume a crashed export from its last frame.
5. Windows (Graphics Capture), iOS (ReplayKit) and Android (MediaProjection) companions. These need their own hosts; none exists here.
6. Real-device capture journeys, signing, notarisation and the owner's release decision. Do not publish a stable release without approval.

The browser suite picks a free port for each run; set `OWNVERO_E2E_PORT` to choose one.
