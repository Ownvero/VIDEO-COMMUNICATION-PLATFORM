# Media compatibility

**Ownvero 0.4.0-rc.2 · 14 December 2026 · Linux x86-64**

Use recent desktop Chromium for the widest tested workflow. Use HTTPS or loopback for recording. Screen, window, tab and system audio choices come from the operating system and browser. Automated capture used generated media and browser test devices. No physical devices or Apple, Windows or mobile hardware were attached.

## Current preview and export changes

The [targeted playback log](evidence/preview-rc2.txt) records the Linux test engines, inputs and runs. At `64d6475`, Chromium and Firefox each passed seven checks. WebKit passed six and stopped a direct VP8 preview at 0.163 seconds under load. Increasing the indexed audio block from 250 ms to one second in `170a548` preserved the timing guard and passed all seven on a WebKit rerun. Firefox also passed the three playback checks with the longer block. The earlier browser and synchronisation tables below remain the baseline.

| Case | Behaviour on this candidate | Scope and limits |
| --- | --- | --- |
| D-027 · Mac pause and resume | If the media element reports just the first edit and the movie header confirms the full edit list, Studio can use indexed video and PCM. Direct seeking to 1.6 seconds of the two-second Mac test movie shows the blue segment. Seeking back shows red. The filmstrip has a separate decoder. | Requires a standalone source with supported WebCodecs video and sound. Other players and different edit-list layouts need separate testing. |
| D-028 · VP8 with alpha | A playback-only browser can index the original capture and draw a poster and frames without asking its native media player to open the file. The exportable project retains the original bytes. | This path targets complete two-track VP8 and Opus captures with a millisecond time base, up to 150 MiB and ten minutes. The preview is **opaque**. Review transparent areas before distributing a rendered file. Test other WebM variants separately. |
| D-029 · intermittent silent preview | Supported short standalone recordings on playback-only engines use the same indexed PCM timeline as deterministic export. The output clock drives picture selection and the player schedules one second of audio ahead. | The repeat test taps real processed samples after play, pause and seek. It measures Web Audio output before a virtual sound device. Physical speaker routing, Bluetooth latency, long and linked recordings still need checks. |
| Encoder availability | A hardware preference can be rejected after the browser advertises support. Studio keeps the first keyframe out of the movie until the encoder accepts it. If startup fails, it retries the same settings with a software preference or browser default. | The test injects a rejected startup request and uses a real fallback encoder. Browser support flags do not identify the physical encoder. A failure after output begins still requires restarting the export. |

On Firefox and Safari release builds, repeat the direct seek and listen for both tones in `tests/native-fixture.mp4`. In Studio enable the compressor, play, pause, seek past the join, play and rewind. Compare the final video, first and last filmstrip frames, WAV and a downloaded movie. Use real microphones and speakers for acoustic synchronisation checks. Import `public/walkthrough.webm` directly, then archive and reopen the project. Record the browser, operating system, graphics driver and selected audio output with the result.

## Previous browser results · 0.4.0-rc.1

| Engine | Tested successfully | Constraints |
| --- | --- | --- |
| Chromium 156.0.8078.79 | Generated VP8 and VP9 camera/display capture, separate Opus tracks, interrupted recordings, Studio, OVR1, local transcription, hosted links, H.264/Opus MP4, VP9/Opus WebM, WAV, GIF and long disk-backed exports | No WebCodecs AAC encoder here. VP8 lost frames under load. This installation blocked test extension loading. |
| Chrome for Testing 160.0.8195.19 | Integrated Chromium suite including MV3 offline capture, local project and review journeys, permission denial, edited speech and export readback | Isolated automated profile with generated devices. Managed extension policy still applies on users’ machines. |
| Firefox 162.0 | Studio practice project, local persistence, archive download, WAV, WebM, precise MP4 with Opus, publication and review | Initial scrubbing of an interrupted Mac MP4 can be clamped to the first edit. Use Chromium for that preview. Native picker and long exports unqualified. |
| WebKit WPE 27.2 with GStreamer | Studio, archive, WAV, precise H.264/AAC MP4, publication with WebCodecs, review, file recovery during upload | No MediaRecorder in this build. Ephemeral storage needed binary chunks and an in-memory export fallback. Processed preview can be silent. Direct local import of the original VP8 walkthrough was unreliable. Test Safari separately. |

All three engines exercised the same [editing journey](evidence/browsers.txt). It checks widths of 320, 375 and 1,380 CSS pixels, theme persistence, split, autosave, reload, undo, redo, and the actual downloaded OVR1 manifest and media length. [Sharing](evidence/sharing.txt) and [audio](evidence/audio.txt) have separate runs. The WebKit multipart test used a valid MP4 instead of the original capture WebM and verified the same byte equality and retry assertions. See [open defects](../DEFECT_REGISTER.md).

## Previous deterministic output · 0.4.0-rc.1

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
