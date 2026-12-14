# Keeping and restoring Studio edits

## Name a cut

Open **Edit history** in [Studio](studio.md). Enter a unique version name and choose **Save version**. Wait for **Saved locally** before leaving. A version includes clip order, trims, keyframes, masks, captions, chapters, styling, track timing and audio processing. Project notes, title, tags and folder remain shared. The original media stays in one local project.

Use the pencil to rename a version. **Restore** puts the saved cut on the timeline and adds one undo step. **Undo** returns to the cut you had open. Deleting a named version requires confirmation and cannot be undone. The last 40 editing steps are independent of the 50 named versions. Redo lasts until a new edit or the end of the session.

Use **Export → Editable project** for a private backup. The file contains named versions and **all originals**, including masked, replaced or trimmed content. The archive limit is 8 MB for the manifest, excluding media. Large transcripts repeated across versions can reach it before the version limit. Keep backups private and reopen them with this release or newer. Older editors may ignore new mix settings and linked track replacements. Local projects and named versions disappear if browser data is cleared.

When two tabs edit the same local project, the first committed change wins. The other tab reports **Save failed** and keeps its unsaved cut open. Use **Export → Editable project** before leaving to preserve those edits, then reopen the library. An editable backup requires the source media to remain available. Studio does not merge conflicting edits automatically.

## Reconnect or update media

1. In **Media**, choose **Relink source** on the video, camera or audio you want to change. Select a playable replacement of the same kind, at least as long as the original.
2. For an available source, **Update current cut** keeps the original in Media and connects all matching clips or linked tracks in the current edit to the new file. **Undo** or restoring a saved cut restores its previous connections. The replacement counts toward the editable archive's 100-source limit.
3. When fragments are missing, **Reconnect all versions** repairs the broken source across saved cuts and undo history. Any remaining fragments go to recovery in the library. Incomplete media may be undecodable. The repair cannot be undone. Studio validates the replacement and commits the new media, timeline and history together.
4. Recheck all cuts, transcripts, privacy masks and captions before sharing. Studio cannot verify that a different file has the same content or framing. An interrupted export still refers to its original source IDs. Start a new export after repairing missing media.

## Align separate tracks

For a recording with separate tracks, expand **Canvas → Linked tracks → Track timing**. Enter a whole number from −5000 to +5000 milliseconds and press Enter. A positive number delays a track. For example, if speech arrives 120 ms before the matching picture, enter **120** for the microphone. If the camera lags by 80 ms, enter **−80** for the camera.

These defaults apply to all files of the same role in the current cut. To adjust one microphone, camera or shared audio file separately, open **Individual files** and enter a whole number from −10000 to +10000 ms. This value replaces its role default. Entering zero keeps the original source clock even when the default changes. Clear the field and press Enter to follow the default again. A replacement file inherits the timing of the source it replaces in the affected cuts.

Timing is applied to each linked source before the timeline cuts. Outside the available track duration, sound is silent and the camera overlay disappears. Moving a track can expose material from just before or after a trim. Check each boundary and regenerate captions as necessary. Preview and standard real-time export follow browser playback clocks. Use WAV or frame-by-frame export for deterministic mixdown. A fixed offset cannot correct accumulating clock drift.

## Opening alternate v1 projects

RC3 reads both formats of v1 editable archives and local projects. Earlier per-file offsets in seconds become millisecond adjustments under **Individual files**. Studio carries these values through version restore, undo, relinking and archive import, including changes to the internal file IDs. The existing role defaults retain their ±5 second range. Imported file adjustments retain the full ±10 second range. Mixing both formats of per-file timing in the same edit, referring to unknown tracks or exceeding the limits causes archive import to fail.

Some previous builds allowed same-named versions with different IDs. Studio preserves both edits and adds a numeric suffix to later duplicates, skipping names already in use. Duplicate IDs and duplicate names without legacy IDs are rejected. Local conversion leaves the on-disk record intact until an ordinary save. Keep a private backup before using the converted project in another editor. Older builds may ignore the new timing fields.

Use [Sound in browser exports](rc3-audio.md) for optional delivery processing. Profiles leave the project mix, file timing and named versions unchanged.

## Verification on Linux

On 14 December 2026, Chromium 156 and the independent FFmpeg decoder reproduced these two-second reference cuts. The fixture uses the repository's red and blue test video and generated mono impulses. The acceptance limit for the decoded impulse times is 2.5 ms. These measurements cover deterministic edits, not a live device clock.

| Export checked with FFprobe | Requested impulse positions | Measured by FFmpeg |
| --- | --- | --- |
| MP4 with H.264 and Opus, speech delayed 300 ms and shared audio advanced 250 ms | 0.550 s, 1.250 s | 0.550 s, 1.250 s |
| WebM with VP9 and Opus, legacy job retried after replacing the microphone | 0.750 s, 1.500 s | 0.750 s, 1.500 s |

RC3 imported a separate alternate v1 archive with a delayed microphone and camera, advanced shared audio and two versions named Draft. The browser preview showed the expected camera frame. FFmpeg measured the precise MP4 impulses at 0.550 s and 1.250 s. Restoring Draft (2) moved both audio tracks outside the cut by ±10 seconds and the exported WAV carried no impulses. Undo restored the earlier timing.

The WAV samples matched the requested positions at 44.1 kHz. With a 500 ms camera delay, Chromium decoded the expected red camera over the blue screen at 1.2 s in the preview and exported MP4. The retry test also checks the old microphone impulse at 0.250 s is absent. To repeat after building the app, install FFmpeg on PATH and run the following commands.

```sh
node --experimental-strip-types --test tests/versions.mjs tests/track-time.mjs tests/legacy-project.mjs
npm run test:e2e -- studio-versions
```
