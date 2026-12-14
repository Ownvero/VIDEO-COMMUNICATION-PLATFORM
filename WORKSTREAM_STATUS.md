# Ownvero workstreams

Integration branch `codex/ownvero-consolidated` · [both frozen inputs](docs/reconciliation.md) · 14 December 2026

[RC3 results and remaining actions](docs/rc3.md) · [Feature register](BUILD_STATUS.md) · [Resume](RESUME.md)

| Workstream | Integrated in 0.4.0-rc.3 | Release gate |
| --- | --- | --- |
| Recording | Calibrated profiles, fallback, frame counts, Opus coverage, floating controls and verified fragment recovery | D-018 and the two-hour device tests |
| Editor | ZIP64 stills and caption bundles, voice profiles, imported per-file timing, indexed playback, bounded preview buffering, export fallback, 20 timing checks | Safari, physical audio, transparency, hardware codecs |
| Intelligence | Local section-based transcription, pause analysis, transcript drafts, illustrated guides | Representative real speech, multilingual review, redaction checks |
| Experience | Local timestamp search, atomic folder changes, storage controls, touch and keyboard review | Device playback, assistive technology, first-use studies |
| Service | Private staging, scoped publication queue, authenticated part checks, disk and encrypted S3 reads, large files, cold recovery | Operator environment, off-site restore, independent assessment |
| Native | Linux portal CLI, Windows x64 recorder and installer, Mac part journal and installer tooling | Actual operating systems, recovery under termination, signing |
| Distribution | Offline installation, upgrade snapshots, repeat builds, HTTP package validation | Trusted signing and clean desktop installs |

## Historical RC1 workstreams

Integration branch `codex/ownvero-rc` · baseline tag `recovery-05d134a` · 14 December 2026

| Area | Implementation and evidence |
| --- | --- |
| W1 Recovery and media | All refs retrieved. Streaming packet windows and batched disk output, per-job retry snapshots, cross-tab protection. [Sixteen exported sync fixtures](docs/evidence/sync.txt), [10-minute, 1080p, 4K, over 4 GiB and failure checks](docs/evidence/export.json). |
| W2 Audio | Linked stereo dynamics, gate, integrated loudness, peak-aware offline normalisation and worklet preview. [Studio](docs/studio.md) and FFmpeg comparisons in tests/audio.mjs and the browser suite. |
| W3 Recording | Atomic multi-track recovery, stale-tab guards, device release, bounded writes and VP9 choice. [Ten-minute VP9 capture](docs/performance.md) decoded fully at 26.13 fps. Loaded VP8 tail check failed. See D-018. |
| W4 Studio | [Version snapshots, relinking, clock offsets](docs/versions.md), conflict protection, linked retry resolution and undo tested with decoded pulses. |
| W5 Intelligence | [Local model discovery, checksums, timing, confidence](docs/transcription.md), extractive highlights and timestamped actions. Real whisper.cpp and tiny English/multilingual runs on English speech. |
| W6 Communication | [Team, public and secret links](docs/api.md), reviewer permissions, brand and action controls, iframe playback and engagement. Cross-workspace API and browser journeys tested. |
| W7 Design and access | [Automated accessibility results](docs/evidence/accessibility.json), responsive timeline and multi-engine checks. WebKit ephemeral storage repaired. All three engines completed import, reload, edit and archive download. |
| W8 Operations | [S3, TLS, Compose, SQLite, PostgreSQL, upgrade and restore evidence](docs/infrastructure-verification.md). Credentials and physical hardware must be tested at deployment. |

See [RESUME.md](RESUME.md) for commands. Older entries in BUILD_PROGRESS.md use the previous six-stream numbering.

## Release evidence

The runtime and tests are pinned at daa09cf. See [release readiness](docs/release-candidate.md), [complete feature register](BUILD_STATUS.md), [media compatibility](docs/media-compatibility.md), [browser audio](docs/evidence/audio.txt), [sharing checks](docs/evidence/sharing.txt), [export report](docs/export-benchmarks.md) and [package verification](docs/evidence/package.txt). Production qualification remains open, particularly sustained capture on target devices, browser-specific playback and an independent deployment security review.
