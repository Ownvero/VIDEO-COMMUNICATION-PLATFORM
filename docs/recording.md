# Recording a walkthrough in the browser

Local storage remains the default. On the web recorder, enable **Upload to this server while recording** for one combined take only. See [private upload and recovery](rc3-staging.md) before enabling this on a shared machine. If a take ends mid-packet, keep the raw fragments and choose **Recover** in the library. Review the recovered tail and timing before sharing.

## Prepare

Choose **Screen**, **Screen + camera**, **Camera** or **Audio** in the library. Open **Recording settings** to choose devices, request shared audio, set a countdown and add speaker notes. **Test selected devices** lets you check a camera preview and microphone meter. This opens the selected devices until you stop previewing or leave settings. Noise reduction, automatic gain and echo cancellation are requests to the browser. Resolution and frame rate depend on the source, browser and available processing power.

**Video codec** appears for video modes when the browser supports VP9 and Opus recording in WebM. **Automatic** checks VP9 and VP8 recording support and prefers smooth, power-efficient profiles. When the browser only provides WebRTC estimates, Ownvero uses those as hints. On a tie, a missing estimate or a slow probe, it prefers VP9. If creating the encoder fails, Automatic can try another supported codec or container before recording begins. **VP9 · WebM** explicitly requests VP9 for main and separate video. Audio codec selection is independent. The browser controls hardware acceleration. These estimates do not establish which encoder actually ran.

The device list refreshes when the browser reports a change. If a selected camera or microphone disappears, reconnect it or choose another device. Ownvero keeps the selection explicit so the recording does not silently switch to an unintended input.

For a screen demo, close private windows, silence notifications and choose the smallest suitable source in the browser picker. Share a different tab or window from the recorder to keep your notes, controls and preview out of the recording. Shared audio is optional and some browsers or picker choices supply none. Watch for the warning and check the individual meters. Use headphones to reduce feedback.

## Check recording quality

Choose **Resolution** and **Frame rate**. The recorder accepts 720p, 1080p, 1440p or 2160p (4K) at 24, 30 or 60 fps as upper limits. The source determines the actual picture. A smaller window or a camera limited to 20 fps cannot provide 4K60.

1. Stop any device preview. Select **Test recording quality** and keep Ownvero visible. A [five-second moving test](evidence/rc2/capture/quality-test-active.png) uses the same encoder selection and bitrate as a 16:9 video recording at those settings. It never opens your devices, writes a project or uploads media. Cancel, change the profile or close settings to stop immediately.
2. Compare **fps encoded** with the requested rate. The result counts complete WebM video packets. On a slow run, choose **Use …** to try the suggested lower setting and test again. Settings only change on your click. [Example from the shared Linux host](evidence/rc2/capture/quality-test.png) · [320-pixel viewport](evidence/rc2/capture/quality-test-mobile.png).
3. Record a short real take. Review motion, sound and the end of the take before a long session. The test excludes live inputs, audio, composition, simultaneous encoders and disk I/O. Some browsers cannot expose WebM packet measurements.

The app suggests a different profile when measured fps falls below 95% of target, fewer than 99% of generated frames reach the file or the video ends over 250 ms before the test stops. The suggestion uses 90% of the measured pixel throughput and falls back to 720p24 when no larger profile fits. These are prompts to retest. For strict sustained capture evaluation use [the release checks](../scripts/check-capture.mjs) and the [benchmark reports](performance.md).

## Crop and cover sensitive details

1. Turn on **Frame, mask and draw** for a video mode and press **Start recording**. Grant access to the intended inputs. The browser receives the full selected source during preview. Ownvero waits for confirmation before starting the recorder.
2. Drag across the preview to crop. The size reflects the encoded dimensions. Crop edges round inward to even dimensions, with a minimum of 16 × 16 pixels. **Full frame** restores the original framing.
3. Select **Privacy mask** and drag a rectangle over each private area. Leave a generous margin. Up to 64 opaque masks stay anchored to the source when you change the crop. Check every mask, then choose **Confirm and record** or **Cancel**.
4. Keep the recorder tab visible. Keep the source at the same size, position and zoom. The compositor stops a take if it detects a change in the source dimensions. It cannot detect scrolling, window contents moving, notifications or a different source of the same size.

Masks cover fixed positions on the main picture only. In **Screen + camera**, they cover the screen. The camera overlay and separate camera track remain unaffected. In **Camera** they cover the camera picture. They do not silence audio. The app draws the crop and opaque masks into the main video before encoding, including when saving separate tracks. It never saves the uncropped main input alongside a framed take. Review the entire recording and any separate tracks before sharing.

## Present

Draw directly on the recorder preview with a pointer or touch. Pick **Pen**, **Highlighter**, **Arrow**, **Rectangle** or **Spotlight**. Change the colour and width or spotlight radius. **Undo drawing** and **Clear drawings** affect future frames only. Ink is recorded into the main picture. Use a privacy mask before recording for anything confidential.

For **Screen + camera**, choose **Move camera**, drag on the preview and adjust size or shape. A combined recording captures camera changes as they happen. With **Record separate tracks**, Studio uses the final layout for the take and lets you adjust it later. Linked camera and sound sources are retained in editable projects. A single input needs only one track.

Choose **Float controls** to detach the timer, microphone toggle when present, chapter marker, pause and stop. Close the floating controls to return to the main recorder without ending the take. Keep the recording tab open. Use a different window for the source if your screen picker would include the controls.

Use the microphone and shared audio controls independently. Muting silences subsequent audio on the selected input. **Pause** suspends recording and automatic note scrolling while devices remain active. **Stop** ends the take and opens Studio after local media has been saved. A browser can throttle canvas drawing in background tabs. For a plain screen recording without overlays, leave framing off to record the supplied video track directly.

For supported streaming WebM recordings, **fps saved** shows the recent cadence of complete video packets after a fragment reaches local storage. A still screen can legitimately yield fewer frames. **Reduce fps under load** is enabled by default. Ownvero can limit a paced compositor or a device reporting more delivered frames than saved, stepping down through 30, 24 and 15 fps. It preserves source and resolution constraints. An unmetered display stays at the selected rate. A lower measured cadence, packet gaps, missing writes, unavailable inputs and end-of-take shortfalls can trigger warnings. If you see **Check recording quality**, the take is in the Library. Review the footage in Studio before sharing. After at least five seconds of recording, a final average below 95% of the expected source rate triggers a review prompt. For supported Opus tracks the recorder compares the duration of complete packets with their timestamps. A difference over 250 ms warns about possible missing sound or a clock problem, even when the first and last audio and video packets line up. This diagnostic can include pauses or device interruptions. It does not measure lip sync or alter your audio. MP4 and unsupported WebM layouts lack these packet counters.

If an input ends unexpectedly, all encoders stop together. Ownvero also stops when estimated browser storage falls below 16 MiB or four seconds of estimated output, whichever is greater, or the pending journal writes exceed 32 MiB or 32 fragments. These are stop thresholds. The browser can still emit a larger individual fragment and final buffers. When saving succeeds, **Recording saved early** explains the reason. If a write fails, check the Library for recoverable fragments.

Press **Alt+B** with the recorder focused, or click **Mark chapter** when a new step begins. You can keep up to 80 markers. Rename them later in **Guide**. If you stumble, choose **Start over from here** and confirm. The recorder continues with the same inputs, clears the previous chapter marks and trims the earlier take when you stop. **Undo** in Studio restores the full footage. The raw recording, recoverable fragments and editable project can still contain the earlier take. Export a reviewed video to distribute the shorter version.

| Shortcut with the recorder focused | Action                                        |
| ---------------------------------- | --------------------------------------------- |
| Alt + B                            | Mark a chapter                                |
| Alt + M                            | Toggle microphone when present                |
| Alt + P                            | Pause or resume                               |
| Alt + S                            | Stop and save                                 |
| Arrows on a focused preview        | Move the cursor, with Shift for smaller steps |
| Enter or Space                     | Begin and finish a selection or drawing       |
| Escape during a keyboard gesture   | Cancel the gesture                            |

## Recover a take

If a recorder tab closes unexpectedly, reopen the Library in the **same browser profile and origin**. Each saved fragment includes the take ID, track layout, chapter marks and retake start. **Recover** opens the available tracks together in Studio. If one file is unreadable, expand **Recover individual tracks** and choose **Open separately** for the usable ones. **Save fragments** downloads a raw track, which may be incomplete. **Discard fragments** permanently removes all remaining tracks listed for that take. An older interrupted take without the linking information appears as separate recordings.

New browser captures on secure origins record SHA-256 checksums alongside each journal fragment. Recovery verifies these before opening the take. If a fragment is missing or damaged, **Save intact beginning** can download the verified WebM prefix through the last complete block. It never joins packets across a gap. A final packet cut by a crash is excluded from supported streaming WebM playback and exports. Keep **Save fragments** copies if you need the exact raw bytes before recovery. Checksums detect accidental changes. They do not authenticate the creator or provide encryption.

Browser locks hide active recordings, including paused takes, on browsers with Web Locks. Without lock information the app waits at least 30 seconds from the last write before offering recovery. Check other tabs and refresh the library before taking action. Changes after the last successful write can be lost. A missing video track cannot be reconstructed from the remaining audio.

## Verification

Run `node --test tests/capture*.mjs tests/webm-monitor.mjs` for profiles, packet boundaries, geometry, track grouping and retake checks. Run `npx playwright test tests/e2e/{recorder,capture-quality,journal,floating}.spec.mjs` in Bash with the repository configuration for generated screen, camera and sound inputs. The tests decode samples from the main track in an editable four-track archive, check mask coverage and crop dimensions, exercise live tools and audio controls, and check release after cancellation and delayed grants. They also close a paused four-input tab, recover its linked sources and chapter, and check that a stale Library cannot delete the recovered media. Device-list changes, loss of a captured source and low storage are induced at the browser boundary. See [recording measurements](performance.md) for longer runs. Actual OS pickers, physical devices and every browser require separate checks.
