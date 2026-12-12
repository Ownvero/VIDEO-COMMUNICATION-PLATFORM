# Platform coverage and remaining release work

Reviewed 12 December 2026. The Mac library opens recordings directly in its bundled offline Studio. It exchanges originals as MP4 and edits as private `.ownvero` archives with browser Studio. Native capture currently covers macOS only. A browser session on another OS is a separate way to use Studio. It provides no evidence of a native implementation for that OS.

| Target | Current evidence | Remaining work before a platform claim |
| --- | --- | --- |
| macOS 15+ on Apple Silicon | [Swift recorder](../native/macos/Recorder.swift), [SQLite library](../native/macos/Library.swift), [offline Studio](../native/macos/StudioWindow.swift), generated H.264/AAC media tests and offscreen visual checks ran on macOS 27.2.1. The universal evaluation DMG mounted read-only and passed signature checks. | Real source selection, privacy prompts, live audio, device interruptions, operating system stop, duration and performance checks. Obtain a trusted signature and notarize. |
| macOS 15+ on Intel | The same disk image contains an x86_64 executable slice. | Run the full [Mac verification checklist](macos.md) on Intel hardware, including encoder capacity at each preset. |
| Browser recorder and Studio | [Capture](../src/capture.ts), [local storage](../src/store.ts), [renderer](../src/render.ts) and [browser tests](../tests/e2e/studio.spec.mjs) cover the browser path. The test suite uses generated input, including a [Mac fixture](../tests/native-fixture.md). | Test real display, tab, camera and microphone selection in each browser and OS combination. Measure long-session stability, background throttling, codec support and quota behaviour. |
| Chromium Manifest V3 | The [manifest](../extension/manifest.json) and [action](../extension/launch.js) open a dedicated local tab. No host permissions or content scripts are declared. | Validate install, update, permission refusal, local recording and recovery on each targeted Chromium distribution. Review store permissions and signing. |
| Mobile web | The [viewer](../src/share.tsx) and responsive layouts can be exercised with a small browser viewport. | Test actual iPhone, iPad and Android devices for protected playback, codec compatibility, touch interactions, fullscreen, captions, keyboard access and screen readers. |
| Windows and Linux | No native recorder or installer for either OS. | Implement and test the platform capture paths below. Build, sign and validate installation, upgrades and removal on each supported environment. |
| iOS, iPadOS and Android | No native companion or mobile package. | Implement device-specific capture, interruptions, local review and explicit transfer. Validate release builds on physical devices. |

## Boundaries of the current recorder

- The [system browser picker](https://www.w3.org/TR/screen-capture/) requires a user gesture and controls the choice of source. Browser and OS support determine whether a tab, display, window or audio is offered. The web recorder checks for missing display capture and reports missing requested shared audio. A positive [recording format probe](https://developer.mozilla.org/en-US/docs/Web/API/MediaRecorder/isTypeSupported_static) can still fail under resource pressure.
- The default browser capture combines the camera and screen and mixes selected audio. With **Record separate tracks** enabled, Studio links the available inputs and the editor can change camera framing and audio levels. Browser recovery can restore orphaned tracks individually. Recovered tracks may need manual alignment. The capture settings are requests. Verify actual resolution, timestamps and sample rates on each configuration.
- Browser capture requests one-second fragments and serialises them into IndexedDB. The [recording specification](https://www.w3.org/TR/mediastream-recording/) only guarantees playable concatenation after successful completion. A missing final fragment or incomplete container can prevent recovery.
- The [offline shell](../public/sw.js) caches static application files after successful installation. Shared links require the server. The [extension storage origin](https://developer.chrome.com/docs/extensions/develop/concepts/storage-and-cookies) has its own library and quota. Export a local movie from the extension and import it into the server-backed web app before publishing.
- The Mac app can request one display, window or application, system audio and the default microphone. Pause closes a part and leaves the macOS stream active. Recovery can join completed parts, but an unfinalised MP4 can be unreadable. The native app has no browser-tab picker, separate camera track or direct server upload. Its editor can preview and save edits. In [WebKit tests](macos.md) edited MP4 had incorrect timing. Import the editable archive in Chromium to render the movie.
- Confirm permission text and behaviour against each target SDK. Apple's [framework overview](https://developer.apple.com/documentation/screencapturekit) mentions `NSScreenCaptureUsageDescription`. Its [macOS privacy table](https://developer.apple.com/documentation/xcode/resetting-access-to-protected-resources-in-macos) lists ScreenCapture without a usage key. The current [Mac bundle](../native/macos/Info.plist) declares microphone and system audio purposes and relies on the system content picker. Check a clean installation before release.

## Native milestones

### Windows

Start with [Windows.Graphics.Capture](https://learn.microsoft.com/en-us/windows/apps/develop/media-authoring-processing/screen-capture), check `GraphicsCaptureSession.IsSupported()` and bind the system picker to the desktop window. Manage the Direct3D frame pool across resolution changes, source closure and device loss. Request microphone access separately. [WASAPI loopback](https://learn.microsoft.com/en-gb/windows/win32/coreaudio/loopback-recording) captures the selected rendering endpoint's shared-mode mix. Label the audio scope explicitly when a person records only one window.

Test multi-monitor scaling, display removal, audio route changes, protected content, suspend and resume. Test hardware encoding with a measured software fallback before publishing supported presets. Verify a signed installer on a clean machine with no developer tools.

### Linux

Use the [XDG ScreenCast portal](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.ScreenCast.html) to create a session, select permitted sources, start and open the restricted PipeWire connection. Read the advertised source types and cursor modes. Use the PipeWire stream serial where available. End the session on revocation or ambiguous source changes. Request audio separately and check whether a monitor source is available.

Validate supported Wayland compositors and portal backends individually. Start with GNOME and KDE. Exercise picker cancellation, monitor hotplug, source resizing, cursor modes, suspend, tray controls and local file permissions. Publish a tested distribution and package matrix before naming supported Linux environments.

### iPhone and iPad

Apple's [iOS 27 ScreenCaptureKit sample](https://developer.apple.com/documentation/screencapturekit/capturing-screen-content-on-ios) uses the system picker and a physical device. Distinguish full-display capture from recording the current app. The sample supports a camera overlay for the latter only. Confirm background modes, microphone selection, orientation, protected content and termination. Save locally by default and offer an explicit export or upload after review.

If older iOS support is required, evaluate [ReplayKit app recording](https://developer.apple.com/documentation/replaykit/rpscreenrecorder) separately from the [broadcast picker](https://developer.apple.com/documentation/replaykit/rpsystembroadcastpickerview). Determine the minimum version from real device tests. The Mac application cannot establish iOS capability.

### Android

Use [MediaProjection](https://developer.android.com/media/grow/media-projection) with a fresh consent flow per session, a visible foreground service, and a stop action. Android 14 and later support sharing a single app. Apply the required service permissions for the target SDK and handle rotation by resizing the existing projection. Release surfaces on revocation. [Playback audio capture](https://developer.android.com/media/platform/av-capture) depends on permission, the source app's capture policy and user profile. Report unavailable audio before continuing.

Test both app and full-screen selection, calls, screen lock, permission withdrawal, background process death, low storage, thermal throttling and offline recovery on several vendors' devices. Require a separate explicit action before sending a reviewed file to a configured server.

## Common evidence required for release

1. Record the hardware, OS, app revision, source type, permission state, screen scale, codecs and actual output format for each run. Measure cold launch to usable UI and start to first saved frame independently. Report user selection and countdown separately. Target under two seconds for each application-controlled interval.
2. Run a continuous two-hour capture of a moving numbered test pattern with simultaneous audio pulses. Compare decoded frame numbers and audio timestamps at the start, 60 minutes and end. Target less than 50 ms of drift at 60 minutes and fewer than 1% dropped frames. Record CPU, memory, thermal behaviour, disk growth, encode time and device changes. A two-second fixture cannot establish these thresholds.
3. Test real disk exhaustion in a disposable volume, process termination during capture and finalisation, and restart with valid and corrupt parts. Confirm no silent replacement of originals. Interrupt transfers and verify that resumed uploads produce exactly the reviewed bytes.
4. Add separately editable media tracks, periodic recoverable segments, region and multi-display control, reviewed redaction and renderer parity checks across platforms. Treat [editable project packages](protocol.md) as sensitive because they retain source media. Compare decoded preview and export samples around every cut and mask.
5. Run keyboard, screen reader, contrast and reduced motion checks with actual assistive technologies. Record any WCAG 2.2 AA failures. Verify signed artifacts, hashes, dependency notices, upgrades, rollback and data retention on clean devices before announcing support.
