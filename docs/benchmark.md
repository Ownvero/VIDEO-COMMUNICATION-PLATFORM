# Export benchmark

Measured on 14 December 2026 with [scripts/bench-export.mjs](../scripts/bench-export.mjs) on branch `claude/festive-cori-fqhjz4` (export engine as of commit 79577ff). Every figure below was read from the script's `BENCH` output lines; nothing is estimated.

## Host and conditions

- Linux 6.18 x86_64 VM, 4 vCPU, 15 GiB RAM, no GPU. Chrome for Testing 158 (headless) at `/opt/pw-browsers/chromium`, FFmpeg 6.1.1.
- No hardware video encoder is exposed to Chromium here, and this Linux Chromium has no AAC encoder: every movie used software H.264 (openh264) or VP9 with **Opus** sound. Results for AAC and hardware encoders are not measured.
- The host was shared. Other work (agent workstreams, test suites, a Linux capture rig) ran during some runs, so timings are indicative. The same 10-minute export took 139.1 s, 114.7 s and 98.7 s in three runs.
- Fixtures are generated with FFmpeg: VP9/Opus WebM with a white flash and a 1 kHz burst at the same instants. Long fixtures join a 60 s segment with FFmpeg's concat demuxer (stream copy).

```sh
OWNVERO_CHROMIUM=/opt/pw-browsers/chromium LANG=C.UTF-8 node scripts/bench-export.mjs --quick
OWNVERO_CHROMIUM=/opt/pw-browsers/chromium LANG=C.UTF-8 node scripts/bench-export.mjs --only 10m-mp4,30m-mp4,60m-mp4
```

## How sync is judged

At each sync point the script finds the first bright frame and the first loud sample in the export **and in the source**, using FFmpeg with absolute timestamps. Two checks must pass:

- **Sound placement:** the exported burst is within ±5 ms of the source's burst. This catches drift and offsets in the audio path.
- **Picture placement:** the exported flash is on the frame a player presents for the source flash, within ±2 ms. A constant-frame-rate export shows, at each output frame time, the latest source frame at or before it.

The raw *flash minus burst* difference is also reported. It is 0 when source frames fall on the output grid. When they do not (the concat-joined long fixtures start their video 7 ms late and gain about 8 ms per joined segment), it includes up to one output frame of grid quantisation: up to 33 ms at 30 fps and 42 ms at 24 fps. An earlier version of the script compared against nominal times and wrongly failed these runs ([D-013](../DEFECT_REGISTER.md)).

## Results

Final runs on commit 79577ff plus the benchmark corrections (quick tier, then long tier). *Speed* is media seconds per wall-clock second. *Peak RSS* is the whole Chromium process tree; the idle tree used about 1,260 MiB.

| Scenario | Output | Duration | Wall time | Speed | Peak RSS | Frames (ffprobe) | Sound error (max) | Picture error (max) | Flash − burst |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 20 s MP4 | 1280×720 30 fps H.264 + Opus | 20.008 s | 4.19 s | 4.78× | 1,310 MiB | 601 | 1 ms | 0 ms | 0, 0, 0 ms |
| 20 s WebM | 1280×720 30 fps VP9 + Opus | 20.008 s | 4.13 s | 4.85× | 1,430 MiB | n/a | 1 ms | 0 ms | 0, 0, 0 ms |
| 20 s WAV | PCM16 stereo 44.1 kHz | 20.008 s | 0.45 s | 44.6× | 1,268 MiB | n/a | n/a | n/a | n/a |
| 60 s MP4 | 1280×720 30 fps | 60.008 s | 10.41 s | 5.77× | 1,351 MiB | 1,801 | 1 ms | 0 ms | 0, 0, 0 ms |
| 60 s WebM | 1280×720 30 fps | 60.008 s | 9.78 s | 6.13× | 1,425 MiB | n/a | 1 ms | 0 ms | 0, 0, 0 ms |
| Screen, camera, mic and system tracks | 640×360 30 fps MP4 | 10 s | 2.29 s | 4.36× | 1,339 MiB | 300 | 0 ms | 0 ms | 0.02 ms each |
| Recording with a 3 s pause | 640×360 30 fps MP4 | 12 s | 1.62 s | 7.41× | 1,335 MiB | 360 | 1.3 ms | 0 ms | −0.33, 1.02, 1.00 ms |
| Silent (explicit consent) | 640×360 30 fps MP4, no sound | 5 s | 0.41 s | 12.3× | 1,326 MiB | 150 | n/a | n/a | n/a |
| 10 min MP4 | 1280×720 30 fps, light | 600 s | 114.65 s | 5.23× | 1,442 MiB | 18,000 | 1 ms | 0.33 ms | −26.33, −20, −20.98 ms |
| 30 min MP4 | 640×360 24 fps, light | 1,800 s | 171.84 s | 10.48× | 1,605 MiB | 43,200 | 1 ms | 0.33 ms | −34.67, −40, −10.98 ms |
| 60 min MP4 | 640×360 24 fps, light | 3,600 s | 430.06 s | 8.37× | 1,889 MiB | 86,400 | 1 ms | 0.03 ms | −34.67, −3, −20.98 ms |

Sync points: 1, middle and last second of each timeline (1, 10, 19 s for 20 s; 1, 330, 599 s for 10 min; 1, 930, 1,799 s for 30 min; 1, 1,830, 3,599 s for 60 min). At 3,599 s in the 60-minute export the burst was at 3,599.479 s and the source's at 3,599.480 s (the fixture's own offset after 59 joins): no drift over the hour.

### Other checks in the same runs

- **Over 4 GiB:** a real 4,534,378,557-byte MP4 (270 H.264 frames padded with filler NAL units, Opus sound) written by the same MovieWriter used `co64` chunk offsets and decoded without errors in FFmpeg at 0, 4.5 and 8.5 s. 17.4 s.
- **Storage refusal:** an export needing more space than available was refused before encoding: "Not enough browser storage for this export: about 100 TB needed, 9.8 GB available."
- **Orphan cleanup:** a partial file left by an interrupted job was removed on recovery.

### Memory

The JavaScript heap of the page peaked at 56.5 MiB in a 10-minute export and 84.4 MiB in a 30-minute export, starting from 2.2 MiB. This is consistent with the per-frame and per-packet tables, which grow linearly with duration. The process-tree RSS grows by roughly 10 MiB per output minute (1,442, 1,605 and 1,889 MiB peak for 10, 30 and 60 minutes), most of it outside the JavaScript heap. Its source has not been identified ([D-021](../DEFECT_REGISTER.md)). By linear extrapolation a two-hour export would peak near 2.5 GiB; that was not run.

## Re-run after the shared picture path

Still-image export moved the exporter's frame painter into `openPainter`, which the movie export now calls. A slip of this kind caused [D-012](../DEFECT_REGISTER.md), so the quick tier, the 4 GiB check and the 10-minute export were run again on the new code:

| Scenario | Wall time | Peak RSS | Sound error (max) | Picture error (max) |
| --- | --- | --- | --- | --- |
| 20 s MP4 | 3.92 s | 1,318 MiB | 1 ms | 0 ms |
| 20 s WebM | 3.31 s | 1,429 MiB | 1 ms | 0 ms |
| 20 s WAV | 0.48 s | 1,274 MiB | n/a | n/a |
| 60 s MP4 | 11.23 s | 1,342 MiB | 1 ms | 0 ms |
| 60 s WebM | 9.91 s | 1,426 MiB | 1 ms | 0 ms |
| Screen, camera, mic and system tracks | 1.38 s | 1,333 MiB | 0 ms | 0 ms |
| Recording with a 3 s pause | 1.16 s | 1,330 MiB | 1.3 ms | 0 ms |
| Silent | 0.32 s | 1,325 MiB | n/a | n/a |
| 10 min MP4 | 120.99 s | 1,449 MiB | 1 ms | 0.33 ms |
| >4 GiB MP4 | 16.53 s | n/a | n/a | n/a (4,534,378,557 bytes, `co64`, FFmpeg decoded at 0, 4.5 and 8.5 s) |

The recovery scenario failed once on this run. It made its "crashed" file with the live page's own sink, and that sink now holds a Web Lock, so cleanup correctly kept the file ([D-025](../DEFECT_REGISTER.md)). The scenario now writes the leftover file directly, as a dead page would, and also checks that a file a live page holds survives cleanup. Both checks pass. The 30 and 60-minute exports were not repeated.

## Where the memory goes

The benchmark records memory by Chromium process type from `/proc` (Linux only): anonymous, file-backed and shared-memory resident pages, proportional set size (PSS), and a 10-second series. On a 30-minute export (189 s):

- The renderer's shared memory rises from about 150 to 450 MiB in the first ten seconds and stays there, so it is a fixed pool.
- Renderer anonymous memory grows from 108 to about 282 MiB.
- The JS heap swings between 9 and 98 MiB as garbage collection runs. Its low point rises only to about 20 MiB.
- Total PSS goes from 543 to about 1,085 MiB. The summed RSS in the tables above counts shared library pages once per process, so it reads higher.

The cause of the anonymous growth is open ([D-021](../DEFECT_REGISTER.md)).

## Not measured

- AAC sound, hardware encoders, 1080p and 4K long exports, 60 fps long exports, WebM above 60 s.
- Two-hour exports, exports on macOS or Windows browsers, and real (non-synthetic) recordings.
- Throughput on a quiet dedicated machine; the figures above include contention.
- Capture drift during recording. This report covers export only; see [docs/linux.md](linux.md) for the Linux recorder's rig results and [performance.md](performance.md) for capture measurements.
