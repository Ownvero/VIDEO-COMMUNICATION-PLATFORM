# Measure a screen recording

Use this local instrument alongside the [platform checklist](../docs/platforms.md#common-evidence-required-for-release) for [macOS](../docs/macos.md), [Windows](../docs/windows.md) or browser capture. It reads the source frame number from the decoded picture. A file reporting 30 fps can still contain repeated frames.

From the repository root, use Node 22.22 or later and FFmpeg and FFprobe 7.1.5 with libx264 and AAC on your path. Use a fresh destination for each generated target.

```sh
node --test native/test-measure-capture.mjs
node native/measure-capture.mjs make target.mp4 7200 30 1080
node native/measure-capture.mjs check target.mp4 7200 30 1080
```

The arguments after the path are duration in whole seconds (5–14,400), rate (30 or 60) and picture height (720, 1080 or 2160). A short trial helps check setup. **Checking the generated target only tests the instrument.**

1. Match the target to a 16:9 display, refresh rate and recording preset. Play it locally at original size and speed with no letterboxing. Pause on the first frame, enter fullscreen and hide transport controls. Disable microphone, overlays, notifications and other audio. Select system sound. Start with low speaker volume. The pattern has moving bars and a small flash with a 660 Hz tone each second.
2. Start recording before playback. Play the complete target once, hold the last frame and stop recording. Retain the unedited result. Check the actual recording with the original target parameters.

```sh
node native/measure-capture.mjs check recording.mp4 7200 30 1080 > report.json
```

3. Check the exit code as well as the JSON. A failed check exits nonzero. Missing tracks, decoder errors and invalid inputs can fail before a report is written. The checker measures the first video and audio streams. Repeat separately for every preset, platform and encoder. Record device, driver, player, output codec, resource use, temperatures and any recorder warnings. Keep reports with the exact build and file hashes.

The upper strip encodes rate, a 20-bit index, a modulo-13 checksum and an end marker. Unreadable source images count against distinct coverage unless the same image is recovered elsewhere. Pre-roll and post-roll can add unreadable pictures or repeats of the first and last index. Inspect these counts. A pass requires matching dimensions, both endpoints, ordered frames, under 1% missing and under 1% extra interior repeats. The source rate inferred between first and last flash must be within 1% of nominal. Every expected pulse must pair. Peak absolute offset, drift from the first pulse to second 3,600 (or the final pulse on shorter trials) and final drift must each be below 50 ms. Positive offsets mean audio arrives later.

This measures the complete playback and capture path. Independently check player drops, display timing and system audio routing before attributing loss to the recorder. Periodic tones can hide a whole-cycle shift. Verify the start and end independently. Test detailed motion, microphones, cameras, separate tracks, interruptions and recovery separately. The [deterministic export tests](../scripts/verify-sync.mjs) retain their 2.5 ms limit.

## Instrument checks on 14 December 2026

Linux, Node 24.22.3 and FFmpeg 7.1.5 generated and decoded five seconds at each combination of 720p, 1080p and 2160p with 30 and 60 fps. All six checks recovered every distinct picture (150 or 300), paired all four markers and measured a peak offset of 0.02 ms and zero drift. The regression accepted a common one-second pre-roll with held endpoints. It rejected a size mismatch, 75 repeated pictures in a 150-picture file, delayed audio, progressive drift and a muted track. These checks cover generated files only. Two-hour recordings, device timing and recorder performance remain unverified.
