# Ownvero recovery and integration

**Use `codex/ownvero-rc` on [kierantrestain/VIDEO-COMMUNICATION-PLATFORM](https://github.com/kierantrestain/VIDEO-COMMUNICATION-PLATFORM).** This is the repository that contains the supplied checkpoint and development history. GitHub did not expose an Ownvero organisation repository under this name. No legacy environment is required.

## Restore the workspace

```sh
git clone --branch codex/ownvero-rc https://github.com/kierantrestain/VIDEO-COMMUNICATION-PLATFORM.git
cd VIDEO-COMMUNICATION-PLATFORM
git fetch --all --tags
git rev-parse recovery-05d134a^{}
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

## Recovery boundary on 14 December 2026

- Initial refs were `main` at f1101cc and `claude/festive-cori-fqhjz4` at **05d134a5c632e46c3c798728aa277f01d659b3ec**, six commits ahead. All 52 commits were inspected by subject, the branch diff and the handoff files were reviewed, and no PRs were returned. The existing tag `recovery-checkpoint-c857e26` points to c857e263f4d170beea2663525447f37f5d00e336, the immediate parent of 05d134a.
- Remote annotated tag `recovery-05d134a` pins the last recovered commit. Verify its peeled ID above before using it. GitHub denied the tag update/deletion ruleset (403). An independent read-only Git bundle was verified and supplied separately. Neither original branch was modified.
- The sync corrections, streaming engine, jobs and benchmark script were present. The DSP module, audio tests, Studio version tests and corresponding features were absent. The baseline packaged and passed 75/75 Node tests on Node 24.22.3, Debian Chromium 156 and FFmpeg 7.1.5.
- Follow [workstream status](WORKSTREAM_STATUS.md), [defects](DEFECT_REGISTER.md) and [progress](BUILD_PROGRESS.md). The historical 0.3 report describes an older build.

## Integration checkpoint

The browser and self-hosted candidate is 0.4.0-rc.1. The original Mac binary remains 0.3.0. See [raw sync](docs/evidence/sync.txt), [export data](docs/evidence/export.json), [recording limitations](DEFECT_REGISTER.md), [operational verification](docs/infrastructure-verification.md), [named versions](docs/versions.md) and [local models](docs/transcription.md). Test browser packages separately from managed desktop installations with extension restrictions.
