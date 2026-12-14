# RC3 archive exports

## Save a picture sequence

Open **Export** in browser Studio and scroll to **Still images**. Choose an interval, PNG or JPEG and a size. Source size keeps the movie renderer’s normal size, capped at 3840 × 2160 for landscape content. The button shows the image count. Keep the dialog open until the download starts. Closing the dialog or selecting **Cancel images** discards the unfinished archive.

- Interval exports start at zero and advance by 1, 5, 10, 30 or 60 seconds until the last frame. Choose a longer interval for more than 10,000 images.
- **One per chapter** uses the picture position saved in each guide step. It skips unchecked pictures and audio-only steps. Each filename includes a sequence number and the chapter title. Guide instructions and pin markers stay private.
- Hiding a guide picture only affects chapter selection. Interval exports and movies can still show that moment. Add a privacy mask or cut sensitive material from the timeline before exporting.
- The renderer applies the movie’s masks, zoom and camera timing. Images are staged one at a time in browser storage. Studio estimates space up front and rechecks before batches of disk writes, allowing a 256 MiB reserve when the browser reports a quota. Some browsers publish a fixed estimate, so a disk write can still fail. The writer verifies every image checksum and decodes the first and last pictures at the requested dimensions before offering a ZIP. A shortage of space or a failed check ends the export and leaves the project unchanged.

## Save a movie with its text files

Finish a **Precise MP4** or **Precise WebM**. In the completed export card choose **Save with captions**, **Save with chapters** or **Save with captions and chapters**. The action appears when the exported timeline has captions or chapters. Keep that card open until downloading finishes.

The ZIP contains the exact rendered movie, SRT and WebVTT files when captions exist, and a text file listing chapter times and titles when chapters exist. Later edits do not change an earlier movie’s text. The ZIP excludes original sources, other versions, guide instructions, pins and project notes.

Caption files include the transcript even if burned-in captions are off. Studio asks before including common email and credential patterns detected in the text. Review the original captions and titles for private details before sharing. Detection misses some sensitive data. The ZIP itself is unencrypted.

## Integration and recovery

The archive writer from `eb2e8c3` stores compressed media without recompressing it. It uses UTF-8 filenames, CRC-32, ZIP64 sizes, offsets and end records as required. It adds no runtime dependency. Duplicate names receive numeric suffixes. Long names are shortened and directory separators are removed.

Both movie and image rendering use Studio’s indexed decoder, camera timing and fallback renderer. Recovery keeps the existing IndexedDB job snapshots and per-job and per-file Web Locks. A new tab checks whether another tab owns a job and rechecks its journal entry before calling it interrupted. This covers completion between the two checks. The original tab keeps the file available for **Save again** until dismissal or tab closure. A later launch clears unlocked staged files. A closed movie export can restart from its recorded edit. Interrupted image sequences must be requested again.

Use a current browser on localhost or HTTPS for origin-private storage and Web Locks. Large exports require sufficient browser storage. Without Web Locks, simultaneous tab recovery is unverified and automatic cleanup is disabled. Avoid concurrent exports in that environment.

## Focused integration evidence

[Export controls](evidence/rc3/export-light.png) and the [completed caption bundle](evidence/rc3/caption-bundle-light.png) show the built-in **Edit your captions** project in Chromium. The capture run checked the desktop dialog and the downloaded movie’s SHA-256 against the bundled copy. The same dialog had no horizontal overflow at 320 and 375 CSS pixels. These viewport checks used desktop Chromium.

The [archive check log](evidence/rc3/archive-checks.txt) records independent ZIP reads, browser comparisons, an interrupted-job race before and after the fix, and quota fault injection. [Movie export memory measurements](rc3-memory.md) cover the shared rendering pipeline.

## Reproduce the checks

Install the project dependencies, Playwright browsers, Python 3, FFmpeg and Info-ZIP, then run the following from the repository root.

```sh
npm run build
node --experimental-strip-types --test tests/zip.mjs
npx playwright test tests/e2e/stills.spec.mjs
```

The archive tests include 65,540 entries and a sparse zero-filled entry of 4 GiB plus 12,345 bytes. Python independently checks the large entry’s CRC and reads the file after it. Available free space and maximum download size depend on the user’s device. The browser checks use the real two-second joined MP4 fixture and compare decoded pixels, movie hashes and timed captions. They exercise omitted guide pictures, cancellation, overlapping tabs and recovery at completion. A Chromium-only fault test lowers the actual origin quota after encoding the first image. One run supplies the exact quota through the estimate API. The other uses Chromium’s default estimate. Both check for discarded files, released locks and no download. Cases needing unavailable codecs or storage APIs must be reported separately. Real-device transfer of multi-gigabyte downloads and extraction in native Windows and macOS archive utilities still require device testing.
