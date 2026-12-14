# Resume State

- **Active branch**: `claude/festive-cori-fqhjz4`
- **Recovery checkpoint tag**: `recovery-checkpoint-c857e26` (pushed to `origin`)
- **Host**: Ubuntu 24.04 x86_64, 2 vCPU, 7.8 GiB RAM, 85 GiB free disk, Node 22.23.5, Google Chrome 158.0.8127.36 (`/usr/bin/google-chrome`), FFmpeg 6.1.1 / ffprobe, Docker Engine 29.10.0 + Docker Compose v5.8.0, gcc/g++/cmake/make/python3.
- **Note on prior local worktrees**: `.claude/worktrees/agent-*` referenced in `c1b819b` (removed in `866c689`) were local-only on the prior container and never pushed as remote branches. All six workstreams are defined in `BUILD_PROGRESS.md` and tracked in `WORKSTREAM_STATUS.md`.

## Completed in this session

1. Recovered `origin/claude/festive-cori-fqhjz4` (`c857e26`), pushed `recovery-checkpoint-c857e26`.
2. Verified baseline: 73/73 Node tests pass; 24/25 Playwright E2E pass (extension test requires `npm run package`).
3. Diagnosed and resolved all five streaming A/V timestamp alignment defects (`D-007`..`D-011`):
   - Zeroed `OpusHead.pre_skip` in `AudioDecoder.configure()` and preferred `StreamReader` for WebM/MP4 (`src/pcm.ts`).
   - Placed decoded audio by input packet positions with 2 ms container rounding tolerance, snapping cleanly across pauses/gaps/drift (`src/pcm.ts`).
   - Parsed MP4 `mvhd` timescale, empty edits (`media_time == -1`), and multi-segment edit lists (`src/demux.ts`).
   - Added Matroska `CodecDelay` parsing and shared non-zero container origin normalization (`src/demux.ts`).
   - Fixed `FrameReader.at()` quantization tolerance (`index.tickUs`) eliminating 33% frame drops on 30 fps WebM and cleared `current` on `reset()` (`src/frames.ts`).
   - Added deterministic RFC 6716 `opusSamples()` packet duration calculation (`src/exporter.ts`).

## Reproduction commands

```sh
export OWNVERO_CHROMIUM=/usr/bin/google-chrome
npm run build
TEST_GIF_BROWSER=1 npm test
node scripts/verify-sync.mjs
npm run test:e2e
```

## Next active task

- Run comprehensive long-duration export benchmark suite (`scripts/bench-export.mjs`): 20s, 60s, 10m, 30m, 60m, multi-track, pauses/gaps, camera+screen, mic+system, silent, >4 GiB MP4, cancel/interrupt, storage exhaustion, MP4/WebM/WAV.
- Proceed sequentially through W2 (Audio), W3 (Transcription with real `whisper.cpp`), W4 (Sharing/Compose/S3), W6 (Studio versions/relinking/offsets), W5 (Linux PipeWire/XDG portal), and full release verification.
