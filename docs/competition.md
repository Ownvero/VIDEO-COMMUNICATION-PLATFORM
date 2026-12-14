# Competitor workflow benchmark

Initial review on 12 December 2026. These are documented capabilities from vendor pages and project maintainers. The comparison uses the same three tasks for every product. It does not measure speed, accuracy or plan availability. A missing capability in a cell means it was outside the evidence reviewed. There is no claim of product parity.

| Reference | Capture a walkthrough | Fix a mistake or hide information | Hand off the result | Test this in Ownvero |
|---|---|---|---|---|
| [Loom](https://www.loom.com/) · [Atlassian](https://www.atlassian.com/software/loom) | Screen, bug context and agent prompts with interaction details | Trim and join clips, text and drawing overlays | Embedded video, captions, comments and Jira handoff | Confirm a bug report omits browsing activity and credentials unless specifically selected and reviewed |
| [Screen Studio](https://screen.studio/guide) · [Sharing](https://screen.studio/guide/shareable-links) | macOS display, window or area, webcam, notes and system audio | Cursor smoothing, manual and automatic zooms, masks and dynamic camera layouts | Local export or browser link after export, viewer comments | Compare mask placement and motion between preview and encoded frames at every cut |
| [Tella](https://www.tella.com/) | Web, desktop and extension recording with independent camera and screen tracks | Revise the transcript, rearrange layouts, remove pauses | Up to 4K at 60 fps, embed, password option and team editing | Move the face camera after capture and verify the screen behind it survives |
| [Cap](https://cap.so/) · [Deployment](https://github.com/CapSoftware/Cap/blob/d4e17ef1597520afa69b5f93b9a54dc5841599cd/README.md) | Upload during capture or record isolated sources locally | Auto zoom, local transcription and privacy masks | Password, reactions, timestamped comments, self-hosting and S3 | Interrupt network mid-transfer, reload and check the offset, playback and revocation |
| [Screenity](https://github.com/alyssaxuu/screenity/blob/e9abefcaa486b4d8e530a3bd12f9b6deecbf42bf/README.md) | Chromium extension, region, tab, camera and offline local capture | Live drawing, click emphasis, page blur, crop and cuts | MP4, WebM or GIF. Self-loaded version is local only. Hosted links are a separate offering | Record and recover a take after closing the extension tab offline |
| [Zight](https://zight.com/) | Video, screenshot or GIF and recipient recording requests | Screenshot markup and blur, generated steps | Upload during capture, then share a link | Measure when a recipient can play the first frame. Check access after revocation |
| [Descript](https://www.descript.com/screen-recording) · [Editor](https://www.descript.com/) | Screen, webcam and microphone | Transcript-driven video editing, multitrack audio and AI editing tools | Export or send a link | Remove one sentence, undo it and check subtitle timing against the original |

## Public workflow review on 14 December 2026

The linked first-party walkthroughs describe the steps below. The review did not include signed-in sessions, recording from a vendor app, performance measurements or a plan comparison. No competitor assets or application code are included in Ownvero.

| Workflow and source | What the user does | Design and verification implications for Ownvero |
| --- | --- | --- |
| [Loom library](https://support.atlassian.com/loom/docs/navigate-your-library/) | Search by title, tag or spoken phrase. Find personal videos in the library even when also posted in a workspace. | Make the local scope visible. Search local captions and keep archived projects and the bin out of the active results. Show where to manage existing links before erasing local files. |
| [Screen Studio recording flags](https://screen.studio/guide/recording-flag) and [captions](https://screen.studio/guide/captions) | Mark an important instant during capture. Return to it on the timeline. Select a local transcription model and language, then correct the generated text. | Use chapter times and the current caption track as navigable parts of a recording. After a cut, open the edited position. Never search an older draft transcript by default. |
| [Tella command menu](https://www.tella.com/help/tips/command-menu) | Use the platform shortcut, find an action by keyword, select it with the arrows and press Enter. Escape cancels. | Let people find a project from a caption when its title is unknown. Keep direct library search available on a touch screen. Test command selection with no results and with focus in an input method editor. |
| [Descript drive search](https://help.descript.com/add-and-manage-media/search-your-drive) | Find matching moments, preview an excerpt and click a transcript result to enter the file at the relevant point. | Show the actual words and timestamp. Keep the phrase local, treat punctuation literally and make recovery of the previous search easy when returning from Studio. |
| [Guidde document editor](https://help.guidde.com/en/articles/9997243-the-document-editor) | Switch from Video to Document, navigate to a step in the contents and adjust the instructions independently. Hide a step in the document while keeping the underlying video. | Include written step details in local search. Keep them distinct from captions and check the recipient-facing video and guide separately for private text and images. |
| [OBS Studio quick start](https://obsproject.com/kb/quick-start-guide) | Run hardware-aware setup, add sources, confirm levels on the mixer and make a short test recording. | Require observable input and output checks. Show actual capture warnings, retain recoverable source bytes and verify playback before an important take. A successful preflight cannot predict sustained frame rates. |

See the [source and licence register](references.md) for implementation review. Run the following comparison separately on real machines before making comparative claims.

## Design choices in 0.3

- [Screen Studio’s auto zoom](https://screen.studio/guide/auto-zoom) uses click locations. Ownvero samples image changes locally, so imported MP4s can also get suggestions. The trade-off is that animation can look like an important interaction. Play or reject each target.
- [Descript’s gap controls](https://help.descript.com/hc/en-us/articles/10164807277453-Adjusting-word-gaps-in-bulk) let an editor review gaps. In Ownvero, listen to each suggested pause cut in context and undo the entire set together. The detector uses quiet audio and timing boundaries. It cannot infer the speaker’s intent.
- [Loom workflows](https://support.atlassian.com/loom/docs/use-ai-workflows) turn recordings into written steps with screenshots. Ownvero uses existing captions and timeline landmarks to draft a guide. The editor controls the exact picture independently of chapter timing, can point out a detail and can exclude any picture. Use the offline checklist when the recipient needs instructions without access to the source video.

## Repeatable comparison for a release candidate

1. Use the same machine, browser version and stable network. Record their versions, display scale, power state, product build and plan. Use a test account and synthetic material for every vendor.
2. Record a 60-second 1080p30 walkthrough with a moving clock, synchronised flashes and beeps at the ends, a short correction, a marked sensitive rectangle and an optional camera. Repeat with the network disconnected. Log unsupported conditions separately.
3. Count actions to start and deliver a playable link to a clean browser profile. Measure source acceptance to first frame separately from time spent in the permission picker. Record stop to first remote playback, transfer bytes, dropped frames, A/V offset, peak memory and export wall time. Report raw runs and median of five, separating cold and warm starts.
4. Cut the correction and mask the rectangle. Inspect the rendered frames around the cut and search caption text for the synthetic secret. Revoke access, test a fresh range request and note any retained offline copy. Delete shared fixtures.
5. Repeat the synchronisation check at 60 minutes and exercise two-hour recovery on each claimed platform. These runs remain pending until there are comparable traces. The short task cannot validate long-session targets.
