# Find a recording and keep a private copy

The browser library lives in the profile and site where you recorded. A different browser, port, hostname or extension can have a separate library. If a project appears to be missing, return to the original profile and address before clearing anything. The server’s [backup and restore procedure](operations.md) covers the hosted service. Back up local projects separately.

## Find the right moment

1. Open **Library**. If you remember the folder or tag, choose it first. On narrow screens use **Folders and tags**. For older projects check **Archive** or **Bin**.
2. Click the search field above your recordings, or press **Ctrl + /** on Windows and Linux or **⌘ + /** on Mac. Enter part of a title, a tag, source name, folder, note, chapter, guide step or caption. Search uses the current edit and stays on this device.
3. Choose a timestamped excerpt to open Studio at that chapter or caption. A phrase spanning two captions opens at the first one. **Enter** in a single-result search opens the first timed match when available. **Back to library** keeps your query. Use **Escape** in the search field to clear it.
4. For a shortcut from another library view, open **Quick actions** with **Ctrl + K** or **⌘ + K**. Search for a page, folder, action or active recording. Use the arrows and **Enter** to choose.

**Select recordings** works on the current results. Changing the query clears the selection. When two tabs try to change the same folder list, an older change can be refused. Check the refreshed library and retry. If an import finishes after its destination folder disappears, look in **Library**.

## Back up and restore

1. Choose **Local storage** in the header. Compare local media sizes with the browser’s storage estimate, if available. The estimate includes site data such as cached files and can differ from physical free space.
2. When offered, select **Request persistent storage** to ask the browser to keep projects under storage pressure. Browser permission rules vary. Clearing site data, deleting a profile or removing the extension can still erase recordings.
3. Choose **Recording options → Download editable backup**. In Studio use **Export → Editable project**. Keep the resulting `.ownvero` file in a private, backed-up location. It contains original media, including material hidden by later cuts and masks, private notes and named versions. Distribute a reviewed [rendered video or viewing link](studio.md) instead.
4. Select **Import** and open the backup. Verify the restored copy plays, check the beginning and end, and inspect its timeline and versions before removing any originals. Existing publication links and their comments stay on the server. Deleting a local project leaves those links active until revoked.
5. For a tab crash during recording, follow [Recover a take](recording.md#recover-a-take) before trying to free space or starting over.

## Review on a phone

Tap the movie to start or pause playback. Use the scrubber, chapter arrows and speed menu to revisit a step. If the publisher included captions, open **Transcript**, find a phrase and select a line. A chapter or transcript selection returns the video to view. Use **Fullscreen** when offered. For a frame-specific comment, choose **Pin on video** and tap the relevant point. A keyboard user can position the pin with the arrow keys and press **Enter**.

## Verification scope on 14 December 2026

The Linux Playwright runs used Chromium, Firefox and WebKit. All three completed the library search, backup and multi-tab checks across the integration milestones. The backup test compared the archived source byte for byte against the original MP4 and imported it as a second project. Firefox left its native persistent-storage prompt pending in headless mode. The test checked that a second request was disabled. Grant and denial from that prompt need an interactive check.

The mobile journey uploaded the 16-second MP4 walkthrough to a temporary local service, opened the viewing link and revoked it after testing. It checked the layout at 320, 360, 375, 390, 414 and 430 CSS pixels, exercised touch input, keyboard seeking, captions, chapter and transcript navigation, and checked that the movie returned to view. Chromium entered fullscreen at 844 × 390 in landscape. Firefox expanded to its 1366 × 768 host display. The Linux WebKit build reported the Fullscreen API unavailable. Chromium axe-core 4.14.1 scans found zero violations in the 320-pixel discussion, 390-pixel chapters and transcript, and fullscreen views after correcting the chapter button name.

These are browser automation results. Validate on physical iOS and Android devices with the deployed codecs and network, including rotation, safe areas, on-screen keyboards, native fullscreen, VoiceOver and TalkBack. The checks do not establish mobile recording support.

Run these checks from a built source checkout with Playwright browsers installed. Set `OWNVERO_AXE` to the local axe-core script for the additional Chromium scans. Screenshots are written to `output/playwright/`.

```sh
node --experimental-strip-types --test tests/library-search.mjs
for browser in chromium firefox webkit; do
  OWNVERO_BROWSER="$browser" npx playwright test \
    tests/e2e/library-search.spec.mjs tests/e2e/library-storage.spec.mjs \
    tests/e2e/library-concurrency.spec.mjs tests/e2e/mobile-review.spec.mjs
done
```
