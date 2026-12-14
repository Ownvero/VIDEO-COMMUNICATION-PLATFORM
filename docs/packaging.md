# Packaging and verification

The internal kit combines the offline Studio installation, its extension, verified Linux and unsigned Windows assets, the dependency inventory, engineering source and test evidence. Run the platform builders, then use `OWNVERO_INCLUDE_WINDOWS=1 OWNVERO_INCLUDE_LINUX=1 npm run package`, `node scripts/verify-package.mjs` and `python3 scripts/internal-kit.py` on the clean release commit. The kit builder checks the distribution manifest against the tracked RC3 [tested files](evidence/rc3/SHA256SUMS) and verifies the offline inventory. Rebuilding with different tools can change output bytes. Verify the new build and record its own evidence before packaging a changed distribution. Only include signed macOS media after Apple qualification. Never add customer files or credentials.

Ownvero 0.4.0-rc.3 packages the same browser bundle for web and Chromium. The Mac app has its own build. Use a clean source checkout and a dedicated build account. The Linux RC check used Node 24.22.3, npm 11.19.1, Info-ZIP zip and unzip. Review changes to the lockfile, runtime notices and generated assets before sharing binaries. Configure trusted release signing separately.

```sh
npm ci
npm test
npm run package
node scripts/verify-package.mjs
```

For a Linux build with the unsigned [Windows installer](windows.md), follow its native build and extraction checks, then run `OWNVERO_INCLUDE_WINDOWS=1 npm run package`. The Windows binary must have the same version and matching adjacent `.exe.sha256`. Verify a trusted external digest before executing any downloaded build. For the browser Studio package, see the [per-user offline installer and upgrade guide](install.md).

Build and verify the [native Mac disk image](macos.md) first if required. The offline MP4 encoder and its WebKit bridge ship in the app bundle. The packaging command refreshes the web build and Chromium staging directory but does not rebuild a native image. If an existing image is present under the expected name its digest is included. Check that it came from the intended source revision. Use an empty artifacts directory for web-only builds.

| Generated under artifacts | Contents |
|---|---|
| Ownvero-self-hosted.zip | Node service with publishing, reviews and the local speech adapter, prebuilt Studio, PostgreSQL driver, operator tools, CLI, SDK, MCP and runtime notices. Extract into a new private directory and use Node 22.22 or later to run `node server/index.mjs`. No npm install is needed. |
| Ownvero-Chromium.zip | Unpacked Manifest V3 distribution. Extract locally and use Load unpacked in Chromium developer mode. It registers a toolbar launcher and keeps local media in the extension profile. Back up projects before removing the extension. |
| extension/ | Unzipped Chromium test input, regenerated on each packaging run |
| Ownvero-runtime.cdx.json | [CycloneDX inventory from npm](https://docs.npmjs.com/cli/v10/commands/npm-sbom/) of production JavaScript dependencies, including the optional database driver. The browser bundle is a subset. |
| Ownvero-0.4.0-rc.3-linux-x64.tar.gz | Experimental Wayland recorder. [System dependencies and verification](linux.md). |
| Ownvero-0.4.0-rc.3-windows-x64-setup.exe | Optional unsigned Windows 11 x64 evaluation recorder. Cross-built and inspected on Linux only. |
| SHA256SUMS | SHA-256 digests for both archives, runtime inventory and included native packages |

Run `shasum -a 256 -c SHA256SUMS` inside the artifacts directory to check an unchanged distribution against a trusted checksum file. A hash alone cannot establish who published a file. Sign releases and distribute checksums over an authenticated channel. Do not publish an ad hoc signed build as a notarized application.

The verification script is intended for artifacts built from trusted source. It extracts the two archives outside the project, verifies the extracted file inventory, installs twice into an isolated home, checks the extension manifest and static assets, imports the bundled PostgreSQL driver and starts the packaged server with disposable loopback storage. It runs the packaged CLI with synthetic media, compares the downloaded bytes and checks that revocation prevents another request. Run browser, native MP4, database and [speech inference](transcription.md#verification) checks separately. The Windows archive-tool path and cross-platform byte reproducibility remain unverified.

## Running without network access

Install Node 22.22 or later before taking the machine offline. Extract the complete self-hosted ZIP into a new private directory, including its bundled `node_modules/postgres` folder. From that directory, run `node server/index.mjs` and open [Studio on loopback](http://127.0.0.1:4173/). The app serves the editor, audio worklet and sample videos locally. Open the Markdown guides in the extracted `docs` folder. Use local storage and SQLite for a single-machine installation. See [operations](operations.md) before granting anyone else access.

The archive includes the [storage and backup guide](object-storage.md), [deployment evidence](infrastructure-verification.md), [recording measurements](performance.md) and their linked data. Paths explicitly marked as source examples refer to the checkout. Use a separate source directory for tests, benchmarks and builds. Running `npm ci` in the extracted archive can remove the preinstalled driver.

## Upgrading an installation

Preserve the web origin and browser profile to retain the local library. Back up important editable projects separately. Stop the service and back up the catalogue and matching media before replacing the application. Extract the new self-hosted ZIP into a fresh directory. Set `DATA_DIR` to the absolute path of the existing data directory. Retain the database connection and operator configuration. Otherwise the default relative `data/` can create an empty catalogue in the extracted directory.

The service creates additional review tables on first startup. Existing version 1 projects, links and settings remain usable. Refresh open tabs to load the matching client. Check an existing protected link and the review dashboard before restoring traffic. Keep the previous distribution with its matching backup for rollback. Follow [operations](operations.md) for the full procedure.

The self-hosted ZIP contains the speech adapter and standalone transcription script. Supply a compatible CLI and model separately when enabling [local speech](transcription.md). The optional standalone conversion path can also use a separately installed FFmpeg. The portable archives contain no speech model, whisper.cpp binary or FFmpeg binary.

## Practice media

The self-hosted and extension builds ship three short generated WebM movies, WebP covers, library artwork and a 16-second Smart edit walkthrough. Builds copy the reviewed files from `public/`. To change the artwork in a development checkout with Playwright Chromium installed, run `node --experimental-strip-types scripts/lessons.mjs`. This replaces the three lesson movies, covers and `lens.webp` artwork.

To regenerate the walkthrough, build Studio first and run `node --experimental-strip-types scripts/walkthrough.mjs`. It opens a temporary loopback instance, captures the practice project in a fresh Chromium context and adds an illustrative pointer and generated audio. It replaces `public/walkthrough.webm`. Review the result and rebuild the packages to include it. Recording timing and encoded bytes vary between runs. No camera, screen, microphone or remote media is required.

## Dependency boundaries

- The browser build extracts complete licence text from React, React DOM and Scheduler (MIT) and Lucide React (ISC with MIT attribution for Feather-derived icons). These texts travel inside the bundled JavaScript and in both ZIP archives. The server archive separately includes the PostgreSQL driver's Unlicense.
- The runtime inventory covers npm runtime dependencies. It excludes Node itself, OS frameworks, developer tooling, container base images and separately supplied speech or conversion tools. Review those independently for a full distribution.
- The GIF writer follows the [GIF89a specification](https://www.w3.org/Graphics/GIF/spec-gif89a.txt) and uses locally implemented palette binning and LZW packing. A candidate library was excluded after its [quantizer source](https://github.com/mattdesl/gifenc/blob/27db5b982dba701ca440b55ea36fad3999040973/src/pnnquant2.js) pointed to [an upstream project with different current terms](https://github.com/mcychan/PnnQuant.js/blob/master/LICENSE). Historical rights were unclear. Run `TEST_GIF_BROWSER=1 node --test tests/gif.mjs` with Playwright Chromium installed to compare decoded pixels and timing against the quantized frames.
