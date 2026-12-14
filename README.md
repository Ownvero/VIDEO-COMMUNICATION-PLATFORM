# Ownvero

Turn one recording into a short video, an illustrated guide and a review link. Compare suggested cuts on your device, keep the changes you want and publish only the material you choose. The browser app works without an account on loopback. The macOS recorder and the Chromium extension work independently. No paid API or subscription is needed.

**0.4.0-rc.3 for internal testing.** The [release report and remaining actions](docs/rc3.md) cover the [feature register](BUILD_STATUS.md), [media compatibility](docs/media-compatibility.md) and [open defects](DEFECT_REGISTER.md). Sustained capture under load still fails D-018. Test the selected quality, check the saved video and keep independent backups.

The [integration register](docs/reconciliation.md) tracks all 28 secondary commits and the 49 shared paths. For this build, read the [private upload](docs/rc3-staging.md), [audio](docs/rc3-audio.md), [image and caption export](docs/rc3-exports.md), [speech](docs/rc3-speech.md) and [Linux recorder](docs/linux.md) notes. Use disposable media for testing.

Start with the [offline installer](docs/install.md) or [team deployment guide](docs/operations.md). The [Windows recorder](docs/windows.md) is unsigned and has only been cross-built. The [Mac recorder](docs/macos.md) requires an Apple build and device testing.

![The Ownvero library with recording controls and three editable sample movies](docs/evidence/rc2/screenshots/library.png)

## First run

Use Node 22.23.4 and npm 10.9.9. With nvm, `nvm use` reads the checked-in version. Run these commands from the checkout.

```sh
npm ci
npm run build
npm start
```

Open [Studio on this computer](http://127.0.0.1:4173/). Use a current desktop Chromium browser for the tested path. If using the prebuilt self-hosted ZIP, extract it and run `node server/index.mjs` in its directory, or double-click **Start Ownvero.command** on macOS with a suitable Node installation. Keep the terminal open while using links. Control-C stops the service.

### Try it without opening a device

Choose **Try Smart edit**. The bundled walkthrough includes a few long pauses. Switch between **Original** and **Edited**, play a proposed change and turn that suggestion off to hear the difference. **Apply edits** creates one undoable change. Open **Guide** to choose a better picture for each step, add instructions or mark a detail. Export a self-contained HTML checklist or copy the steps into a document with Markdown. See [the editing guide](docs/studio.md).

![Ownvero comparing the original and edited walkthrough with three proposed zooms and two shorter pauses](docs/evidence/rc2/screenshots/smart-edit.png)

### Make your own walkthrough

1. Choose Screen, Screen + camera, Camera or Audio. The microphone starts off except in Audio mode. Ask everyone involved before recording. Check notifications and what you intend to show.
2. Open recording settings for the countdown, speaker notes, device test, requested resolution and frame rate. Run **Test recording quality** before an important take. **Record separate tracks** preserves available inputs for later adjustment. One combined file uses fewer resources. Enable [Frame, mask and draw](docs/recording.md) to crop or cover a fixed area before recording, then draw while you present.
3. Press **Start recording**. Choose the source in the system picker. Choose **Float controls** for a smaller panel. Keep the recorder tab open. Use Alt+B in the recorder to mark chapters as you go. If a take goes wrong, **Start over from here** keeps the original and trims the earlier part on stop. Stop to open Studio. For a test without opening a device, import the [two-second test movie](tests/native-fixture.mp4).
4. Click the timeline or use arrow keys. Drag the edges to trim, split clips, reorder them or replace a take. Insert another source from Media. Camera controls appear for separately captured tracks. Try the canvas backgrounds, zoom keyframes, privacy masks and [local captions](docs/transcription.md). Press M to mark a chapter. Use **Smart edit** to find pauses and changes of focus. Check every cut and listen to the audio before distributing.
5. Choose **Export** to keep a video on your device. Choose MP4 or WebM for frame-by-frame rendering when available. Check the codec and disk estimate before starting. Keep the tab open until you save the finished movie. The editable project archive includes every original, even cut and masked content. Keep it private. **Share** tells you exactly where the video will go. Choose the password, expiry, download and transcript options before publishing. Opt in to chapters or request a decision. Viewers can pin comments to frames. Manage responses, chapters and revocation from Shared links. Reviewers use self-reported names.

![Guide editor with independently selectable frames and instructions](docs/evidence/rc2/screenshots/guide.png)

![Review link showing feedback anchored to the flower in the picture](docs/images/review.png)

## Where the files live

- **Browser** stores projects under the current origin and profile in IndexedDB. The app shell works offline after installation. Clearing site storage, losing the profile or browser eviction can remove recordings. Export private project archives regularly. Keep a tab visible when compositing or rendering.
- **Linux** has an experimental Wayland recorder for x64. Check [portal and codec requirements](native/linux/README.md) before trying a disposable capture.
- **Windows** saves local MP4s under the user profile. See [Windows prerequisites and recovery](docs/windows.md) before testing the unsigned recorder.
- **Mac** uses a local SQLite catalogue and MP4 files in Application Support. Choose **Edit in Studio** in the native library to work offline. The app can import MP4s and export edited H.264 movies up to five minutes at up to 1080p and 24 fps. For larger edits, move the private `.ownvero` project to browser Studio. See [installation and recovery](docs/macos.md).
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

Packaging produces the ZIP files, a runtime CycloneDX inventory and SHA-256 checksums under `artifacts/`. The Mac build requires Swift and Apple Command Line Tools. Run `native/macos/test.sh`, `native/macos/editor-test.sh`, `native/macos/visual.sh` and `native/macos/build.sh` before packaging to include its checksum. See [packaging](docs/packaging.md), [recording](docs/performance.md), [export benchmarks](docs/export-benchmarks.md) and [platform verification](docs/platforms.md).

## Technical guides

| Task | Guide |
| --- | --- |
| Find a spoken phrase, move projects or make backups | [Library](docs/library.md) · [Recording](docs/recording.md) · [Studio](docs/studio.md) |
| Trace a recording through to a review | [Architecture](docs/architecture.md) · [Shared format](docs/protocol.md) · [REST API](docs/api.md) |
| Run a team server and restore backups | [Operations](docs/operations.md) · [Encrypted snapshots and S3](docs/object-storage.md) |
| Work with text locally | [Whisper transcription](docs/transcription.md) · [Integration drafts](docs/handoff.md) |
| Automate with explicit permissions | [SDK, CLI and MCP](docs/developer.md) · [Offline licensing](docs/licensing.md) |
| Review the product decisions | [Upstream and licence register](docs/references.md) · [Competitor comparison](docs/competition.md) |
