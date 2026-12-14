# Recording a walkthrough in the browser

## Prepare

Choose **Screen**, **Screen + camera**, **Camera** or **Audio** in the library. Open **Recording settings** to choose devices, request shared audio, set a countdown and add speaker notes. **Test selected devices** lets you check a camera preview and microphone meter. This opens the selected devices until you stop previewing or leave settings. Noise reduction, automatic gain and echo cancellation are requests to the browser. Resolution and frame rate depend on the source, browser and available processing power.

For a screen demo, close private windows, silence notifications and choose the smallest suitable source in the browser picker. Share a different tab or window from the recorder to keep your notes, controls and preview out of the recording. Shared audio is optional and some browsers or picker choices supply none. Watch for the warning and check the individual meters. Use headphones to reduce feedback.

## Upload while recording

**Upload to this server while recording** is off by default and appears in Recording settings of the web Studio. When on, the recorder sends each one-second fragment of a combined take to this Ownvero server after storing it on the device. The server keeps a private staging copy that nobody can view. The recording window shows how much was sent, or that fragments are queued while offline. Sending resumes when the connection returns, after a reload or in a later session.

When recording stops, the server compares its copy with the local journal. **Share** then publishes the final file from the staged copy, sending only a changed header, when the take is unedited. Edited projects are rendered and uploaded as usual. Moving a take to the bin and deleting it permanently, discarding recovered fragments or publishing deletes the staged copy. Unused staging is deleted after seven days. Separate tracks are not staged. You need publishing access on the server.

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

## Verification

Run `node --test tests/capture.mjs` for geometry checks. Run `npx playwright test tests/e2e/recorder.spec.mjs` with the repository configuration for generated screen, camera and sound inputs. The tests decode samples from the main track in an editable four-track archive, check mask coverage and crop dimensions, exercise live tools and audio controls, and check release after cancellation and delayed grants. They do not verify actual OS pickers, physical devices, sustained performance or every browser.
