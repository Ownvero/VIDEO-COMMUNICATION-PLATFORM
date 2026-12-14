# Ownvero for macOS

The 0.4.0-rc.2 source targets macOS 15 or later (bundle version 0.4.0, build 4). The recorder and embedded Studio work locally by design. The most recent tested universal application was **0.3.0**, signed ad hoc on Apple Silicon. The new source requires an Apple SDK build and execution on both Apple Silicon and Intel. No new Mac binary, trusted signature or notarization was produced in this Linux session.

## Install or build

For a locally built disk image, mount `artifacts/Ownvero-macOS-universal.dmg` and drag Ownvero into Applications. Gatekeeper can block downloaded evaluation builds. Build from reviewed source on your own Mac when a trusted signed installer is unavailable.

Install Apple command line tools with a macOS 15 or newer SDK and Node.js 22. From the repository root, install the locked dependencies and run the following checks. Node and npm are needed only to build the bundled editor.

```sh
npm ci
native/macos/test.sh
native/macos/visual.sh
native/macos/editor-test.sh
native/macos/build.sh
```

The build script bundles Studio and its third-party notices into the app, compiles each CPU architecture with Swift, combines them with `lipo`, creates an application bundle, checks its signature, builds the DMG and verifies the disk image. Its temporary staging location appears in the console. The script uses temporary storage outside cloud-synced Documents folders to keep Finder metadata out of the app signature. If the selected command line tools contain two copies of the SwiftBridging module declaration, `swiftc.sh` masks the duplicate for that compiler process using a local virtual filesystem overlay. It makes no changes to the system toolchain.

For an optional in-place Installer package, use `BUILD_PKG=1 native/macos/build.sh`. The script also builds `artifacts/Ownvero-macOS-universal.pkg` for `/Applications`, lists the payload and checks for the universal executable. This path requires testing on macOS. Before upgrading, close the app, retain the previous app and export important projects. Back up the entire Recordings folder, including hidden journals. Install the verified package through macOS Installer. For rollback restore the previous application and matching backup. Resolve unfinished recordings before returning to 0.3.0, which cannot interpret the new journals.

## Record, review and edit

To start from an existing MP4 choose **Import** or press ⌘O. Pick a self-contained local movie up to 1 GiB. **Import & Edit** validates the file, copies it to the local library and opens Studio. The source file stays in place. Import needs no microphone or screen access.

To create a new recording, follow these steps.

1. Select Display, Window or App. Ask everyone involved for consent before recording. Close sensitive content first, especially when recording a full display.
2. Enable the default microphone or system audio if needed. Both start off. When microphone access is declined, allow it in System Settings under Privacy & Security or disable that option. System audio can include other applications. Use headphones to avoid feedback.
3. Set the maximum resolution and frame rate. Capture options control the pointer, click indicators, a three-second countdown, periodic recording parts and whether the recorder hides during capture.
4. Click Record and choose a source in the macOS picker. Cancel in the picker or during countdown to leave without starting the stream.
5. Use the menu bar timer to pause, resume or stop. Pausing detaches the recording output. The system stream stays active and the macOS indicator remains visible until stop. Closing the window also leaves capture running. Stop explicitly to end it.
6. After saving, the library opens automatically. Select a thumbnail to play its MP4. Search by date or name. Use the menu next to a recording to rename it, save a copy or reveal it in Finder.
7. Choose **Edit in Studio**. The first open copies the recording into local editor storage. Later opens resume the saved project. Split the timeline, adjust framing, add captions or mask details. Wait for **Saved locally** before closing the window.
8. Choose **Export** and then **MP4**. Leave Studio open and choose a destination when the save panel appears. Cancel export to discard the unfinished render. You can also export GIF, WAV or captions when available.

**Editable project** saves an `.ownvero` archive with all source files, including areas you hid or trimmed. Keep archives private. For a wider audience, share a reviewed rendered movie and check its audio and captions separately.

Studio in the Mac app works offline. To publish through a separate installation of the web app, import the export there and publish explicitly. Dragging a native thumbnail directly into the web library imports the original MP4.

While the app is active, use ⌘R to record, ⇧⌘P to pause or resume, ⌘. to stop, and ⌘L to switch between Library and Recorder when idle. These are app shortcuts. Global background control uses the menu bar.

## Local MP4 export

- An unedited MP4 downloads directly with its original bytes and timing.
- An edited movie renders at 24 fps up to 1920 × 1080 or 1080 × 1920, with even dimensions. Audio, when present, is a stereo AAC mix at 48 kHz. The encoder applies volume and optional linear fades across the full edited timeline. Rendering time depends on the Mac, source codec and image complexity.
- Use up to five minutes of timeline, 500 clips, 24 distinct source files and 1 GiB of source media used by the timeline. The source limit includes the complete files behind trimmed clips. Keep additional disk space available for temporary media and the finished movie.
- Supported inputs depend on the system decoders. Prefer H.264 MP4. Additional media in Studio can include compatible MOV video and MP3, M4A or WAV audio. WebM and independent camera tracks require the web editor. For unsupported sources or larger projects, export the editable project, import it into Ownvero Studio in Chrome or Edge and render there.

## Local data and recovery

`~/Library/Application Support/Ownvero/Recordings/` holds a SQLite catalogue and per-recording UUID directories. These files are ordinary local media. The app does not encrypt files separately. Keep the home directory protected. Quit the app before backing up or restoring the complete folder.

Display names stay in SQLite. Renaming a library item leaves its underlying file path and any existing Studio project title intact. The editor stores its copy, additional imported media and edits in app-specific WebKit IndexedDB on this Mac. The recording folder backup alone excludes these edits. Export important projects before clearing app data or changing machines. Allow room for the original, a second copy, and any exports. WebKit storage quotas or eviction can affect drafts. There is no draft cleanup button yet.

The recorder writes an unfinished catalogue entry before attaching an output. An atomic `.parts.json` sidecar records the expected file count and whether audio was requested. Each pause closes a numbered MP4. **Capture options → Save two-minute parts** also closes and opens a file about every two minutes of recorded media. This setting starts off. Switching outputs can leave gaps in picture and sound. Continuous recording avoids those deliberate switches. A crash before any part closes can cost the entire recording.

Stop waits for stream completion and the final output callback. Startup retries interrupted recordings under an exclusive process lock. Complete recovery requires consecutive regular files starting from part zero. The app checks the expected count when the journal is present, a decodable frame and a positive-duration audio track when audio was requested. A track alone cannot prove audible sound. Older folders have no journal, so a missing final part cannot be inferred from their filenames alone. A single valid part moves directly into place. For multiple parts, AVFoundation exports to staging and checks duration and audio track count before promotion.

If the last file is damaged or missing, select **Recording actions → Save playable beginning** on an unfinished library item. Choose a new MP4 path outside the recording folder. This action copies the playable parts through the first gap or unreadable file. It can preserve video even when a requested audio track is missing. It keeps the original parts and leaves the unfinished entry available for inspection. Review the result before sharing. **Recover** still retries the full join.

The recorder checks free space at start, resume and approximately once per second while recording. It reserves 512 MiB plus the estimated extra space needed to join multiple parts. A sudden write by another process can still exhaust the volume. If an export fails, free up storage and retry Recover.

## Engineering decisions

Apple's [system sharing picker](https://developer.apple.com/documentation/screencapturekit/sccontentsharingpicker) provides the explicit source selection. [ScreenCaptureKit](https://developer.apple.com/documentation/screencapturekit/capturing-screen-content-in-macos) and [SCRecordingOutput](https://developer.apple.com/documentation/screencapturekit/screcordingoutput) provide stream configuration, H.264 MP4 writing, system audio and microphone requests. Swift and AppKit give direct access to platform permissions, delegate ordering and menu bar lifecycle. The recorder uses no bundled FFmpeg or third-party codec. An embedded WebKit view runs the shared Studio editor with sharing disabled. A private scheme handler reads signed application assets and passes the selected recording in 2 MiB chunks. It accepts neither arbitrary paths nor remote URLs. The editor opens no local server. A content security policy confines network requests to bundled assets and local data. The build selects native playback and export behaviour with an explicit compile-time flag. WebKit can signal that a seek completed before the frame can be drawn, so the native bundle allows bounded time for frame delivery.

Output fits the chosen 16:9 envelope, including portrait orientation, without upscaling. Dimensions round down to even pixels. The chosen frame rate is a maximum. Hardware capability, actual source changes and system load affect the result. The application has no independent camera track or audio-track editor. Use the browser recorder for camera modes.

## How edited movies are produced

The signed Studio page sends an export plan and the media behind its timeline through a window-specific WebKit message handler. Only the main frame can invoke it. The bridge accepts bounded byte packets, clip identifiers and timestamps. Source and result files cross the bridge in chunks of at most 1 MiB. Only one command can be in flight. Each job uses a private temporary directory. Finishing, cancelling or closing the window releases that job. An abrupt process termination may leave temporary files until the system reclaims them.

AVFoundation decodes each requested source frame at the timeline time. The local bridge transfers that frame as a high-quality JPEG. Studio draws it with the same framing, focus, masks, text and captions used in preview. The finished canvas returns as PNG. Swift checks the dimensions before copying the image to a BGRA pixel buffer. AVAssetWriter encodes H.264 at explicit presentation times. AVAssetReader reads the matching clips from an audio composition, applies the gain and fades and supplies PCM samples to the same writer. The render uses neither a live screen capture nor a timer-driven recording of the editor.

Before returning a movie, Swift checks duration, frame dimensions, audio timing where applicable, frame count and every video presentation timestamp. It compares decoded thumbnails at the start, midpoint and final frame with the rendered canvas. The output remains unavailable if these checks fail. These checks do not replace reviewing every mask or checking the audio before publishing.

## Verification and release gates

### This candidate

On 14 December 2026, Linux Swift 6.2.3 compiled and ran `native/macos/test-parts.sh` using copies of the native MP4 fixture. It passed the journal, ordering, missing tail and middle, audio intent, symlink, malformed metadata, legacy layout and original-byte checks. All Swift files passed syntax parsing, the shell scripts passed Bash syntax checks, the property list parsed and the shared Studio assets bundled with esbuild. No Apple SDK was available. These checks do not exercise AVFoundation, the UI, ScreenCaptureKit, signing, the DMG or the optional package. Run the full commands above on a Mac. Test a stop during a file switch and measure audio and video gaps across switches. Interrupt the last part, verify the saved prefix independently and confirm the damaged original remains intact.

### Earlier 0.3.0 evidence

On Apple Silicon macOS 27.2.1 with Swift 6.2.3, the media tests generated two one-second H.264 and AAC MP4 files, reopened the catalogue and joined them with the app's recovery path. Decoded red and blue frames appeared in order. The measured video and audio durations were both 2.0 seconds. Tests also checked naming and title validation, byte identity for a single part, handling of a corrupt second part, an exclusive lock, sizing and free-space boundaries. The [native fixture](../tests/native-fixture.md) describes how to reproduce this media.

The editor integration test uses generated media and an isolated WebKit store. It checks restricted URL handling, invalid and out-of-sequence packets, red and blue preview pixels after scrubbing, splitting, autosave, reload, byte identity for the unedited download and editable project export. It reorders the two scenes, adds an opaque mask, sets volume to 60% and applies a 0.35-second fade at each end. The test reopens the resulting MP4 independently, verifies the cut and mask in decoded frames, and checks the order and amplitudes of the two tones. Both tracks measured 2.0 seconds with 96,000 audio samples per channel. Another test imports a generated silent 1080p movie, cancels an export and verifies the retried movie has the expected dimensions, duration and no audio track.

The universal evaluation disk image passed checksum verification. After mounting it read-only, the app passed strict code signature verification, its property list parsed successfully and the executable reported both x86_64 and arm64 slices. These checks do not establish a trusted distribution signature.

The visual test renders only the app's own SwiftUI views using generated files in a temporary directory. It writes recorder, capture options and library images to `native/macos/.build/`. It never opens a screen or audio source. Five-minute renders under memory pressure, broad codec compatibility, real-time capture, microphone permission, selection and cancellation, pausing and resuming, interruption by a device, two-hour stability, drift, dropped frames, actual disk exhaustion, VoiceOver and Intel operation remain release gates. Run the following checks on both CPU families using a dedicated test display and consented audio.

- Decline microphone permission, cancel the source picker and cancel the countdown separately. Confirm no media or unfinished entries remain.
- Verify each source mode limits visible content appropriately. Play audio in another app to determine the actual audio scope for each picker mode.
- Pause during a unique visual and audio marker, resume and stop. Check the saved timestamps, absence of paused markers, playback and browser import.
- Interrupt a disposable recording after a pause. Restart, inspect recovered files and verify that failed joins preserve completed parts.
- Record a timestamped moving target with simultaneous audio pulses. Measure startup, dropped frames, CPU, memory, drift at 60 minutes, and continuity over two hours for each supported preset.

## Signing for release

Use an approved Developer ID Application identity with a secure timestamp and hardened runtime. For the optional package also set `BUILD_PKG=1` and supply a distinct Developer ID Installer identity through `INSTALLER_IDENTITY`. Check the package signature with `pkgutil --check-signature`. Submit, staple and validate the package separately using its path in the commands below. Follow Apple's [notarization guidance](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution). The following commands require administrator-provisioned signing credentials. Submitting the DMG sends the software to Apple. Only do this when authorized.

```sh
SIGN_IDENTITY='Developer ID Application: YOUR ORGANIZATION (TEAMID)' native/macos/build.sh
dmg=artifacts/Ownvero-macOS-universal.dmg
xcrun notarytool submit "$dmg" --keychain-profile OWNVERO_NOTARY --wait
```

After acceptance and review of the notary log, staple the ticket, verify the result and generate the final checksum. Test installation and launch on a clean Mac.

```sh
xcrun stapler staple "$dmg"
xcrun stapler validate "$dmg"
hdiutil verify "$dmg"
shasum -a 256 "$dmg"
```
