# Ownvero for macOS

This is a local recorder for macOS 15 and later. It runs without a browser, user account or network connection. The universal application contains Apple Silicon and Intel code. Intel execution and live capture still need device testing. This build has an ad hoc signature for local evaluation. It has no Developer ID signature or Apple notarization.

## Install or build

For a locally built disk image, mount `artifacts/Ownvero-macOS-universal.dmg` and drag Ownvero into Applications. Gatekeeper can block downloaded evaluation builds. Build from reviewed source on your own Mac when a trusted signed installer is unavailable.

With Apple command line tools and a macOS 15 or newer SDK, run from the repository root. These scripts use system tools exclusively.

```sh
native/macos/test.sh
native/macos/visual.sh
native/macos/build.sh
```

The build script compiles each CPU architecture with Swift, combines them with `lipo`, creates an application bundle, checks its signature, builds the DMG and verifies the disk image. Its temporary staging location appears in the console. The script uses temporary storage outside cloud-synced Documents folders to keep Finder metadata out of the app signature. If the selected command line tools contain two copies of the SwiftBridging module declaration, `swiftc.sh` masks the duplicate for that compiler process using a local virtual filesystem overlay. It makes no changes to the system toolchain.

## Record, review and edit

1. Select Display, Window or App. Ask everyone involved for consent before recording. Close sensitive content first, especially when recording a full display.
2. Enable the default microphone or system audio if needed. Both start off. When microphone access is declined, allow it in System Settings under Privacy & Security or disable that option. System audio can include other applications. Use headphones to avoid feedback.
3. Set the maximum resolution and frame rate. Capture options control the pointer, click indicators, a three-second countdown and whether the recorder hides during capture.
4. Click Record and choose a source in the macOS picker. Cancel in the picker or during countdown to leave without starting the stream.
5. Use the menu bar timer to pause, resume or stop. Pausing detaches the recording output. The system stream stays active and the macOS indicator remains visible until stop. Closing the window also leaves capture running. Stop explicitly to end it.
6. In Library, play the MP4, show its location in Finder, or save a copy. Drag a finished recording into Ownvero Studio's browser library to edit it. Import creates a separate local browser copy. Only publish when you intend to share.

While the app is active, use ⌘R to record, ⇧⌘P to pause or resume, ⌘. to stop, and ⌘L to switch between Library and Recorder when idle. These are app shortcuts. Global background control uses the menu bar.

## Local data and recovery

`~/Library/Application Support/Ownvero/Recordings/` holds a SQLite catalogue and per-recording UUID directories. These files are ordinary local media. The app does not encrypt files separately. Keep the home directory protected. Quit the app before backing up or restoring the complete folder.

The recorder writes an unfinished catalogue entry before attaching an output. Each pause closes a numbered MP4 part. Stop waits for stream completion and the final output callback. A single valid part moves directly into place. For multiple parts, AVFoundation assembles a passthrough composition into a staging file. A readable video frame, duration tolerance and audio track count are checked before the file is promoted and the joined source parts removed.

Startup attempts to recover unfinished entries under an exclusive process lock. A part interrupted before the MP4 container was finalized may be unreadable. If recovery fails, open the folder in Finder and copy playable parts before attempting repair. Recover retries the complete join. The app keeps existing parts on validation failure. It does not periodically close parts during uninterrupted capture, so a crash before the first pause can still cost the entire take.

The recorder checks free space at start, resume and approximately once per second while recording. It reserves 512 MiB plus the estimated extra space needed to join multiple parts. A sudden write by another process can still exhaust the volume. If an export fails, free up storage and retry Recover.

## Engineering decisions

Apple's [system sharing picker](https://developer.apple.com/documentation/screencapturekit/sccontentsharingpicker) provides the explicit source selection. [ScreenCaptureKit](https://developer.apple.com/documentation/screencapturekit/capturing-screen-content-in-macos) and [SCRecordingOutput](https://developer.apple.com/documentation/screencapturekit/screcordingoutput) provide stream configuration, H.264 MP4 writing, system audio and microphone requests. Swift and AppKit give direct access to platform permissions, delegate ordering and menu bar lifecycle. The native app has no bundled FFmpeg, third-party codec or browser shell.

Output fits the chosen 16:9 envelope, including portrait orientation, without upscaling. Dimensions round down to even pixels. The chosen frame rate is a maximum. Hardware capability, actual source changes and system load affect the result. The application has no independent camera track or audio-track editor. Use the browser recorder for camera modes.

## Verification and release gates

On Apple Silicon macOS 27.2.1 with Swift 6.2.3, the media tests generated two one-second H.264 and AAC MP4 files, reopened the catalogue and joined them with the app's recovery path. Decoded red and blue frames appeared in order. The measured video and audio durations were both 2.0 seconds. Tests also checked byte identity for a single part, handling of a corrupt second part, an exclusive lock, sizing and free-space boundaries. The [native fixture](../tests/native-fixture.md) describes how to reproduce this media.

The universal evaluation disk image passed checksum verification. After mounting it read-only, the app passed strict code signature verification, its property list parsed successfully and the executable reported both x86_64 and arm64 slices. These checks do not establish a trusted distribution signature.

The visual test renders only the app's own SwiftUI views using generated files in a temporary directory. It writes recorder, capture options and library images to `native/macos/.build/`. It never opens a screen or audio source. Real-time capture, microphone permission, selection and cancellation, pausing and resuming, interruption by a device, two-hour stability, drift, dropped frames, actual disk exhaustion, VoiceOver and Intel operation remain release gates. Run the following checks on both CPU families using a dedicated test display and consented audio.

- Decline microphone permission, cancel the source picker and cancel the countdown separately. Confirm no media or unfinished entries remain.
- Verify each source mode limits visible content appropriately. Play audio in another app to determine the actual audio scope for each picker mode.
- Pause during a unique visual and audio marker, resume and stop. Check the saved timestamps, absence of paused markers, playback and browser import.
- Interrupt a disposable recording after a pause. Restart, inspect recovered files and verify that failed joins preserve completed parts.
- Record a timestamped moving target with simultaneous audio pulses. Measure startup, dropped frames, CPU, memory, drift at 60 minutes, and continuity over two hours for each supported preset.

## Signing for release

Use an approved Developer ID Application identity with a secure timestamp and hardened runtime. Follow Apple's [notarization guidance](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution). The following commands require administrator-provisioned signing credentials. Submitting the DMG sends the software to Apple. Only do this when authorized.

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
