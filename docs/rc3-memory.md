# Export memory and timing in RC3

## What changed

The two branches handled packet I/O differently. The secondary branch read a fresh Blob slice for each compressed packet and queued a separate OPFS write for each output packet. At 24 fps with 20 ms Opus packets, a 30-minute file has about 133,200 packets. The consolidated exporter keeps the primary branch's 256 KiB packet windows in `FrameReader` and `StreamReader`, and coalesces small disk writes into 256 KiB blocks. The readers release their windows on close. A packet larger than a window can still require a larger read.

The diskless fallback had a separate problem. Its 128 MiB limit counted visible bytes, while the retained packet views could keep much larger buffers alive. It now copies just the submitted bytes into at most 512 owned 256 KiB blocks. Finishing or discarding releases the staging references. The limit covers staged encoded bytes. Creating a final Blob, decoding source media and building sample indexes can still consume additional memory.

### Diskless results

In a [reproducible Node test](evidence/rc3/export-buffer-retention.txt), 266,400 writes submitted 24-byte views of new 256-byte buffers. After garbage collection the old sink had gained 65.04 MiB of ArrayBuffers and 53.77 MiB of JS heap. With packed blocks the increases were 6.25 MiB and 0.019 MiB. Both outputs contained 6,393,600 bytes and had the same SHA-256. This experiment measures retained application buffers under deliberately adverse view sizes.

A separate [Chromium export](evidence/rc3/export-diskless.txt) forced the actual diskless sink. FFprobe counted 300 H.264 frames and Opus audio in the 2,811,952-byte, 10-second moving 720p30 MP4. FFmpeg found the flash and tone aligned at 1, 5 and 9 seconds.

## D-021 investigation

Three isolated browser runs used exactly the same 1,800-second 640×360 VP9/Opus input and the primary branch's MP4 benchmark settings. The [1,028 samples](evidence/rc3/export-memory-profile.json) cover rendering through the first observation of 100% frame progress. They exclude the subsequent file validation and garbage collection. These are diagnostic runs. Full validation is a separate step.

The table compares median anonymous resident memory in the largest renderer, in MiB, within three intervals of the movie. The first tenth includes codec startup, so the comparison starts at three minutes.

| Application | 3–6 min | 15–18 min | 27–30 min | Late minus early |
| --- | ---: | ---: | ---: | ---: |
| Secondary `942b3ba` | 107.4 | 143.9 | 186.9 | +79.5 |
| Primary `b1f1941` | 112.7 | 116.0 | 112.2 | −0.6 |
| Primary with per-packet audio and video reads restored in isolation | 92.1 | 132.4 | 171.3 | +79.2 |

To isolate the effect of the read path, the third run replaced the two packet reads in `src/frames.ts` and `src/pcm.ts` with individual Blob slices and array-buffer reads in a temporary checkout. The disk writer still used the primary branch's batching. This reproduced the growth pattern. During those same intervals the third run's median used JS heap rose from 3.35 to 4.51 MiB. The retained solution is the existing packet window in both readers. RC3 adds regression checks against returning to per-packet I/O.

The diagnostics sampled Linux `RssAnon` and Chromium `Runtime.getHeapUsage` about every 1.5 seconds, grouped by exporter progress. The source SHA-256, per-sample values and all ten interval medians are in the JSON. Host load and profiling overhead differed, so these observations cannot isolate execution speed or identify a specific allocator inside Chromium.

[Separate checks after rendering](evidence/rc3/export-profile-checks.json) found 43,200 frames and at most 0.021 ms of A/V skew in each output. The secondary and restored-per-packet MP4 files also matched byte for byte. The primary diagnostic output had already been removed before hashing. One explicit collection **after** the diagnostic exports reduced anonymous renderer memory from 193.6 to 49.8 MiB on the secondary, 95.2 to 42.9 MiB on the primary, and 157.5 to 47.7 MiB on the restored read path. The diagnostic trace did not yield per-allocator attribution. Production exports and the long release benchmarks do not force garbage collection.

## Long exports

The release benchmarks ran revision `2e1e286` in isolated browser processes with Node 24.22.3, Chrome for Testing 160.0.8195.19 and FFmpeg 7.1.5. The hour test reused the finished input from a [low-priority attempt](evidence/rc3/export-60m-low-priority.txt) stopped before the first progress marker during integration. That earlier attempt has no export result. The completed test retained the input SHA-256, exact harness diff and every source frame timestamp check.

| Input and log | Frames | Render s | Speed | Blob slices | Disk writes | Peak PSS MiB | Peak heap MiB | Max A/V ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [60 min 360p24](evidence/rc3/export-60m.txt) | 86,400 | 440.68 | 8.17× | 73 | 19 | 990.04 | 22.41 | 0.021 |
| [30 min 360p24](evidence/rc3/export-30m.txt) | 43,200 | 138.20 | 13.02× | 41 | 10 | 909.15 | 17.47 | 0.021 |
| [10 min 720p30](evidence/rc3/export-10m.txt) | 18,000 | 183.53 | 3.27× | 29 | 10 | 828.58 | 9.57 | 0.042 |

All three runs produced every expected frame. Across the nine timing windows the largest source-relative placement errors were 1.042 ms for audio and 0 ms for video.

As contention varied, aggregate renderer anonymous memory also varied. In the hour run the median rose from 147.94 MiB during 10–20% of elapsed browser time to 291.31 MiB during 90–100%. The final reading was 244.43 MiB. During the same elapsed-time ranges of the half-hour run, the medians were 196.08 and 222.40 MiB and the final reading was 192.30 MiB. These comparisons use wall time across all renderers. The controlled diagnostic comparison above uses media progress and the largest single renderer. The per-packet I/O pattern is absent in the release tests. Total process memory varies with the workload and the browser's allocation and collection behaviour.

## Reproduction and gates

Run on Linux with Node 24, project dependencies, Playwright Chromium, FFmpeg with libvpx, libopus and H.264 support, FFprobe and `ps`. Use a fresh browser for each duration to avoid counting retained pools from an earlier job.

```sh
node --test tests/export-memory.mjs
npm run bench:export -- --only diskless
npm run bench:export -- --only 10m-mp4
npm run bench:export -- --only 30m-mp4
npm run bench:export -- --only 60m-mp4
```

- The 360p long tests require real disk output and a count of browser Blob slices and OPFS writes below one per four video frames for each operation. Their highly compressible fixtures make this a sensitive regression test for per-packet I/O. This count limit does not apply to arbitrary high-bitrate sources.
- The harness takes process samples about once per second, records the full tree breakdown at start, peak PSS and end, and keeps a trend about every five seconds. Summed RSS can count shared pages repeatedly. Linux proportional set size (PSS) apportions shared pages among processes. The renderer column sums anonymous resident memory across the browser's renderers. Missing PSS measurements are reported as null. Page V8 heap, backing storage and embedder storage are separate CDP counters. These overlap process memory and should not be added to PSS.
- Each output pulse must still pass the absolute 2.5 ms A/V test and flash placement check. RC3 also decodes the matching input pulse and checks the audio and video positions independently against that source, within 2.5 ms and 2 ms respectively. Video uses integer microsecond PTS and audio uses integer sample timestamps at 48 kHz. The generated inputs place flashes on the frame grid and avoid repeated Opus priming. An absent marker fails the test.
- These runs use low-motion synthetic long fixtures, software encoding and a shared host. Results cover the exercised configuration only. Index and mux tables still scale with packet count. The measurements do not certify constant memory use, two-hour exports, hardware codecs, prolonged 4K motion or a different browser's allocator.
