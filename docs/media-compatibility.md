# Media compatibility

**Ownvero 0.4.0-rc.1 · 14 December 2026 · Linux x86-64**

Use recent desktop Chromium for the widest tested workflow. Use HTTPS or loopback for recording. Screen, window, tab and system audio choices come from the operating system and browser. Automated capture used generated media and browser test devices. No physical devices or Apple, Windows or mobile hardware were attached.

## Browser results

| Engine | Tested successfully | Constraints |
| --- | --- | --- |
| Chromium 156.0.8078.79 | Generated VP8 and VP9 camera/display capture, separate Opus tracks, interrupted recordings, Studio, OVR1, local transcription, hosted links, H.264/Opus MP4, VP9/Opus WebM, WAV, GIF and long disk-backed exports | No WebCodecs AAC encoder here. VP8 lost frames under load. This installation blocked test extension loading. |
| Chrome for Testing 160.0.8195.19 | Integrated Chromium suite including MV3 offline capture, local project and review journeys, permission denial, edited speech and export readback | Isolated automated profile with generated devices. Managed extension policy still applies on users’ machines. |
| Firefox 162.0 | Studio practice project, local persistence, archive download, WAV, WebM, precise MP4 with Opus, publication and review | Initial scrubbing of an interrupted Mac MP4 can be clamped to the first edit. Use Chromium for that preview. Native picker and long exports unqualified. |
| WebKit WPE 27.2 with GStreamer | Studio, archive, WAV, precise H.264/AAC MP4, publication with WebCodecs, review, file recovery during upload | No MediaRecorder in this build. Ephemeral storage needed binary chunks and an in-memory export fallback. Processed preview can be silent. Direct local import of the original VP8 walkthrough was unreliable. Test Safari separately. |

All three engines exercised the same [editing journey](evidence/browsers.txt). It checks widths of 320, 375 and 1,380 CSS pixels, theme persistence, split, autosave, reload, undo, redo, and the actual downloaded OVR1 manifest and media length. [Sharing](evidence/sharing.txt) and [audio](evidence/audio.txt) have separate runs. The WebKit multipart test used a valid MP4 instead of the original capture WebM and verified the same byte equality and retry assertions. See [open defects](../DEFECT_REGISTER.md).

## Deterministic output

[Sixteen files](evidence/sync.txt) were exported from eight inputs in Chromium and independently inspected with FFmpeg and FFprobe. Both columns show the largest absolute timing error against the corresponding source references, in milliseconds. The gate is 2.5 ms for every pulse. Audio onset relative to the flash is also preserved when the input deliberately offsets the tracks.

| Source and edit | H.264 + Opus MP4 | VP9 + Opus WebM |
| --- | ---: | ---: |
| Fractional 30 fps WebM presentation ticks | 0.7705 | 1.1042 |
| WebM trimmed at 2 s | 0.5000 | 0.0208 |
| MP4 with Opus pre-skip | 0.0000 | 0.5000 |
| MP4 with AAC and B-frames | 0.0205 | 0.5205 |
| MP4 with 33 ms picture offset | 0.3250 | 0.5000 |
| Stream-copied WebM starting at 2 s | 0.5000 | 0.0208 |
| WebM with 2 s discontinuity | 0.5000 | 1.0000 |
| Variable frame rate WebM | 0.5000 | 1.0000 |

See [benchmarks](export-benchmarks.md) for frame counts, sustained throughput, a three-second pause, multiple streams, silent output and the large-file boundary. Optical or acoustic delay in real webcams, drivers and speakers requires a calibrated live test.

## Choosing an interchange format

- Prefer H.264/AAC MP4 for older players when the browser provides AAC. Check the export dialog. H.264/Opus MP4 played in the tested browsers and decoded in FFmpeg. Some QuickTime versions lack MP4 Opus support.
- WebM with VP9 or VP8 and Opus is useful for current browsers. WebM container support alone does not guarantee a particular codec, timestamp pattern or damaged recording will play.
- Use WAV for lossless stereo interchange at 44.1 kHz. Use GIF for short silent clips. SRT and WebVTT carry text and timing.
- OVR1 is the editable backup. It contains original recordings, notes and earlier cuts, including material hidden by masks or trims. Keep it private.
- WebCodecs capability probes express what the browser accepts. No physical hardware encoder was independently identified. Review a decoded test movie on each intended playback device.
