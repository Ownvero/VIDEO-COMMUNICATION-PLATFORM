# Design and data flow

## Client boundaries

The native Mac app uses SwiftUI, AppKit, ScreenCaptureKit and AVFoundation. The Mac compiler available for this build supports both CPU targets. Swift gives direct access to the system picker, recording output delegate and menu bar. The [decision register](references.md) describes the Tauri evaluation. A cross-platform shell would still need native capture adapters, codec qualification and permissions on every platform.

The web app and MV3 extension use one React and TypeScript program. esbuild emits local JS and CSS, including runtime notices. CSS custom properties define theme tokens. The service worker caches a versioned allowlist of static files. It includes three original practice movies, their posters and a recorded Studio walkthrough. It bypasses APIs, reviews and all personal media. The native Mac target compiles the same editor for a restricted offline WebKit view with its own library storage and export capabilities. The extension service worker opens a tab and requires no broad site permissions. The client loads no remote scripts or analytics libraries.

## Capture and recovery

A button gesture invokes the browser picker before any asynchronous countdown. The recorder opens only the inputs selected. Shared audio can be absent. The default path passes the chosen video through, compositing the webcam only when requested. Web Audio mixes audio into one track. With [framing](recording.md) enabled the recorder draws the crop, fixed opaque masks and live ink into the main picture before encoding. A separate camera is outside that masking path. With separate tracks enabled, each input has its own recorder and journal. The recorder waits for every final event and storage write. One failed channel can leave independently recoverable fragments.

Every nonempty fragment appends to an IndexedDB key composed of source ID and sequence number in the same transaction as its pending descriptor. Web Locks mark active takes, including paused ones. On startup the library can offer an abandoned take for decoding or a raw fragment download. Recovery cannot reconstruct media that never reached storage. A truncated container can be unreadable. Finalization decodes the saved bytes and commits the project while removing journal entries. Browser quota estimates protect against some low-space cases. They cannot reserve disk space.

Native pause finalizes an MP4 part. The Swift joiner tests staged output before promoting it. See [Mac storage](macos.md) for the consequences of interruption inside a part.

## Editing, export and privacy

The [typed schema](../src/contracts.ts) stores half-open clip ranges in seconds. Clips refer to immutable local sources. Timeline edits move caption intersections with retained clips. Zoom keys stay on the source clock and use smooth interpolation. Masks move with the transformed source. A shared draw function composites source, linked camera, opaque masks, titles and burned captions for preview, screenshots and video rendering. Rendered masks replace pixels. They do not scrub sound, hidden originals, notes or separate subtitle text. The media browser can display unmasked source thumbnails. Check recordings before publishing.

A [timeline strip](../src/timeline.tsx) samples up to twelve frames per primary source using its own video element and the existing object URL. Short inputs under 50 MiB and up to five minutes can display an audio envelope. A trim commits once on pointer release. Each save updates the project and bounded undo history in one browser transaction. The library stores folder names under a reserved key in the existing history store. This retains version 1 IndexedDB and does not rewrite old media.

Preview uses the playing element's clock. Linked tracks are started together and corrected for large differences. This is a best-effort browser transport. Browser video export uses a separate decoded deck, a canvas stream and a Web Audio destination. The encoder pauses between clips. Backgrounding the tab cancels rendering to avoid silently encoding a throttled preview. This path is real-time and frame boundaries can vary. Unchanged supported files take a direct path. A bounded WebM header update can add duration without altering encoded frames. The editable archive always holds the original bytes.

The Mac editor uses an [offline MP4 path](macos.md#local-mp4-export). A [WebKit bridge](../src/nativeExport.ts) transfers the export plan and source bytes to [AVFoundation](../native/macos/MovieEncoder.swift). Swift decodes the requested frame for each timeline position. Studio composites it and returns the image to the native H.264 writer. Audio uses the same clip order, gain and fades. Swift checks the result before returning the file. This route requires no publishing server.

The audio analyser rejects large sources before decoding. WAV is PCM16 stereo at 44.1 kHz and limited to ten minutes. GIF is capped at 30 seconds, 10 fps and 360 pixels of height. Edited browser video targets 30 fps where supported. Exports accumulate encoded blobs before download. Memory and storage are practical limits. Archive imports are untrusted. Validate the format, reassign IDs and probe media in the browser. There is no server-side transcoder.

## Smart edit and guides

[Smart edit](../src/analyze.ts) samples at most 180 frames at 144 × 88 pixels. It compares adjacent samples within each clip for scene changes and regions of movement. Quiet intervals come from decoded audio where available. [Selection rules](../src/smart.ts) keep proposed pause cuts away from captions and chapter points. Short events can be missed. Compare the suggested cuts, focus moves, chapter titles and canvas changes with the original. Apply selected proposals in one undoable edit.

The [guide editor](../src/guide.tsx) stores steps with the project chapters. It samples the rendered timeline for stills and can mark a spot in each image. Check the selected pictures and step text before exporting a standalone HTML guide or text-only Markdown. Timeline cuts remap or remove chapter points along with the retained media. Review the resulting stills after changes.

## Publishing and review

The client renders before it sends an edited video. It posts settings, keeps the exact output blob and upload ID in IndexedDB and sends chunks of up to 4 MiB. Retry reads the server's committed cursor. When connectivity drops during a pending upload, the open dialog waits for connection or cancellation. On reopening, the user explicitly chooses whether to resume. The client blocks publishing an older pending snapshot after a project change. Never assume a lost HTTP response means the server failed to finalize. Check Shared links.

The same-origin Node process serves the shell, protected review API and range requests. It validates uploads and requests, enforces link expiry and revocation, and limits publisher operations by workspace and role. SQLite is the local default. A dedicated PostgreSQL database is optional. Live bytes are filesystem-backed by default. An optional [S3-compatible backend](object-storage.md#live-media-in-s3-compatible-storage) assembles multipart objects from the same resumable chunks and proxies ranged reads, so bucket credentials and object URLs never reach viewers. The S3 adapter also handles encrypted snapshots. Each deployment currently supports one publishing process. The [operator guide](operations.md) records trust boundaries, quota, retention, backup, proxy and upgrade requirements.

An opt-in recorder setting sends journaled fragments to [private staging](api.md#staging-while-recording) while capture continues. The queue position is stored beside the fragments in IndexedDB and resumes after network loss or reload. No route serves staged bytes. After stop, the server compares a block digest with the local journal. An explicit publication copies the final container, with its rewritten header, into an ordinary upload that still requires completion. Discarding the take deletes the staging.

The viewer uses the unlisted token, plus a short-lived grant when a password is required. Anonymous opens measure requests for viewer metadata. Revision-checked settings let owners edit chapter boundaries, descriptive text, downloads and discussion access without replacing the media or link. Reactions use a link-specific cookie and count browser choices. Display names are self-reported. Removing the download button cannot prevent a viewer retaining a copy. Public exposure, identity federation and long-term hosting require separate operational review.

Publishers choose whether to include chapter titles and times. Instructions, picture choices and guide pins stay in the project. A viewer can pin a discussion to a timestamp and a point inside the video image. [Review requests](api.md#review-rounds) accept one timed approval or change request per round. The first accepted response increments the link revision. The latest answer is visible to viewers. Prior rounds are available to the managing publisher or workspace owner. Neither a guest name nor a response proves identity.

Version 0.3.0 keeps catalogue version 1. On startup, SQLite and PostgreSQL add related tables for upload fingerprints, earlier rounds, comment pins, object storage parts and staging. Existing links retain their settings. A link without a request has no active round. Revoking a link or deleting it under the retention policy also removes these records. See [upgrade guidance](operations.md) before changing versions.

## Local intelligence

Studio uses no remote model provider. Caption import, transcript search, silence analysis, draft generation and simple pattern masking work locally. Drafts select text and may misclassify a sentence. They remain editable in private notes.

[Generate captions](transcription.md) sends the edited audio mix to the explicitly configured loopback server. It runs a user-supplied whisper.cpp executable with either a model path or a model the person chose to download. [Downloads](../server/models.mjs) come from a fixed list and are pinned by size and SHA-256. The server returns timed text with a mean token probability per cue and removes temporary audio on normal completion. The browser marks uncertain cues for correction and applies the draft only on confirmation. Stored captions keep only text and timing. A separate command handles local files. Check the provenance and licence of any executable or model you supply. Integration handoffs are drafts. See [developer permissions](developer.md) for agent boundaries.

## Frame-by-frame browser export

For compatible short edits, [the precise exporter](../src/precise.ts) paints each timeline position on the same canvas path as the preview. The [WebCodecs API](https://www.w3.org/TR/webcodecs/) supplies H.264 and AAC encoders. An isolated encoded and decoded impulse measures the local AAC delay. Only the edited sound mix enters the movie. If mixing fails, omitting audio requires explicit confirmation. The encoder rejects out-of-order frames or a changing video configuration. A cancelled job closes the codecs and releases the loaded sources.

The [MP4 writer](../src/movie.ts) puts the sample index ahead of interleaved data, with 44,100 ticks per second and 1,470 ticks per video frame. It writes the final partial frame and an audio edit list for encoder delay and padding. This path uses a bounded in-memory export and supports baseline AVC without frame reordering. See [the export limits](studio.md#choose-an-export), [sample table checks](../tests/movie.mjs) and [browser decoding test](../tests/e2e/precise.spec.mjs).
