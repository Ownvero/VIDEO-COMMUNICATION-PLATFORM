# Packaging and verification

Use a clean source checkout and a dedicated build account. The tested host used Node 22.23.4, npm 10.9.9, Info-ZIP zip and unzip. Review changes to the lockfile, runtime notices and generated assets before sharing binaries. Configure trusted release signing separately.

```sh
npm ci
npm test
npm run package
node scripts/verify-package.mjs
```

Build and verify the [native Mac disk image](macos.md) first if required. The packaging command refreshes the web build and Chromium staging directory but does not rebuild a native image. If an existing image is present under the expected name its digest is included. Check that it came from the intended source revision. Use an empty artifacts directory for web-only builds.

| Generated under artifacts | Contents |
|---|---|
| Ownvero-self-hosted.zip | Node service, prebuilt web assets, optional PostgreSQL driver, operator tools, CLI, SDK, MCP and runtime notices. Extract into a new private directory and run `node server/index.mjs`. No package installation is needed. |
| Ownvero-Chromium.zip | Unpacked Manifest V3 distribution. Extract locally and use Load unpacked in Chromium developer mode. It registers a toolbar launcher and keeps local media in the extension profile. Back up projects before removing the extension. |
| extension/ | Unzipped Chromium test input, regenerated on each packaging run |
| Ownvero-runtime.cdx.json | [CycloneDX inventory from npm](https://docs.npmjs.com/cli/v10/commands/npm-sbom/) of production JavaScript dependencies, including the optional database driver. The browser bundle is a subset. |
| SHA256SUMS | SHA-256 digests for the two archives, runtime inventory and optional Ownvero-macOS-universal.dmg |

Run `shasum -a 256 -c SHA256SUMS` inside the artifacts directory to check an unchanged distribution against a trusted checksum file. A hash alone cannot establish who published a file. Sign releases and distribute checksums over an authenticated channel. Do not publish an ad hoc signed build as a notarized application.

The verification script is intended for artifacts built from trusted source. It extracts the two archives outside the project, checks the extension manifest and static assets, imports the bundled PostgreSQL driver and starts the packaged server with disposable loopback storage. It runs the packaged CLI with synthetic media, compares the downloaded bytes and checks that revocation prevents another request. Run the browser and native suites separately. The Windows archive-tool path and cross-platform byte reproducibility remain unverified.

## Practice media

The self-hosted and extension builds ship three short generated WebM movies, WebP covers and the library artwork. Builds copy the reviewed files from `public/`. To change the artwork in a development checkout with Playwright Chromium installed, run `node --experimental-strip-types scripts/lessons.mjs`. This replaces those assets. Recording timing and encoded bytes vary between runs. No camera, screen, microphone or remote media is required.

## Dependency boundaries

- The browser build extracts complete licence text from React, React DOM and Scheduler (MIT) and Lucide React (ISC with MIT attribution for Feather-derived icons). These texts travel inside the bundled JavaScript and in both ZIP archives. The server archive separately includes the PostgreSQL driver's Unlicense.
- The runtime inventory covers npm runtime dependencies. It excludes Node itself, OS frameworks, developer tooling, container base images and separately supplied speech or conversion tools. Review those independently for a full distribution.
- The GIF writer follows the [GIF89a specification](https://www.w3.org/Graphics/GIF/spec-gif89a.txt) and uses locally implemented palette binning and LZW packing. A candidate library was excluded after its [quantizer source](https://github.com/mattdesl/gifenc/blob/27db5b982dba701ca440b55ea36fad3999040973/src/pnnquant2.js) pointed to [an upstream project with different current terms](https://github.com/mcychan/PnnQuant.js/blob/master/LICENSE). Historical rights were unclear. Run `TEST_GIF_BROWSER=1 node --test tests/gif.mjs` with Playwright Chromium installed to compare decoded pixels and timing against the quantized frames.
