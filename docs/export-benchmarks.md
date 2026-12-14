# Export benchmarks

**Ownvero 0.4.0-rc.1 · 14 December 2026** · [Measurements](evidence/export.json) · [Independent sync checks](evidence/sync.txt) · [Live recording trials](performance.md)

The ten-minute 720p30 MP4 contained all 18,000 frames. The one-hour 360p24 MP4 contained all 86,400. The greatest sampled flash-to-burst difference in each was 0.021 ms. Across the separate [16-file synchronization suite](media-compatibility.md), the largest error against the expected source timing was 1.1042 ms. All measurements used the 2.5 ms acceptance limit.

## Measured output

These are individual runs on a shared Linux x86-64 host limited to four CPU cores and 16 GiB, with Chromium 156.0.8078.79, Node 24.22.3, FFmpeg and FFprobe 7.1.5. The browser used software video encoding and on-disk output for the video cases. MP4 used H.264, WebM used VP9 and sound used Opus except where specified.

| Source and output | Frames | Render s | Speed | Peak RSS MiB | CPU % | File MiB | Max A/V ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10 min 720p30 MP4 | 18,000 | 544.26 | 1.10× | 1832.4 | 50.0 | 2.74 | 0.021 |
| 30 min 360p24 MP4 | 43,200 | 696.19 | 2.59× | 1398.5 | 37.5 | 3.37 | 0.021 |
| 60 min 360p24 MP4 | 86,400 | 674.11 | 5.34× | 1968.9 | 64.2 | 6.73 | 0.021 |
| 10 s 1080p30 MP4 | 300 | 18.06 | 0.55× | 1157.9 | 55.0 | 0.15 | 0.000 |
| 10 s 2160p30 MP4 | 300 | 25.38 | 0.39× | 1455.5 | 113.8 | 0.37 | 0.000 |
| 10 s 720p30 motion MP4 | 300 | 17.00 | 0.59× | 1078.0 | 44.9 | 2.68 | 0.000 |
| 60 s 720p30 MP4 | 1,800 | 40.05 | 1.50× | 1062.6 | 75.1 | 0.29 | 0.000 |
| 60 s 720p30 WebM | 1,800 | 94.79 | 0.63× | 1193.5 | 37.1 | 0.25 | 0.000 |
| 20 s 720p30 MP4 | 600 | 31.40 | 0.64× | 1144.6 | 29.5 | 0.13 | 0.000 |
| 20 s 720p30 WebM | 600 | 29.13 | 0.69× | 1277.3 | 48.9 | 0.16 | 0.000 |
| 20 s stereo PCM WAV | — | 2.50 | 8.01× | 1068.3 | 61.0 | 3.36 | — |
| 10 s four-track MP4 | 300 | 8.93 | 1.12× | 1085.9 | 29.5 | 0.07 | 0.021 |
| 12 s MP4 with 3 s gap | 360 | 2.73 | 4.39× | 1073.1 | 74.0 | 0.06 | 1.021 |
| 5 s silent MP4 | 150 | 0.80 | 6.23× | 1041.3 | 63.4 | 0.14 | — |

### Interpreting the numbers

- Render time covers the application’s export and validation. The JSON includes separate wall times around browser import, export and return of the result. Speed is program duration divided by render time. Higher means faster.
- CPU is derived from Chromium’s process counters relative to elapsed wall time. One fully used logical core is 100%. Processes that exit between samples can be missed. Once per second the harness summed process RSS, which can count shared pages more than once and miss brief peaks. The hour run recorded 660 samples and ended at 1,366.4 MiB.
- The host ran other tests concurrently and benchmark priorities varied. The 30-minute run got less CPU than the hour run. The first ten-minute result was 806.90 s at 1,100.5 MiB peak. A later run with packet read-ahead and batched output took 544.26 s at 1,832.4 MiB. Workload and code changed between measurements, so this comparison cannot isolate the effect of either change.
- The long runs use a dark synthetic picture, single-frame flashes and aligned audio bursts. They exercise media clocks, frame counts, codec queues and disk writes with minimal visual complexity. The separate moving pattern used FFmpeg testsrc2. A real high-motion 4K recording can require far more CPU and storage. No long 4K workload or physical capture is certified here.
- Encoded output is written in 256 KiB blocks to origin-private storage with backpressure. The memory fallback caps the encoded payload at 128 MiB. Decoders use packet windows and discard stale frame data. Sample indexes and container metadata still grow with packet count. These measurements do not establish a constant bound on the browser’s total memory.

## Validation and recovery

For long files the generator lays out the video grid and FFprobe checks the PTS of every input frame. Audio is encoded as one stream to avoid recurring Opus priming. FFmpeg decodes windows around the start, middle and end using absolute timestamps and compares the flash and decoded burst. The [first hour attempt](evidence/hour-before.txt) failed at 3,599 seconds. Its input lost 1 ms at each repeated segment. Reconstructing the input timestamps corrected the fixture. The export assertion remained unchanged.

The large-file trial streamed real encoded packets with legal H.264 filler through the production MP4 writer. The final file measured **4,534,378,557 bytes** and used 64-bit chunk offsets. Chromium reopened the file, checked its size and all 270 samples in the video index, then matched the original compressed image at offset 4,517,584,546. FFprobe reported nine seconds. FFmpeg decoded two frames at each of 0, 4.5, 8.5 and 8.9 s. This checks file structure and reads beyond 4 GiB. It does not measure encoding 4 GiB of unique footage or uploading that much data.

The recovery case passed all nine checks. It exercised preflight refusal, a quota exception injected after writing started, cancellation, cleanup of partial files, preservation of the source, an active export in another tab, orphan removal after the real tab closed, retry snapshot restoration and journal removal. A Studio retry starts at the beginning of the saved version. There is no unattended render after the browser exits.

### Reproduction

Use a clean checkout with the dependencies and browser described in [RESUME.md](../RESUME.md), FFmpeg with libvpx, libopus and libx264, FFprobe and Linux ps. Allow over 9 GiB of free temporary space for the large-file case and additional headroom for browser storage. Run the commands sequentially on an otherwise idle machine for comparisons.

```sh
npm run verify:sync
npm run bench:export -- --only 20s-mp4,20s-webm,20s-wav,1080p,4k,multitrack,paused,silent,recovery
npm run bench:export -- --only 60s-mp4,60s-webm,motion
npm run bench:export -- --only 4gib
npm run bench:export -- --only 10m-mp4
npm run bench:export -- --only 30m-mp4
npm run bench:export -- --only 60m-mp4
```

The [raw JSON](evidence/export.json) retains the earlier runs in `b10`, `short`, `big` and `recovery`. The table uses `ten`, `long30`, `hourfinal`, `medium` and `more`. The large-file result is `bigbrowser`. The measurements span integration milestones. The 103-test Node run and browser regression are tracked separately in the [readiness report](release-candidate.md).
