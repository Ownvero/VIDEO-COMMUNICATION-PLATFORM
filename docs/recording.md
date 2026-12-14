# Recording a walkthrough in the browser

## Prepare

Choose **Screen**, **Screen + camera**, **Camera** or **Audio** in the library. Open **Recording settings** to choose devices, request shared audio, set a countdown and add speaker notes. **Test selected devices** lets you check a camera preview and microphone meter. This opens the selected devices until you stop previewing or leave settings. Noise reduction, automatic gain and echo cancellation are requests to the browser. Resolution and frame rate depend on the source, browser and available processing power.

**Video codec** appears for video modes when the browser supports VP9 and Opus recording in WebM. **Automatic** retains the previous codec selection, preferring VP8 with Opus when available. **VP9 · WebM** applies to the main video and any separate camera, leaving standalone audio selection unchanged. Try a short take and check the result in Studio on the intended machine. CPU use and hardware acceleration vary by codec, browser and device. Lower resolution or frame rate when the encoder cannot keep up.

The device list refreshes when the browser reports a change. If a selected camera or microphone disappears, reconnect it or choose another device. Ownvero keeps the selection explicit so the recording does not silently switch to an unintended input.

For a screen demo, close private windows, silence notifications and choose the smallest suitable source in the browser picker. Share a different tab or window from the recorder to keep your notes, controls and preview out of the recording. Shared audio is optional and some browsers or picker choices supply none. Watch for the warning and check the individual meters. Use headphones to reduce feedback.

## Crop and cover sensitive details

1. Turn on **Frame, mask and draw** for a video mode and press **Start recording**. Grant access to the intended inputs. The browser receives the full selected source during preview. Ownvero waits for confirmation before starting the recorder.
2. Drag across the preview to crop. The size reflects the encoded dimensions. Crop edges round inward to even dimensions, with a minimum of 16 × 16 pixels. **Full frame** restores the original framing.
3. Select **Privacy mask** and drag a rectangle over each private area. Leave a generous margin. Up to 64 opaque masks stay anchored to the source when you change the crop. Check every mask, then choose **Confirm and record** or **Cancel**.
4. Keep the recorder tab visible. Keep the source at the same size, position and zoom. The compositor stops a take if it detects a change in the source dimensions. It cannot detect scrolling, window contents moving, notifications or a different source of the same size.

Masks cover fixed positions on the main picture only. In **Screen + camera**, they cover the screen. The camera overlay and separate camera track remain unaffected. In **Camera** they cover the camera picture. They do not silence audio. The app draws the crop and opaque masks into the main video before encoding, including when saving separate tracks. It never saves the uncropped main input alongside a framed take. Review the entire recording and any separate tracks before sharing.

## Present

Draw directly on the recorder preview with a pointer or touch. Pick **Pen**, **Highlighter**, **Arrow**, **Rectangle** or **Spotlight**. Change the colour and width or spotlight radius. **Undo drawing** and **Clear drawings** affect future frames only. Ink is recorded into the main picture. Use a privacy mask before recording for anything confidential.

For **Screen + camera**, choose **Move camera**, drag on the preview and adjust size or shape. A combined recording captures camera changes as they happen. With **Record separate tracks**, Studio uses the final layout for the take and lets you adjust it later. Linked camera and sound sources are retained in editable projects. A single input needs only one track.

Use the microphone and shared audio controls independently. Muting silences subsequent audio on the selected input. **Pause** suspends recording and automatic note scrolling while devices remain active. **Stop** ends the take and opens Studio after local media has been saved. A browser can throttle canvas drawing in background tabs. For a plain screen recording without overlays, leave framing off to record the supplied video track directly.

If an input ends unexpectedly, all encoders stop together. Ownvero also stops when estimated browser storage falls below 16 MiB or the pending journal writes exceed 32 MiB or 32 fragments. These are stop thresholds. The browser can still emit a larger individual fragment and final buffers. When saving succeeds, **Recording saved early** explains the reason. If a write fails, check the Library for recoverable fragments.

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

Browser locks hide active recordings, including paused takes, on browsers with Web Locks. Without lock information the app waits at least 30 seconds from the last write before offering recovery. Check other tabs and refresh the library before taking action. Changes after the last successful write can be lost. A missing video track cannot be reconstructed from the remaining audio.

## Verification

Run `node --test tests/capture.mjs` for geometry, track grouping and retake checks. Run `npx playwright test tests/e2e/recorder.spec.mjs` with the repository configuration for generated screen, camera and sound inputs. The tests decode samples from the main track in an editable four-track archive, check mask coverage and crop dimensions, exercise live tools and audio controls, and check release after cancellation and delayed grants. They also close a paused four-input tab, recover its linked sources and chapter, and check that a stale Library cannot delete the recovered media. Device-list changes, loss of a captured source and low storage are induced at the browser boundary. See [recording measurements](performance.md) for longer runs. Actual OS pickers, physical devices and every browser require separate checks.
