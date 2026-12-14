# Ownvero for Windows 0.4.0-rc.3

**Unsigned engineering build for Windows 11 x64.** Cross-compiled on Linux. The app, installer and device paths still require Windows execution. Keep independent copies of important material and use disposable test recordings for qualification.

## Installation and rollback

The prerequisites are .NET Framework 4.8 or later, the current [Visual C++ v14 x64 runtime](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist) and Windows Media Foundation. Windows N editions need the Media Feature Pack. No Node, FFmpeg, cloud account or subscription is needed at runtime.

1. Verify the installer against the checksum from a trusted source. In PowerShell run `Get-FileHash .\Ownvero-0.4.0-rc.3-windows-x64-setup.exe -Algorithm SHA256`. The unsigned test build described here has SHA-256 `0398876a8f22492944c1f7ec9b3605639611aecaddd59d482c19565e6627573a`. Signing changes the hash. Follow your device's security policy. Do not bypass warnings.
2. Close any earlier version and back up `%LOCALAPPDATA%\Ownvero\Recordings`. Run the reviewed installer. It installs per user under `%LOCALAPPDATA%\Programs\Ownvero\0.4.0-rc.3` and creates **Ownvero 0.4.0-rc.3** in Start.
3. For an upgrade, install the next verified version beside this one, then launch it from Start. Versions share the recording folder and take an exclusive lock. To roll back, close the new app and open the previous one. Remove an unwanted version through **Settings → Apps → Installed apps**. The uninstaller targets only that version's program files, shortcut and registration. Recording files remain separate.

## Recording and recovery

Choose a display, window or camera in **Source**. The choices come from a native list in Ownvero. Refresh devices after adding a display or changing a window. Windows Graphics Capture handles display and window acquisition. An optional camera overlay is burned into the lower right. Microphone and **All app audio** start off. The latter records the selected Windows playback endpoint, **including other apps even during a single-window recording**. Obtain consent first, disable notifications and use headphones. The selected inputs share one audio track.

Choose 720p, 1080p or UHD as an upper bound and 30 or 60 fps as a target. The app preserves aspect ratio and uses even dimensions without enlarging the source. **Prefer hardware encoding** asks Media Foundation for hardware transforms. Actual encoder selection depends on the machine. Disable the option or lower the preset and start a new take if encoding fails. Ownvero retains earlier fragments.

Choose **Record**. The floating window has pause, resume and stop controls. If the recorder cannot exclude itself from display capture, it minimises. Restore it from the taskbar to stop. Devices may remain active during pause. Cadence warnings compare submitted frames and the completed container's video sample count against active time. These counts can include repeated frames. Per-input warnings indicate low or missing signals, even if an audio track exists. Stop also checks for missing requested audio samples and warns when total audio and video sample durations differ by over 50 ms. This is a duration comparison. Lip sync requires a real pulse test.

Select **Stop and save**, then **Open folder**. Review the fragmented H.264 MP4 and its audio before sharing. Import it into browser Studio for editing. Browser support for fragmented MP4 varies. Keep the original and remux a copy with `ffmpeg -n -i original.mp4 -c copy -movflags +faststart studio.mp4` if seeking or indexing fails. The Windows app stores ordinary files with no app-level encryption or automatic upload. Protect the Windows user profile and volume.

After interruption, restart and choose **Recover**. The scanner checks MP4 boxes, track identifiers, sequence numbers, sample counts and data lengths. A new `.recovered.mp4` contains the prefix through the last complete fragment. Review it for a shortened ending, missing audio and decoding errors. The `.recording.mp4` original remains in place. Recovery needs room for the extra copy and cannot recreate data before an initial fragment, unwritten bytes, or irreparably damaged media.

## Build and reproduce

Use .NET SDK 10, FFmpeg with libx264, FFprobe, Bash, NSIS, 7-Zip with NSIS support and sha256sum. The checked-in icon is a Windows resource compiled from [the Ownvero mark](../public/icon.svg). The sole added runtime library is [ScreenRecorderLib 7.0.1](https://github.com/sskodje/ScreenRecorderLib/tree/646383234187efd3854e6b1069612b80c3ab9981). The reviewed paths include Windows Graphics Capture, Media Foundation's fragmented sink, camera input, WASAPI mixing and per-source peak callbacks. The NuGet lockfile pins the binary and the installer includes [licence notices](../native/windows/NOTICES.txt). The installer uses the zlib compressor.

From the repository root on Linux run both commands.

```sh
native/windows/test.sh
native/windows/package.sh
```

On Windows, run `dotnet restore native/windows/Ownvero.csproj --locked-mode`, then `dotnet build native/windows/Ownvero.csproj -c Release --no-restore`. The app and its dependencies are in `native\windows\bin\x64\Release\net48`. Run the app from that folder. Build the installer with NSIS from `native\windows` after creating the repository's artifacts directory, using `makensis /WX /DVERSION=0.4.0-rc.3 installer.nsi`.

## Evidence and remaining gates

On 14 December 2026 the Linux .NET 10.0.405 build completed with zero warnings or errors. NSIS 3.11 generated an installer. 7-Zip 25.01 extracted the app, configuration, runtime library and notices, each byte-identical to its build input. A [second build from tracked files](evidence/rc3/windows-rebuild.txt) in a directory without Git metadata produced the same installer hash. The first reproducibility trial differed because .NET included the checkout path and commit metadata. The build now maps source paths and omits this metadata.

The portable .NET tests exercised profile bounds, portrait sizing, disk reserve, microphone silence, cadence, incomplete boxes, short sample payloads, non-overwrite and source retention. Two four-second FFmpeg fixtures each contained 120 frames. One had AAC audio. Truncating the last fragment by one byte yielded two 90-frame prefix copies. FFmpeg decoded both copies with error checks and FFprobe counted 90 frames each. Neither fixture came from a physical capture session or the Windows sink.

Before qualification, the founder and release team must complete these checks.

- Run on clean Windows 11 x64 installations with standard user rights, including an N edition. Verify prerequisite errors, install, offline launch, upgrades, rollback and uninstall. Test accessibility with Narrator, high contrast, keyboard-only use and mixed monitor DPI.
- Exercise microphone and camera privacy denial, each picker source, overlay, all audio combinations, pause and resume, display removal, sleep, lock, source closure and device loss. Confirm which apps and signals appear in the output. Check that recorder controls and paused content stay out of the video.
- Qualify hardware and software presets separately with a moving numbered source and simultaneous pulses. For each, record two hours, measure fewer than 1% dropped source frames and under 50 ms drift at 60 minutes, check final audio and video, full decode, remux, playback and Studio import. Log actual hardware, driver, encoder, CPU, memory, disk use and timings. Unsupported presets must remain unqualified.
- Interrupt capture and finalisation at multiple offsets on a test volume, including low space and a missing tail. Verify recovery against actual Media Foundation bytes. Preserve and compare originals. Validate consecutive fragment numbers and metadata variants.
- Review redistribution and codec rights. Sign the approved app and installer with the organisation's Authenticode certificate and a trusted timestamp. Verify signatures with `signtool verify /pa /all /v`, publish new hashes, and repeat clean-machine checks. Signing and public distribution require founder credentials and approval.
