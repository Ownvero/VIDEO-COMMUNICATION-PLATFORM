# Design and data flow

## Client boundaries

The native Mac app uses SwiftUI, AppKit, ScreenCaptureKit and AVFoundation. The Mac compiler available for this build supports both CPU targets. Swift gives direct access to the system picker, recording output delegate and menu bar. The [decision register](references.md) describes the Tauri evaluation. A cross-platform shell would still need native capture adapters, codec qualification and permissions on every platform.

The web app and MV3 extension use one React and TypeScript program. esbuild emits local JS and CSS, including runtime notices. CSS custom properties define theme tokens. The service worker caches a versioned allowlist of static files. It includes three original practice movies and posters. It bypasses APIs, reviews and all personal media. The native Mac target compiles the same editor for a restricted offline WebKit view with its own library storage and export capabilities. The extension service worker opens a tab and requires no broad site permissions. No remote scripts or analytics libraries run in the client.

## Capture and recovery

A button gesture invokes the browser picker before any asynchronous countdown. The recorder opens only the inputs selected. Shared audio can be absent. The default path passes the chosen video through, compositing the webcam only when requested. Web Audio mixes audio into one track. With [framing](recording.md) enabled the recorder draws the crop, fixed opaque masks and live ink into the main picture before encoding. A separate camera is outside that masking path. With separate tracks enabled, each input has its own recorder and journal. The recorder waits for every final event and storage write. One failed channel can leave independently recoverable fragments.

Every nonempty fragment appends to an IndexedDB key composed of source ID and sequence number in the same transaction as its pending descriptor. Web Locks mark active takes, including paused ones. On startup the library can offer an abandoned take for decoding or a raw fragment download. Recovery cannot reconstruct media that never reached storage. A truncated container can be unreadable. Finalization decodes the saved bytes and commits the project while removing journal entries. Browser quota estimates protect against some low-space cases. They cannot reserve disk space.

Native pause finalizes an MP4 part. The Swift joiner tests staged output before promoting it. See [Mac storage](macos.md) for the consequences of interruption inside a part.

## Editing, export and privacy

The [typed schema](../src/contracts.ts) stores half-open clip ranges in seconds. Clips refer to immutable local sources. Timeline edits move caption intersections with retained clips. Zoom keys stay on the source clock and use smooth interpolation. Masks move with the transformed source. A shared draw function composites source, linked camera, opaque masks, titles and burned captions for preview, screenshots and video rendering. Rendered masks replace pixels. They do not scrub sound, hidden originals, notes or separate subtitle text. The media browser can display unmasked source thumbnails. Check recordings before publishing.

A [timeline strip](../src/timeline.tsx) samples up to twelve frames per primary source using its own video element and the existing object URL. Short inputs under 50 MiB and up to five minutes can display an audio envelope. A trim commits once on pointer release. Each save updates the project and bounded undo history in one browser transaction. The library stores folder names under a reserved key in the existing history store. This retains version 1 IndexedDB and does not rewrite old media.

Preview uses the playing element's clock. Linked tracks are started together and corrected for large differences. This is a best-effort browser transport. Video export uses a separate decoded deck, a canvas stream and a Web Audio destination. The encoder pauses between clips. Backgrounding the tab cancels rendering to avoid silently encoding a throttled preview. This path is real-time and frame boundaries can vary. Unchanged supported files take a direct path. A bounded WebM header update can add duration without altering encoded frames. The editable archive always holds the original bytes.

The audio analyser rejects large sources before decoding. WAV is PCM16 stereo at 44.1 kHz and limited to ten minutes. GIF is capped at 30 seconds, 10 fps and 360 pixels of height. Video output is browser-dependent and targets 30 fps for edited renders. Exports accumulate encoded blobs before download. Memory and storage are practical limits. Archive imports are untrusted. Validate the format, reassign IDs and probe media in the browser. There is no server-side transcoder.

## Publishing and review

The client renders before it sends an edited video. It posts settings, keeps the exact output blob and upload ID in IndexedDB and sends chunks of up to 4 MiB. Retry reads the server's committed cursor. When connectivity drops during a pending upload, the open dialog waits for connection or cancellation. On reopening, the user explicitly chooses whether to resume. The client blocks publishing an older pending snapshot after a project change. Never assume a lost HTTP response means the server failed to finalize. Check Shared links.

The same-origin Node process serves the shell, protected review API and range requests. It validates uploads and requests, enforces link expiry and revocation, and limits publisher operations by workspace and role. SQLite is the local default. A dedicated PostgreSQL database is optional. Live bytes are filesystem-backed. The S3 adapter handles encrypted snapshots. Each deployment currently supports one publishing process. The [operator guide](operations.md) records trust boundaries, quota, retention, backup, proxy and upgrade requirements.

The viewer uses the unlisted token, plus a short-lived grant when a password is required. Anonymous opens measure requests for viewer metadata. Revision-checked settings let owners edit chapter boundaries, descriptive text, downloads and discussion access without replacing the media or link. Reactions use a link-specific cookie and count browser choices. Display names are self-reported. Removing the download button cannot prevent a viewer retaining a copy. Public exposure, identity federation and long-term hosting require separate operational review.

## Local intelligence

No content is sent to model providers. Caption import, excerpt search, times, silence analysis, draft generation and simple pattern masking work locally. Drafts select text and may misclassify a sentence. They remain editable in private notes. The speech command runs user-supplied local executables and a model. Inspect their provenance and licence. Integration handoffs are drafts. See [developer permissions](developer.md) for agent boundaries.
