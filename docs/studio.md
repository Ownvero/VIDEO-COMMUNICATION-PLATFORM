# A first edit in Ownvero Studio

Export one frame, a sequence or a movie with SRT, VTT and chapter files using [archive exports](rc3-exports.md). Check the [sound choices](rc3-audio.md) before rendering. Project timing and undo history from earlier Studio builds are handled by [version migration](versions.md).

## Shorten a take

Start with **Try Smart edit** in the web or extension recorder. This opens a local copy of a 16-second recording of Studio with four timed captions. No screen or microphone permission is needed. On your own project, review any captions first. The optional [local speech engine](transcription.md) can draft them from your edited audio.

1. Choose **Smart edit**. The picture analysis looks for concentrated changes in up to 180 sampled frames, skipping masked areas and clips with existing zoom keys when suggesting targets. It does not collect clicks, keystrokes or browser history. A cursor, blinking control or animated background can draw its attention to the wrong place.
2. Use **Original** and **Edited** to compare the same moment. Select the time for a short playback around an edit. Clear any individual zoom or pause you want to keep unchanged. A silent demonstration may still carry information. Smart edit avoids cutting through captions, chapter markers, manual zooms and detected scene changes. The separate **Silence detection** control in the inspector lists quiet sections for manual review.
   For audio sources over ten minutes or 150 MiB, use WebM or MP4 with mono or stereo audio supported by the browser’s streaming decoder. Ownvero checks the peak on each channel in 20 ms intervals, including muted linked inputs. For large inputs it decodes a second of audio at a time and skips whole seconds outside the cut. It keeps about 0.69 MiB of peak data per track per hour, in addition to the container index, source media, browser buffers and any shorter inputs decoded in full. This analysis accepts sources up to 24 hours. Smart edit flags audio it cannot analyse.
3. Keep **Frame the video** for a styled border when available. **Draft a guide** suggests up to 12 starting points from captions, cuts and changes of scene when there are no existing chapters. With captions, it favours spoken transitions, instructions and pauses while keeping the timing of the first cue in a wrapped sentence. Without a transcript, these can be simple numbered positions. Review the labels before use.
4. Choose **Apply edits**. A single Undo restores the previous timeline. Under Canvas, use **Fade in and out** to ease the volume at both ends of the finished movie. Check the beginning and end at normal listening volume.

## Make a guide someone can follow

Press **M** in Studio to add a chapter at the playhead. Open **Guide** to work through the steps. **Start** controls where someone jumps in the video. **Still** controls which result they see in a picture. For a settings change, start just before the click and pick a frame after the result appears. Choose **Add pin** and click the detail. For keyboard control, select **Pin at centre** or use the **Across** and **Down** sliders. Adjust those sliders to refine any existing pin. Write a short action and the expected result. Save to retain the steps as chapters in the editable project.

**Export guide** opens a review of the current draft. Check every picture, title and instruction. The image uses Studio framing and masks, including overlays and any visible camera picture. Exclude sensitive images individually. A step drafted with a recognised email or secret starts with its picture unchecked. The picture itself can still show the words. Include it only after reviewing the frame. Recheck the pictures and pins after any changes to framing or timing. Download HTML for an offline, printable checklist with embedded pictures or Markdown for text and timestamps. Save the guide separately to keep your edits in Studio. Neither export includes raw media or private project notes.

Sharing video is a separate action. **Include chapter titles and times** starts off. Review and edit the titles your audience will see in Share. Step instructions and guide pins stay in the project. Captions can be distributed separately or burned into the picture, so check both choices.

## Explore the editing tools

In the web or extension library, open **Practice projects**. On a phone, use **Quick actions** to find this page. The empty library also shows three starting points. Each opens a new editable copy of a locally bundled movie with captions and instructions under Notes. It stays in your library until you delete it. The sample clips contain sound.

1. Open **Trim and split clips**. Select the first clip. Drag its right edge to the start of the second caption. The magnet snaps to the playhead and caption boundaries. Turn it off or hold Alt while dragging for fine control. Use Undo to restore the whole gesture.
2. Click the timeline ruler, then use **Split** to divide the selected clip. Drag a clip onto another to reorder them. On touch screens use **Move clip left** and **Move clip right**. The In and Out fields are seconds in the original recording. Zoom the timeline to reach small handles.
3. Open **Style your canvas**. Choose a style, change the aspect ratio and adjust padding. Use the bookmark to keep one design in this browser profile. It saves the frame, colours, ratio and caption appearance. Your words, masks and source video stay separate.
4. With the video paused, choose **Zoom to a point** next to the player and click a detail. Studio adds four editable keyframes to ease in, hold and ease out. Scrub back to preview the move. Leave a gap of at least 0.4 seconds between existing keys.
5. Try **Edit your captions**. Click a caption on the timeline to jump to it, open **Captions** to change the words, and choose a style with **Burn into video** enabled. Export SRT or VTT to keep the words separate. **Cut this section** removes the matching part of the timeline.
6. Open **Edit history**, name the cut and choose **Save version**. Studio keeps up to 50 named versions alongside the last 40 edits. **Restore** creates an undo step. Project notes and imported media stay in place. Wait for **Saved locally** before leaving. Redo lasts only for the open editing session.

### Review the transcript

Use **Captions → Import SRT or VTT** or, on a configured web server, **Generate captions**. Review the timed draft and any low-confidence words before applying it. **Search transcript** finds matching captions. Select a timestamp to check the audio, correct the text or adjust the start and end in seconds. **Cut this section** removes the corresponding video and audio as well as the caption.

In **Notes**, use **Find an answer** to locate matching excerpts. Under **Draft from transcript**, choose **Summary**, **Meeting notes** or **Action items** and click **Append draft**. Check quotations and assignments before circulating them. See [local transcription and draft review](transcription.md) for model setup and limitations.

## Prepare a real recording

Use **Import** or drop one or more files into the library. A single file opens in Studio. A batch creates individual projects. In Studio use **Import clip** for another file in the same timeline. **Insert after clip** and **Replace selected clip** work with media already in that project. Replacing a clip drops its caption intersections. Review the new timing or undo the change.

Choose **Draw privacy mask** and drag over the video. A mask follows the unzoomed source coordinates across every clip. Adjust the sliders under Canvas. Review every scene and listen for private details. A mask added in Studio is reversible. Raw filmstrip thumbnails, project copies and individual source files can still show the original. To cover a fixed area before the main track is stored, use the [recording controls](recording.md).

To update a file, use **Media → Relink source**. A healthy original remains available for undo and saved versions. If the media is missing, **Reconnect all versions** repairs every reference. Use **Canvas → Linked tracks → Track timing** to align the microphone, shared audio and camera. A positive value delays that track. Review trim boundaries after changing sync. See [versions, media relinking and track offsets](versions.md) for recovery steps.

### Balance the audio

In browser or extension Studio, set the microphone, shared audio and master levels first. Under **Canvas → Audio processing**, use the following controls on the stereo mix.

- **Noise gate** reduces room tone during pauses by up to 24 dB. Lower the threshold if it clips the beginnings of words. Background noise during speech stays audible.
- **Compressor** reduces loud peaks with a 3:1 ratio. Start at −18 dB and listen to the loudest passage. Both effects use the same gain for left and right to preserve stereo placement.
- **Measure loudness** scans the edited timeline locally, including cuts, volume, fades and dynamics. It needs at least 400 ms of audible material. Select a target, then choose **Normalise mix**. The meter uses BS.1770 K-weighting and gated, overlapping 400 ms blocks. The gain is capped at +24 dB and leaves 1 dB of sample headroom. Intersample peaks and codec changes can still affect playback levels.

The gain is a saved edit. Remeasure after changing the cut or levels. Adjusting the gate or compressor clears the previous normalisation. **Undo** reverses the last edit. **Reset audio processing** removes the effects and normalisation while retaining the volume and fade settings. Preview and real-time WebM/MP4 use a local AudioWorklet on HTTPS or localhost. WAV, frame-by-frame movies and local transcription process the mix in windows. The native Mac editor keeps its existing volume and fade controls.

### Choose an export

**Precise MP4** or **Precise WebM** renders each frame through WebCodecs. Choose a size up to 3840 × 2160, frame rate (24, 30 or 60 fps) and quality. Check the encoder and size estimate before starting. MP4 uses H.264 and prefers AAC. If AAC is unavailable it can carry Opus, which some older players cannot open. WebM uses VP9 or VP8 with Opus. Large sources above 150 MiB or ten minutes need supported streaming decoders. If an audio input cannot be decoded, Studio asks before omitting **all** sound. Cancel to check the source or try a standard export.

Browser export duration depends on the codecs, container and available storage. The [recorded benchmark](evidence/export.json) includes a ten-minute 720p30 MP4 with all 18,000 frames. For a large export, enable site storage and leave space for both temporary output and the download. When the browser reports its quota, Studio requires the estimate plus 256 MiB free. The memory fallback is limited to 128 MiB.

Keep the tab open while a precise export runs. You can continue editing without changing the cut already rendering. Studio checks the result before downloading. Use **Save again** while the completed job remains available.

If the tab closes during rendering, reopen Ownvero in the same browser profile and find the interrupted job under **Exports**. **Export again** renders from the first frame using the saved cut and preset. If an older job record contains only settings, the message identifies the latest saved timeline as the retry source. Cancelled or failed jobs also use that latest saved timeline. Read the job message and check the downloaded movie, especially cuts, levels and privacy masks.

**WebM** and standard **MP4** render edits in real time. Playback and encoder delays can alter timing across cuts. In Chrome or Edge export the final movie with Studio in the foreground. Format availability depends on the browser. In native Mac Studio, **Export → MP4** uses the local encoder for edits up to five minutes, 1080p and 24 fps, 24 inputs, 500 clips and 1 GiB of used source files. Unchanged MP4s can be saved directly. Use browser Studio for WebM and separate camera tracks.

**WAV** exports stereo audio at 44.1 kHz with a 4 GiB file limit. **GIF** is available for timelines up to 30 seconds. **Editable project** creates a private archive with every original file and named version. Keep this backup separate from the rendered movie you share.

## Organize and review

Use **Select recordings** to move a group into a folder, archive them or move them to the bin. Remove a folder to return its contents to the library root. Archive and Bin keep the local files. Permanent deletion removes local project media. Revoke shared copies separately.

Press ⌘K or Ctrl+K to find a page, folder or project. Use the arrows and Enter to open a result. Search recordings also matches notes, tags, guide steps and transcript words. Add comma-separated tags under **Notes**.

## Publish from web Studio

Check the finished video, including any burned-in captions. In **Share → Who can watch**, choose an audience before publishing.

| Audience | Who can view |
| --- | --- |
| Unlisted | Anyone with the link and optional password. This is the default. |
| Private | Signed-in members of the publishing workspace. Available with configured workspace access. |
| Public | Anyone can find the video in the public library, read the discussion and embed the player. |

Set **Link expires** and **Show download button**. Hiding the button cannot prevent a viewer from saving playable media. **Include searchable transcript** shares caption text separately from any captions already visible in the video. Review the chapter titles and select **Publish link**.

Keep the tab visible during upload. Reopen **Share** to resume a staged upload with its original settings. If the project has changed, discard the unfinished upload before publishing a new cut. If you closed the window during finalisation, check **Shared links** first.

In **Shared links**, select **Edit shared link** to change the title, message, chapters, download button or comment access. Under **Brand and call to action**, enter a brand name, button label and HTTPS destination. **Copy embed code** is available for public links. To change the audience, revoke the old link and publish again. Revocation deletes the shared copy and its feedback.

When counting is enabled, opens include repeat reads. Playback starts, finishes and action clicks count once each per review page load and exclude embedded players. These totals cannot identify unique viewers. Reactions use one choice per browser cookie. See [sharing and access controls](api.md) for roles, limits and retention.

## Ask for a decision

In **Share**, add one specific question such as “Can we publish this version?” A viewer can approve or request changes. A pinned comment can point to the relevant place in a frame. The first accepted decision ends that round. Everyone with the link and access can see the current response. Open **Shared links** to filter by status, read the history or start another round. The guest name is self-reported, so use this for informal review.
