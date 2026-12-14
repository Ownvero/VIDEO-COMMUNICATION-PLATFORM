# A first edit in Ownvero Studio

## Shorten a take

Start with **Try Smart edit** in the web or extension recorder. This opens a local copy of a 16-second recording of Studio with four timed captions. No screen or microphone permission is needed. On your own project, review any captions first. The optional [local speech engine](transcription.md) can draft them from your edited audio.

1. Choose **Smart edit**. The picture analysis looks for concentrated changes in up to 180 sampled frames, skipping masked areas and clips with existing zoom keys when suggesting targets. It does not collect clicks, keystrokes or browser history. A cursor, blinking control or animated background can draw its attention to the wrong place.
2. Use **Original** and **Edited** to compare the same moment. Select the time for a short playback around an edit. Clear any individual zoom or pause you want to keep unchanged. A silent demonstration may still carry information. Quiet sections crossing existing captions or markers are protected. Sound analysis skips source inputs over ten minutes or 150 MiB and requires decodable audio.
3. Keep **Frame the video** for a styled border when available. **Draft a guide** suggests up to 12 starting points from captions, cuts and changes of scene when there are no existing chapters. Without a transcript these can be simple numbered positions. Review the labels before use.
4. Choose **Apply edits**. A single Undo restores the previous timeline. Under Canvas, use **Fade in and out** to ease the volume at both ends of the finished movie. Check the beginning and end at normal listening volume.

## Make a guide someone can follow

Press **M** in Studio to add a chapter at the playhead. Open **Guide** to work through the steps. **Start** controls where someone jumps in the video. **Still** controls which result they see in a picture. For a settings change, start just before the click and pick a frame after the result appears. Choose **Add pin** and click the detail. Write a short action and the expected result. Save to retain the steps as chapters in the editable project.

**Export guide** opens a review of the current draft. Check every picture, title and instruction. The image uses Studio framing and masks, including overlays and any visible camera picture. Exclude sensitive images individually. Recheck the pictures and pins after any changes to framing or timing. Download HTML for an offline, printable checklist with embedded pictures or Markdown for text and timestamps. Save the guide separately to keep your edits in Studio. Neither export includes raw media or private project notes.

Sharing video is a separate action. **Include chapter titles and times** starts off. Review and edit those public titles in Share. Step instructions and guide pins stay in the project. Captions can be distributed separately or burned into the picture, so check both choices.

## Explore the editing tools

In the web or extension library, open **Practice projects**. On a phone, use **Quick actions** to find this page. The empty library also shows three starting points. Each opens a new editable copy of a locally bundled movie with captions and instructions under Notes. It stays in your library until you delete it. The sample clips contain sound.

1. Open **Trim and split clips**. Select the first clip. Drag its right edge to the start of the second caption. The magnet snaps to the playhead and caption boundaries. Turn it off or hold Alt while dragging for fine control. Use Undo to restore the whole gesture.
2. Click the timeline ruler, then use **Split** to divide the selected clip. Drag a clip onto another to reorder them. On touch screens use **Move clip left** and **Move clip right**. The In and Out fields are seconds in the original recording. Zoom the timeline to reach small handles.
3. Open **Style your canvas**. Choose a style, change the aspect ratio and adjust padding. Use the bookmark to keep one design in this browser profile. It saves the frame, colours, ratio and caption appearance. Your words, masks and source video stay separate.
4. With the video paused, choose **Zoom to a point** next to the player and click a detail. Studio adds four editable keyframes to ease in, hold and ease out. Scrub back to preview the move. Leave a gap of at least 0.4 seconds between existing keys.
5. Try **Edit your captions**. Click a caption on the timeline to jump to it, open **Captions** to change the words, and choose a style with **Burn into video** enabled. Export SRT or VTT to keep the words separate. **Cut this section** removes the matching part of the timeline.
6. Choose **Edit history** to restore one of the last 40 edits. Undo and the current timeline persist together. Redo lasts only for the open editing session. Restoring a timeline does not change project notes or remove imported media.

## Prepare a real recording

Use **Import** or drop one or more files into the library. A single file opens in Studio. A batch creates individual projects. In Studio use **Import clip** for another file in the same timeline. **Insert after clip** and **Replace selected clip** work with media already in that project. Replacing a clip drops its caption intersections. Review the new timing or undo the change.

Choose **Draw privacy mask** and drag over the video. A mask follows the unzoomed source coordinates across every clip. Adjust the sliders under Canvas. Review every scene and listen for private details. A mask added in Studio is reversible. Raw filmstrip thumbnails, project copies and individual source files can still show the original. To cover a fixed area before the main track is stored, use the [recording controls](recording.md).

### Choose an export

**Precise MP4** and **Precise WebM** (under *Frame-accurate movie* in **Export**) draw every frame of the timeline with the preview's drawing code and encode it locally with WebCodecs. There is no length limit. The export runs in the background: the dialog closes, a tray in the corner shows progress and an estimate of the time left, and you can keep editing. The export uses the timeline as it was when you started it.

- **Settings.** Choose the format, size (source size, 720p, 1080p, 1440p or 4K), frame rate (24, 30 or 60 fps), quality and **Sound**. Your choice is remembered in this browser profile. The line under the settings says which encoder will be used (hardware or software), which sound codec, and roughly how large the file will be. If this browser cannot produce the combination, it says why and the button stays disabled. Ownvero never quietly lowers the size or frame rate.
- **Sound in MP4.** MP4 uses AAC where the browser can encode it. Browsers without an AAC encoder (Chromium on Linux, for example) put Opus in the MP4 instead, and the dialog says so. Some older players, including QuickTime on older macOS, cannot play Opus in MP4. Choose WebM, or export from a browser with AAC.
- **Storage.** The movie is written to this site's private browser storage while it is made, so long exports do not need to fit in memory. Ownvero checks the available space first and refuses with the amount needed. Exports over 4 GiB are supported.
- **Checks.** Before the file is saved, Ownvero reads it back: it counts the pictures in the file, checks the sound track's length, plays it in the browser, decodes pictures at the start, middle and end, and decodes sound at both ends. **Checks passed** lists what was verified. If a check fails, nothing is saved and the tray shows why.
- **Interruptions.** **Cancel export** stops the job and discards the partial file. If the tab closes or crashes mid-export, the tray shows the job as interrupted when you return. Choose **Export again** to start it from the beginning. Partial files are removed automatically. Opening Studio in a second tab leaves an export running in the first tab alone.
- **Captions bundle.** When the timeline has captions or chapter marks, a finished export offers **Save with captions (ZIP)**: the movie with matching SRT and VTT files and a chapter list. The chapter list has times and titles only. Guide instructions and pins stay out.
- **Missing sound.** If any sound input cannot be decoded, Studio asks before omitting **all** audio. Cancel to check the source instead.

**Sound** applies the same processing to precise movies and to **WAV**:

| Choice | What it does |
| --- | --- |
| Original sound | The mix as you hear it in the preview. |
| Clear voice (-16 LUFS) | Gentle compression, then loudness normalised to -16 LUFS, a common level for online video and podcasts. |
| Clear voice, less noise (-16 LUFS) | As above, with light reduction of steady background noise such as fan hum or hiss. |
| Podcast, strong clean-up (-16 LUFS) | Stronger compression and noise reduction for rough recordings. Listen for artefacts. |
| Broadcast loudness (EBU R128, -23 LUFS) | Loudness normalisation only, to the EBU R128 broadcast target. |

Loudness is measured with the ITU-R BS.1770-4 method (EBU R128 gating). Peaks are kept below -1 dBFS, so a very quiet recording with loud peaks may stay below the target; the finished export reports the measured and reached loudness. Loudness choices read the whole mix once before rendering, which adds an audio-only pass. Noise reduction is designed for speech: a sound that stays completely steady for more than about a second and a half, such as a held musical note, is treated as noise. Use **Original sound** or **Broadcast loudness** for music.

**Still images** saves pictures from the timeline as a ZIP of PNG (exact) or JPEG (smaller) files: one every second, 5, 10 or 30 seconds, every minute, or one per chapter using the picture the guide shows. They come from the same renderer as precise movies, so masks, zoom, framing and track timing match the movie. Images are written to private browser storage one at a time, and the archive is read back and its first and last images decoded before it is saved. Up to 10,000 images. Keep the dialog open until the download starts; closing it cancels.

**WebM** and standard **MP4** buttons render edits in real time with the browser's recorder. Playback and encoder delays can alter timing across cuts, so use them for quick drafts and keep Studio in the foreground. **WAV** mixes the sound sample-accurately, with the chosen Sound processing, up to about 6 hours 45 minutes (the WAV format's 4 GiB limit). GIF is offered for timelines up to 30 seconds.

In native Mac Studio, **Export → MP4** uses the local encoder for edits up to five minutes, 1080p and 24 fps, 24 inputs, 500 clips and 1 GiB of used source files. Unchanged MP4s can be saved directly. To continue elsewhere, export **Editable project** and import that private file in browser Studio. Check the rendered file before publishing.

## Keep versions and fix timing

**Versions** in the inspector saves the current timeline, canvas, captions, chapters and track timing under a name. Versions refer to this project's media and take almost no space. **Restore** replaces the open edit with the saved one; Undo returns to the edit you had. The newest 50 versions are kept. Versions travel inside **Editable project** archives.

When a recording has separate camera, microphone or shared-audio tracks, **Canvas → Linked tracks** shows a timing slider for each track of the selected clip's recording. Positive values play that track later, negative values earlier, in 10 ms steps up to two seconds either way (archives accept up to ten). The setting changes only the edit: preview, WAV, standard exports and precise movies all use it, and the original files are untouched. Where the shift moves a track past the start or end of its file, the track is silent there and the camera picture is hidden.

**Replace media file** on a source in the asset list swaps the file behind that source while keeping every clip, link, offset and version that uses it. Use it to bring back a better copy of a recording or to repair a source. Studio refuses a file that is shorter than any clip or version needs, or that has no picture when the source had one (and the reverse). Check the timeline after replacing: a different file at the same times may contain different content.

## Organize and review

Use **Select recordings** to move a group into a folder, archive them or move them to the bin. Remove a folder to return its contents to the library root. Archive and Bin keep the local files. Permanent deletion removes local project media. Revoke shared copies separately.

Press ⌘K or Ctrl+K to find a page, folder or project. Use the arrows and Enter to open a result. Search recordings also matches notes, tags, guide steps and transcript words. For an existing publication open **Shared links**. Edit the title, message, chapters, downloads or comment access while keeping the same link. Reactions use one choice per browser cookie. Viewer names are self-reported. Only publish a reviewed video and a transcript you intend to distribute.

## Ask for a decision

In **Share**, add one specific question such as “Can we publish this version?” A viewer can approve or request changes. A pinned comment can point to the relevant place in a frame. The first accepted decision ends that round. Everyone with the link and access can see the current response. Open **Shared links** to filter by status, read the history or start another round. The guest name is self-reported, so use this for informal review.
