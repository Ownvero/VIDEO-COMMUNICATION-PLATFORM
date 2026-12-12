# Ownvero

Record a walkthrough, edit it on your device and publish a review link on your own server. The browser app works without an account on loopback. The macOS recorder and the Chromium extension work independently. No paid API or subscription is needed.

**Evaluation build 0.2.0.** [Release evidence](docs/release.md) and [remaining V1 work](BUILD_STATUS.md) cover what has been tested. Keep backups of irreplaceable recordings.

![The Ownvero library with recording controls and three editable sample movies](docs/images/library.png)

## First run

Use Node 22.23.4 and npm 10.9.9. With nvm, `nvm use` reads the checked-in version. Run these commands from the checkout.

```sh
npm ci
npm run build
npm start
```

Open [Studio on this computer](http://127.0.0.1:4173/). Use a current desktop Chromium browser for the tested path. If using the prebuilt self-hosted ZIP, extract it and run `node server/index.mjs` in its directory, or double-click **Start Ownvero.command** on macOS with a suitable Node installation. Keep the terminal open while using links. Control-C stops the service.

**Try it without a camera.** Open **Trim and split clips** under Explore Studio or Practice projects. Drag an edge to the next caption, undo the trim, then click a detail with **Zoom to a point**. See [the first edit guide](docs/studio.md).

1. Choose Screen, Screen + camera, Camera or Audio. The microphone starts off except in Audio mode. Ask everyone involved before recording. Check notifications and what you intend to show.
2. Open recording settings for the countdown, speaker notes, device test, requested resolution and frame rate. **Record separate tracks** preserves available inputs for later adjustment. One combined file uses fewer resources. Enable [Frame, mask and draw](docs/recording.md) to crop or cover a fixed area before recording, then draw while you present.
3. Press **Start recording**. Choose the source in the system picker. Stop to open Studio. For a test without opening a device, import the [two-second test movie](tests/native-fixture.mp4).
4. Click the timeline or use arrow keys. Drag the edges to trim, split clips, reorder them or replace a take. Insert another source from Media. Camera controls appear for separately captured tracks. Try the canvas backgrounds, zoom keyframes, privacy masks and timed captions. Check every cut and listen to the audio before distributing.
5. Choose **Export** to keep a video on your device. The editable project archive includes every original, even cut and masked content. Keep it private. **Share** tells you exactly where the video will go. Choose the password, expiry, download and transcript options before publishing. Manage chapters, comments and revocation from Shared links.

![Studio showing a sample movie, filmstrip, waveform and editable captions](docs/images/studio.png)

## Where the files live

- **Browser** stores projects under the current origin and profile in IndexedDB. The app shell works offline after installation. Clearing site storage, losing the profile or browser eviction can remove recordings. Export private project archives regularly. Keep a tab visible when compositing or rendering.
- **Mac** uses a local SQLite catalogue and MP4 files in Application Support. Choose **Edit in Studio** in the native library to work offline. To render an edited movie, export the private `.ownvero` project and import it in Chrome or Edge. See [installation and recovery](docs/macos.md).
- **Extension** opens a dedicated recorder tab with a separate local library. Extract the Chromium ZIP, open `chrome://extensions`, enable Developer mode and load the unpacked directory. Move an editable archive or rendered video into the web app to publish. Back up before uninstalling.
- **Server** stores explicitly published copies and discussions separately from local projects. The default loopback service allows local clients to manage shares. Its links work on that machine only. For other viewers set up a dedicated HTTPS origin and credentials using [the operator guide](docs/operations.md). Do not expose the default listener directly.

## Verification and distribution

```sh
npx playwright install chromium
npm run package
npm test
npm run test:e2e
node scripts/verify-package.mjs
```

Packaging produces the ZIP files, a runtime CycloneDX inventory and SHA-256 checksums under `artifacts/`. The Mac build requires Swift and Apple Command Line Tools. Run `native/macos/test.sh`, `native/macos/editor-test.sh`, `native/macos/visual.sh` and `native/macos/build.sh` before packaging to include its checksum. See [packaging](docs/packaging.md), [performance](docs/performance.md) and [platform verification](docs/platforms.md).

## Technical guides

| Task | Guide |
| --- | --- |
| Trace a recording through to a review | [Architecture](docs/architecture.md) · [Shared format](docs/protocol.md) · [REST API](docs/api.md) |
| Run a team server and restore backups | [Operations](docs/operations.md) · [Encrypted snapshots and S3](docs/object-storage.md) |
| Work with text locally | [Whisper transcription](docs/transcription.md) · [Integration drafts](docs/handoff.md) |
| Automate with explicit permissions | [SDK, CLI and MCP](docs/developer.md) · [Offline licensing](docs/licensing.md) |
| Review the product decisions | [Upstream and licence register](docs/references.md) · [Competitor comparison](docs/competition.md) |
