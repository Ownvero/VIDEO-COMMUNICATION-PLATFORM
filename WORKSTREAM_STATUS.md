# Workstream Status

Branch: `claude/festive-cori-fqhjz4` · Recovery tag: `recovery-checkpoint-c857e26` · Defects: [DEFECT_REGISTER.md](DEFECT_REGISTER.md) · Benchmark: [docs/benchmark.md](docs/benchmark.md)

| Workstream | Scope | Status | Verification on the Linux host (14 Dec 2026) |
| --- | --- | --- | --- |
| **W1 Export engine** | Streaming MP4/WebM writers, random-access audio, sequential decoding, timestamp alignment, presets, background jobs with recovery, output verification, long-duration benchmarks | **Done for this candidate.** Open: MP3, image sequences, ZIP bundles, resume-from-frame after a crash, hardware-encoder measurements | Node and Chromium suites; `scripts/verify-sync.mjs`; `scripts/bench-export.mjs` quick and long tiers (20 s to 60 min, real >4 GiB MP4) |
| **W2 Audio** | BS.1770-4/EBU R128 loudness and normalisation, compressor, noise reduction, export Sound profiles | **Done for this candidate.** Open: true-peak limiting, music-safe noise reduction | `tests/dsp.mjs` (loudness within 0.1 LU of FFmpeg ebur128 at 44.1/48 kHz); `tests/e2e/sound.spec.mjs` (WAV and WebM measured -16.0 LUFS by FFmpeg) |
| **W3 Transcription** | whisper.cpp on Linux, pinned model downloads, confidence review, language detection | **Merged.** Open: speaker identification (tinydiarize found no turns; not shipped), calibrated confidence, real-recording accuracy | W3 report: 84/84 Node and 28/28 Chromium with real tiny.en speech; tiny auto-detect misreads German as Danish ([D-014](DEFECT_REGISTER.md)) |
| **W4 Sharing** | Docker Compose execution, S3-compatible live media, private staging during recording | **Merged.** Open: early playback, cloud provider/TLS object store, staging of separate tracks | W4 report: MinIO tests on SQLite and PostgreSQL, Compose build/health/persistence behind local TLS, live-upload journey 8/8 |
| **W5 Linux capture** | XDG ScreenCast portal + PipeWire/GStreamer native recorder with segments, join and recovery | **In progress in its worktree; not merged yet** | Pending the workstream report |
| **W6 Studio** | Named versions, media relinking, linked-track offsets in preview and every export | **Done for this candidate.** Open: version comparison, batch relinking, independent layer lanes | `tests/versions.mjs`; `tests/e2e/versions.spec.mjs` (+500 ms offset moved the exported onset by 0.5000 s; archive round trip; relink refusal and replacement) |
| Windows, iOS, Android companions | WGC, ReplayKit, MediaProjection | **Blocked** on this host (no Windows, Xcode or Android SDK). Not started. | None. Must not be described as available. |
| Mac | Five-minute native export limit, Intel execution | **Blocked** here (no macOS or Swift). Unchanged from 0.3.0. | None in this session |
