# Ownvero RC3 integration register

The release line is `codex/ownvero-consolidated`. It starts at the RC2 tip. Integration used reviewed changes on that line, without rewriting the two inputs. RC3 keeps the Codex version sequence, interface, Windows recorder, macOS capture and joined-movie reader, Chromium extension, browser capture diagnostics, review permissions, intelligent edits, illustrated guides and release checks. No additional JavaScript dependency or hosted service is required. The Linux build has its own pinned Go modules and uses the system media stack.

| Snapshot | Commit | Recovery reference |
|---|---|---|
| Common ancestor | `05d134a5c632e46c3c798728aa277f01d659b3ec` | Merge base |
| Codex, 111 independent commits | `b1f194169f0f0a85a5749de6ef523c254ddfe08e` | `recovery-consolidation-codex-b1f1941` |
| Claude, 28 independent commits | `942b3bac99511b70fc026d549474510885845394` | `recovery-consolidation-claude-942b3ba` |

Both tags were pushed. Access control on those refs is a separate repository administrator setting. The pre-integration Git bundle was verified by restoring into a fresh repository and running `git fsck --full`. Its SHA-256 is `1f45317b54ec565c8c4a6a2bc3533d7d81ba1a830c68a935c91e260a428dd366`. RC2 reports remain under [evidence](evidence/rc2/). The [secondary historical evidence](evidence/rc3/secondary-942b3ba.zip) contains the original documentation, screenshots, reports, registers, screenshot program and handover at the recorded commit. Historical measurements, version labels and branch instructions apply only to their original snapshots.

Run `node scripts/verify-consolidation.mjs` in a full clone with both tags and unzip installed. The [input verification](evidence/rc3/inputs.txt) compares historical files with Git blob IDs and checks coverage of commits and overlapping paths.

## Commit review

The 25 changes and three merges below cover the full secondary-only history. The last column describes the decision and how to locate or check it. Independent executions belong to the RC3 evidence, even where an input reported a pass.

| Commit | Feature | Decision and reason |
|---|---|---|
| 6c91c45 | Build trust | Retained the Codex build-only npm_ca secret. Strict TLS stays enabled and the runtime image receives no CA secret. |
| ea16da3 | Staging and object storage | Integrated private resumable journals in server/staging.mjs. Replaced the competing live object backend with the Codex encrypted range store. tools/import-media.mjs migrates completed secondary shares offline, maintaining tokens and checking bytes. Finish old multipart work on the old build first. |
| 93bed02 | Live upload | Retained per-take opt-in, fragment acknowledgements, sealing and header-aware reuse. Replaced the sender loop with an account-bound, locked queue in IndexedDB. The current upload and background publication jobs still own completion. |
| b791e15 | S3 operations | Preserved prior Compose results as historical. Documented the one-writer configuration, encrypted restore, private staging boundary and operator-led migration in [storage notes](rc3-staging.md). |
| 3cda773 | Whisper downloads | Kept the six matching SHA-256 pins and explicit CLI download. Reused the installed-model registry and owner authentication. Rejected a parallel model store and silent installation. |
| ee71002 | Speech metadata | Kept language, segment confidence and time-aligned words in whisperDetails.mjs and local CLI output. Align optional details to the canonical subtitles and discard malformed extras. |
| 5cfa9ad | Speech UI | Integrated model management and low-confidence review in the existing transcript editor to preserve undo, language choice, cancellation and overlay behaviour. |
| f6fec7a | Cue limit | Retained all-or-none bounded metadata. Partial position arrays can attach a word to the wrong cue. |
| 7ca5efa | Model instructions | Merged model provenance, verification and interpretation into [transcription](transcription.md). Preserved multilingual reference results as historical observations. |
| 44d6ccb | Voice processing | Ported the bounded denoiser, soft-knee profiles and WAV/movie choices. The existing streaming loudness meter and one mix chain avoid duplicate normalisation and unbounded energy histories. See [sound](rc3-audio.md). |
| 4773d17 | Speech merge | Audited both parents. Integrated through the registry, bounded parser and single panel above. No second route family or duplicate build script. |
| 7b024d1 | Docker S3 files | Retained the Codex allowlisted tools/s3.mjs in the build context and final copy. Keep the offline administration tools outside the service image. |
| e20fa91 | Progress shadowing | Retained distinct progress and paint functions. The shared painter also supplies image exports. Covered by precise movie and still-image journeys. |
| 828bbe8 | Storage merge | Reviewed combined service changes. Kept the Codex lock, access checks, encrypted backup and durable publication worker. Staging adoption commits into that queue with quota accounting. |
| b786d09 | Space warnings and defects | Adopted the shared byte formatter for available and required space. Kept the existing reserve, preflight and cleanup. Secondary defect identifiers have a separate namespace below. |
| 79577ff | Versions and timing | Retained non-destructive relinking, rename, history, validation and stale-tab conflicts. Migrated legacy IDs, duplicate names and per-file offsets on archive and local reads. Source timing follows preview, WAV, precise export, undo and repair. See [versions](versions.md). |
| 9058bf5 | Linux capture | Integrated the Wayland portal and PipeWire command-line recorder with its own segmented capture journal. It feeds the existing Studio importer. It does not replace native Mac or Windows capture. |
| 615572f | Linux recovery | Retained fixture rig, cancellation, bounded join, segment and fault tests. Extended coverage for GStreamer event formats and journal ownership. |
| 33111a7 | Linux stereo | Retained the deterministic PCM stereo join and sync analysis. Check actual decoded frames as well as packet counts before promotion. |
| 0c731b4 | Linux references | Kept portal rig details, codec selection, patent and distribution cautions in the Linux guide and native README. Patched headless results have a separate scope from stock desktop qualification. |
| 468f986 | Source clock | Integrated source-relative checks and heap sampling into bench-export.mjs. Retained the 2.5 ms deterministic gate and explicit frame and packet checks. Rejected the looser five-millisecond gate. |
| c0ea498 | Linux merge | Audited the joined rig, command-line interface and documentation against existing installers. Used one versioned x64 archive and one launcher. |
| 8f5da24 | Pipeline names | Retained the strict audio device name filter and negative tests. Enumerated device names still require validation before pipeline construction. |
| a4835de | Benchmark history | Archived the original per-process findings and headless caveats. Re-measure on the integrated code because browser versions and I/O strategies differ. |
| 2174dd8 | Prior handover | Preserved screenshots, tool and continuation notes in the evidence archive. Replaced old version, test results and target branch in the live handover. |
| eb2e8c3 | Image and caption packages | Integrated streaming ZIP64 with CRC, still sequences and movie, caption and chapter bundles into the durable job UI. Kept privacy controls, shared painter and Web Locks. Re-read state under the lock to close a completion race. See [exports](rc3-exports.md). |
| 8e2ed4e | Memory breakdown | Integrated renderer, browser and heap observations. Kept RC2 packet-window reads and batched OPFS writes. Packed diskless packet views into owned blocks to avoid retaining oversized backing buffers. |
| 942b3ba | Memory follow-up | Preserved the original diagnosis and compared per-packet with batched retention. Track actual memory including container tables separately from JS heap. No constant-memory guarantee. |

## Overlapping paths

The two sides changed 288 and 98 paths from the common ancestor. These 49 paths were modified on both sides. The register assigns each to one implementation. The other 49 secondary paths are accounted for in the commit decisions above.

| Treatment | Files |
|---|---|
| Keep RC2 container trust and S3 allowlist | `.dockerignore`, `Dockerfile` |
| Consolidate status, preserve historical reports | `BUILD_PROGRESS.md`, `BUILD_STATUS.md`, `DEFECT_REGISTER.md`, `README.md`, `RESUME.md`, `WORKSTREAM_STATUS.md` |
| Document one storage, recovery and deployment contract | `docs/api.md`, `docs/architecture.md`, `docs/object-storage.md`, `docs/operations.md` |
| Preserve Codex native and editor guides, add Linux and alternate workflow references | `docs/platforms.md`, `docs/recording.md`, `docs/references.md`, `docs/studio.md` |
| Merge model and word metadata into the existing speech pipeline | `docs/transcription.md`, `scripts/transcribe.mjs`, `server/transcription.mjs`, `src/transcription.css`, `src/transcription.tsx`, `tests/e2e/transcription.spec.mjs`, `tests/transcribe.mjs`, `tests/transcription.mjs` |
| Keep multi-engine coverage, allocate independent test ports | `playwright.config.mjs` |
| Extend reporting and explicit package file allowlists | `scripts/bench-export.mjs`, `scripts/package.mjs` |
| Retain service auth and encrypted storage, add account-bound private adoption | `server/auth.mjs`, `server/database.mjs`, `server/index.mjs`, `server/media.mjs`, `server/store.mjs`, `tools/s3.mjs` |
| Integrate staging and recovery into the existing library, recorder and publication flow | `src/app.tsx`, `src/capture.ts`, `src/recorder.tsx`, `src/share.tsx`, `src/store.ts` |
| Retain one edit schema, version UI and tests, add compatibility and per-file timing | `src/contracts.ts`, `src/editor.css`, `src/model.ts`, `src/studio.tsx`, `tests/versions.mjs` |
| Share mix, sound choices, frame painting and delivery verification | `src/exporter.ts`, `src/mixer.ts`, `src/render.ts` |
| Extend locked jobs and bounded sinks with archive tasks | `src/exportJobs.tsx`, `src/jobs.ts`, `src/sink.ts` |
