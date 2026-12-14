# Keeping and restoring Studio edits

## Name a cut

Open **Edit history** in [Studio](studio.md). Enter a unique version name and choose **Save version**. Wait for **Saved locally** before leaving. A version includes clip order, trims, keyframes, masks, captions, chapters, styling, track timing and audio processing. Project notes, title, tags and folder remain shared. The original media stays in one local project.

Use the pencil to rename a version. **Restore** puts the saved cut on the timeline and adds one undo step. **Undo** returns to the cut you had open. Deleting a named version requires confirmation and cannot be undone. The last 40 editing steps are independent of the 50 named versions. Redo lasts until a new edit or the end of the session.

Use **Export → Editable project** for a private backup. The file contains named versions and **all originals**, including masked, replaced or trimmed content. The archive limit is 8 MB for the manifest, excluding media. Large transcripts repeated across versions can reach it before the version limit. Keep backups private and reopen them with this release or newer. Older editors may ignore new mix settings and linked track replacements. Local projects and named versions disappear if browser data is cleared.

## Reconnect or update media

1. In **Media**, choose **Relink source** on the video, camera or audio you want to change. Select a playable replacement of the same kind, at least as long as the original.
2. For an available source, **Update current cut** keeps the original in Media and connects all matching clips or linked tracks in the current edit to the new file. **Undo** or restoring a saved cut restores its previous connections. The replacement counts toward the editable archive's 100-source limit.
3. When fragments are missing, **Reconnect all versions** repairs the broken source across saved cuts and undo history. Any remaining fragments go to recovery in the library. Incomplete media may be undecodable. The repair cannot be undone. Studio validates the replacement and commits the new media, timeline and history together.
4. Recheck all cuts, transcripts, privacy masks and captions before sharing. Studio cannot verify that a different file has the same content or framing. An interrupted export still refers to its original source IDs. Start a new export after repairing missing media.

## Align separate tracks

For a recording with separate tracks, expand **Canvas → Linked tracks → Track timing**. Enter a whole number from −5000 to +5000 milliseconds and press Enter. A positive number delays a track. For example, if speech arrives 120 ms before the matching picture, enter **120** for the microphone. If the camera lags by 80 ms, enter **−80** for the camera.

Timing is applied to each linked source before the timeline cuts. The setting applies to that role throughout the cut. Outside the available track duration, sound is silent and the camera overlay disappears. Moving a track can expose material from just before or after a trim. Check each boundary and regenerate captions as necessary. Preview and standard real-time export follow browser playback clocks. Use WAV or frame-by-frame export for deterministic mixdown. A fixed offset cannot correct accumulating clock drift.
