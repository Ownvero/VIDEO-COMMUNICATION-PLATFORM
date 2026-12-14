# Workstream Status

Branch: `claude/festive-cori-fqhjz4` · Recovery tag: `recovery-checkpoint-c857e26`

| Workstream | Scope | Status | Verification |
| --- | --- | --- | --- |
| **W1 Export engine** | Streaming muxers, random-access audio, sequential decoding, timestamp alignment (Opus pre-skip, pauses/gaps, MP4 `elst`/`ctts`, WebM tick quantization), background jobs, long-duration benchmarks | **In progress** (sync fixes complete & FFmpeg-verified; long-duration benchmark suite running next) | 75/75 Node tests, `scripts/verify-sync.mjs` (< 1.1 ms A/V sync across clean, trimmed, B-frame, offset, paused, VFR) |
| **W2 Audio** | ITU-R BS.1770-4 / EBU R128 loudness measurement & normalisation, dynamics compressor, spectral/gate noise reduction integrated into `mixer.ts`, preview & Studio UI | **Next** | Planned unit + browser + FFmpeg EBU R128 checks |
| **W3 Transcription** | Real `whisper.cpp` CLI build, local GGML model verification (`ggml-tiny.en.bin` / multilingual), word/cue confidence scores, model manager & real E2E inference check | **Planned** | Planned real `whisper-cli` + `tests/e2e/transcription.spec.mjs` |
| **W4 Sharing** | Real Docker Compose execution check, live S3-compatible object storage media backend (range playback + upload + revocation), incremental upload during recording | **Planned** | Planned Docker Compose + loopback S3 + Node/E2E tests |
| **W5 Linux capture** | Linux XDG ScreenCast portal + PipeWire native recorder companion (architecture, protocol/DBus implementation, packaging, unit/integration checks; compositor UI marked platform-limited in headless container) | **Planned** | Planned build + unit/DBus-mock verification |
| **W6 Studio** | Named versions (snapshots/restore), source relinking (replace/relink missing or updated media files), independent track offsets (mic/system/camera sync nudge in preview + export) | **Planned** | Planned unit + E2E browser journeys |
