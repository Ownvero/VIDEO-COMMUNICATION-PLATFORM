# Ownvero recovery and integration

**Use `codex/ownvero-consolidated` on [kierantrestain/VIDEO-COMMUNICATION-PLATFORM](https://github.com/kierantrestain/VIDEO-COMMUNICATION-PLATFORM).** This is the repository that contains the supplied checkpoint and development history. GitHub did not expose an Ownvero organisation repository under this name. No legacy environment is required.

## Restore the workspace

```sh
git clone --branch codex/ownvero-consolidated https://github.com/kierantrestain/VIDEO-COMMUNICATION-PLATFORM.git
cd VIDEO-COMMUNICATION-PLATFORM
git fetch --all --tags
git rev-parse recovery-e660df4^{}
npm ci --ignore-scripts
npm run package
node scripts/verify-package.mjs
npx playwright install chromium firefox webkit
export OWNVERO_CHROMIUM="$(node --input-type=module -e 'import {chromium} from "@playwright/test"; console.log(chromium.executablePath())')"
TEST_GIF_BROWSER=1 npm test
npm run test:e2e
node scripts/verify-sync.mjs
node scripts/bench-export.mjs  # all cases including 4 GiB, 10, 30 and 60 minutes
```

## Current handover for 0.4.0-rc.3

Read the [release report](docs/rc3.md), [commit decisions](docs/reconciliation.md), [active defects](DEFECT_REGISTER.md) and [remaining gate owners](docs/remaining-actions.md). Inspect the two recovery tags and their peeled targets before any archaeology. Keep working on this integration line. Both earlier branch heads are preserved. Use the [offline storage migration](docs/rc3-staging.md) before starting a secondary preview database. Use the existing capture measurements for regression comparison, including the failed loaded run. Repeat the complete capture protocol with physical devices before approving any recording profile.

## Historical handover for 0.4.0-rc.2

- The supplied `codex/ownvero-rc` boundary and peeled remote `recovery-e660df4` tag are **e660df4fb74ba6c4cc3101d2984a171da86553be**. The original branch was left intact. The development branch is `codex/ownvero-1.0`. The candidate application and distribution inputs are at `97a66f9d9879861a04bec3b9760f72c02c9ce3e0`. Later commits collect evidence, qualification tools and handover information.
- The GitHub integration received HTTP 403 when creating the update and deletion ruleset. An administrator still needs to protect `refs/tags/recovery-e660df4`. An independent, verified read-only bundle contains both refs and the complete history. Its SHA-256 is `7f20e9ed5a654180f094cec1252c34c092ecfb038d97582a5afdfe1152542908`. Keep a separate immutable copy.
- Start with [current verification, limitations and required actions](docs/rc2.md), [feature register](BUILD_STATUS.md) and [defect register](DEFECT_REGISTER.md). Run the extended test commands in the report to include the local model, S3, upgrade, Document Picture-in-Picture and browser checks. The quick commands above omit optional coverage. Compare the package files that were built against [RC2 digests](docs/evidence/rc2/SHA256SUMS). The native Windows file requires a separate build.
- **D-018 is open.** Check the [capture measurements](docs/performance.md) and [physical qualification instrument](native/README.md). Review the release gates before promoting any build.

## Historical recovery boundary before RC1

- Initial refs were `main` at f1101cc and `claude/festive-cori-fqhjz4` at **05d134a5c632e46c3c798728aa277f01d659b3ec**, six commits ahead. All 52 commits were inspected by subject, the branch diff and the handoff files were reviewed, and no PRs were returned. The existing tag `recovery-checkpoint-c857e26` points to c857e263f4d170beea2663525447f37f5d00e336, the immediate parent of 05d134a.
- Remote annotated tag `recovery-05d134a` pins the last recovered commit. Verify its peeled ID above before using it. GitHub denied the tag update/deletion ruleset (403). An independent read-only Git bundle was verified and supplied separately. Neither original branch was modified.
- The sync corrections, streaming engine, jobs and benchmark script were present. The DSP module, audio tests, Studio version tests and corresponding features were absent. The baseline packaged and passed 75/75 Node tests on Node 24.22.3, Debian Chromium 156 and FFmpeg 7.1.5.
- Follow [workstream status](WORKSTREAM_STATUS.md), [defects](DEFECT_REGISTER.md) and [progress](BUILD_PROGRESS.md). The historical 0.3 report describes an older build.

## Historical RC1 integration checkpoint

The browser and self-hosted candidate is 0.4.0-rc.1. The original Mac binary remains 0.3.0. See [raw sync](docs/evidence/sync.txt), [export data](docs/evidence/export.json), [recording limitations](DEFECT_REGISTER.md), [operational verification](docs/infrastructure-verification.md), [named versions](docs/versions.md) and [local models](docs/transcription.md). Test browser packages separately from managed desktop installations with extension restrictions.

## Historical RC1 handoff

[Release report](docs/release-candidate.md) · [Feature register](BUILD_STATUS.md) · [Media matrix](docs/media-compatibility.md) · [Timing and resource results](docs/export-benchmarks.md) · [Security assessment](docs/infrastructure-verification.md)

- The release tag is `ownvero-v0.4.0-rc.1`. Verify its exact revision with `git rev-parse ownvero-v0.4.0-rc.1^{}`. The browser runtime and tests are at daa09cf. The later commits capture evidence and handoff information. Run `(cd artifacts && sha256sum -c ../docs/evidence/SHA256SUMS)` after packaging on Linux. The recovery bundle SHA-256 is `fff36fe0d3da9738ee939741cc59ca743bcf9c16c7d0830c33630aeec9bef81c`.
- For complete tests enable the [real speech fixtures](docs/transcription.md#linux-recovery-check-14-december-2026) and `TEST_RCLONE` as described in the [infrastructure report](docs/infrastructure-verification.md#reproduction). Keep `TEST_WHISPER`, `TEST_MODEL`, `TEST_SPEECH`, `TEST_FFMPEG`, `TEST_RCLONE` and `TEST_GIF_BROWSER=1` for Node tests. Supply service-level `OWNVERO_WHISPER_CLI` and `OWNVERO_WHISPER_DIR` to the browser suite. Missing optional settings can omit tests.
- Use `npm run verify:browsers` after building. Linux Firefox and WebKit media checks need working audio output, including a null PulseAudio sink on a headless server. WebKit needs GStreamer codecs. See scripts/verify-accessibility.mjs for the isolated axe installation. The complete release evidence records which checks ran on each engine.
- Prioritise D-018 on target machines with real consented cameras, displays and microphones. Repeat D-027 to D-029 against release builds of Firefox and Safari before broadening support. Keep backups, run the [recovery drill](docs/operations.md) and explicitly verify TLS, access scopes and object retention before external use.
