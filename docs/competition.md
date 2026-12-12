# Competitor workflow benchmark

Reviewed on 12 December 2026. These are documented capabilities from vendor pages and project maintainers. The comparison uses the same three tasks for every product. It does not measure speed, accuracy or plan availability. A missing capability in a cell means it was outside the evidence reviewed. There is no claim of product parity.

| Reference | Capture a walkthrough | Fix a mistake or hide information | Hand off the result | Test this in Ownvero |
|---|---|---|---|---|
| [Loom](https://www.loom.com/) · [Atlassian](https://www.atlassian.com/software/loom) | Screen, bug context and agent prompts with interaction details | Trim and join clips, text and drawing overlays | Embedded video, captions, comments and Jira handoff | Confirm a bug report omits browsing activity and credentials unless specifically selected and reviewed |
| [Screen Studio](https://screen.studio/guide) · [Sharing](https://screen.studio/guide/shareable-links) | macOS display, window or area, webcam, notes and system audio | Cursor smoothing, manual and automatic zooms, masks and dynamic camera layouts | Local export or browser link after export, viewer comments | Compare mask placement and motion between preview and encoded frames at every cut |
| [Tella](https://www.tella.com/) | Web, desktop and extension recording with independent camera and screen tracks | Revise the transcript, rearrange layouts, remove pauses | Up to 4K at 60 fps, embed, password option and team editing | Move the face camera after capture and verify the screen behind it survives |
| [Cap](https://cap.so/) · [Deployment](https://github.com/CapSoftware/Cap/blob/d4e17ef1597520afa69b5f93b9a54dc5841599cd/README.md) | Upload during capture or record isolated sources locally | Auto zoom, local transcription and privacy masks | Password, reactions, timestamped comments, self-hosting and S3 | Interrupt network mid-transfer, reload and check the offset, playback and revocation |
| [Screenity](https://github.com/alyssaxuu/screenity/blob/e9abefcaa486b4d8e530a3bd12f9b6deecbf42bf/README.md) | Chromium extension, region, tab, camera and offline local capture | Live drawing, click emphasis, page blur, crop and cuts | MP4, WebM or GIF. Self-loaded version is local only. Hosted links are a separate offering | Record and recover a take after closing the extension tab offline |
| [Zight](https://zight.com/) | Video, screenshot or GIF and recipient recording requests | Screenshot markup and blur, generated steps | Upload during capture, then share a link | Measure when a recipient can play the first frame. Check access after revocation |
| [Descript](https://www.descript.com/screen-recording) · [Editor](https://www.descript.com/) | Screen, webcam and microphone | Transcript-driven video editing, multitrack audio and AI editing tools | Export or send a link | Remove one sentence, undo it and check subtitle timing against the original |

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
