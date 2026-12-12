# Ownvero build log

Initial state on 12 December 2026 was an empty main branch. No existing data or code. Baseline host is Apple Silicon macOS 27.2.1, Swift 6.2.3 Command Line Tools, Node 22.23.4. Shared project schema and HTTP contract defined. No release gates passed yet.

Workstreams are capture and recovery, local library and studio, transcript tools, collaboration and deployment, native packaging, and verification. Prioritise the offline record to explicit publish path. No production release until the remaining gates are verified.

## Integrated milestone

- Compared eight pinned upstreams and seven products. Reference only. See docs/references.md and docs/competition.md.
- Browser capture, local recovery, Studio, project packages, transcript tools, responsive reviews and self-hosted publishing now run together. Chromium completed the generated native MP4 to edit, archive, render, protected playback and revocation path. Camera and microphone tests used Chromium's synthetic inputs. Interrupted-tab recovery passed on the short fixture.
- Native macOS Swift recorder and universal DMG built. See docs/macos.md for test boundaries and open risks.
- Server verification covers SQLite and PostgreSQL operations, recovery and access controls. See docs/operations.md. The Compose container remains untested.
- Offline Whisper adapter, scoped tools, encrypted snapshots and offline licence verification are optional. No remote AI calls.
- Next verify packaging, browser extension, additional permission and recovery cases, accessibility and licensing artefacts. Platform builds and extended media qualification remain open. No production approval.
