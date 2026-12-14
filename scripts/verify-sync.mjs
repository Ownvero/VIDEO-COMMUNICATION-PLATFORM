// Independent FFmpeg/ffprobe A/V timestamp alignment and sync verification harness.
// Tests StreamReader, FrameReader, and full exportMovie (MP4 & WebM) against
// FFmpeg ground truth across clean, stream-copied, offset, B-frame, paused-gap,
// and VFR fixtures.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "@playwright/test";
import esbuild from "esbuild";

const ff = (...args) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);

// Generate a reference fixture with simultaneous white visual flashes (1 frame)
// and 1 kHz audio bursts (30 ms) at pulseTimes.
export function makeCleanFixture(
  outFile,
  codecArgs,
  duration = 20,
  fps = 30,
  pulseTimes = [1, 5, 10, 15, 19],
) {
  const times = pulseTimes.filter((t) => t < duration - 0.1);
  const vExpr = times
    .map(
      (t) =>
        `between(t,${(t - 0.0005).toFixed(4)},${(t + 1 / fps - 0.0005).toFixed(4)})`,
    )
    .join("+");
  const aExpr = times
    .map(
      (t) =>
        `between(t,${t.toFixed(4)},${(t + 0.03).toFixed(4)})*0.8*sin(2*PI*1000*(t-${t.toFixed(4)}))`,
    )
    .join("+");
  ff(
    "-f",
    "lavfi",
    "-i",
    `color=c=0x101010:s=320x180:r=${fps}:d=${duration},drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:enable='${vExpr}',format=yuv420p`,
    "-f",
    "lavfi",
    "-i",
    `aevalsrc='${aExpr}|${aExpr}':s=48000:d=${duration}`,
    ...codecArgs,
    outFile,
  );
}

// Measure visual flash times and audio burst onset times independently with FFmpeg/ffprobe.
export function measureFile(file) {
  const probe = JSON.parse(
    execFileSync("ffprobe", [
      "-v",
      "error",
      "-show_streams",
      "-show_format",
      "-of",
      "json",
      file,
    ]),
  );
  const vInfo = JSON.parse(
    execFileSync("ffprobe", [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_frames",
      "-show_entries",
      "frame=pts_time,best_effort_timestamp_time",
      "-of",
      "json",
      file,
    ]),
  ).frames;
  const rawGray = execFileSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-i",
      file,
      "-fps_mode",
      "passthrough",
      "-vf",
      "scale=16:9,format=gray",
      "-f",
      "rawvideo",
      "-",
    ],
    { maxBuffer: 128 * 1024 * 1024 },
  );
  const frameBytes = 16 * 9;
  const flashes = [];
  let inFlash = false;
  for (
    let i = 0;
    i < vInfo.length && (i + 1) * frameBytes <= rawGray.length;
    i++
  ) {
    let sum = 0;
    for (let k = 0; k < frameBytes; k++) sum += rawGray[i * frameBytes + k];
    const mean = sum / frameBytes;
    const bright = mean > 120;
    if (bright && !inFlash) {
      flashes.push({
        frame: i,
        pts: Number(vInfo[i].best_effort_timestamp_time ?? vInfo[i].pts_time),
        mean: Math.round(mean),
      });
    }
    inFlash = bright;
  }
  const aStream = probe.streams.find((s) => s.codec_type === "audio");
  const vStream = probe.streams.find((s) => s.codec_type === "video");
  const aStart = Number(aStream?.start_time ?? 0);
  const vStart = Number(vStream?.start_time ?? 0);
  const bursts = [];
  if (aStream) {
    // Use -copyts / aresample=async=1:first_pts=0? No: decode raw PCM starting from aStart
    // AND check actual decoded audio frame PTS via ffprobe!
    const aFrames = JSON.parse(
      execFileSync("ffprobe", [
        "-v",
        "error",
        "-select_streams",
        "a:0",
        "-show_frames",
        "-show_entries",
        "frame=pts_time,nb_samples,best_effort_timestamp_time",
        "-of",
        "json",
        file,
      ]),
    ).frames;
    const rawPcm = execFileSync(
      "ffmpeg",
      [
        "-v",
        "error",
        "-i",
        file,
        "-ac",
        "1",
        "-ar",
        "48000",
        "-f",
        "f32le",
        "-",
      ],
      { maxBuffer: 128 * 1024 * 1024 },
    );
    const pcm = new Float32Array(
      rawPcm.buffer,
      rawPcm.byteOffset,
      rawPcm.byteLength / 4,
    );
    // Map contiguous PCM index -> actual container PTS using decoded audio frame table
    const firstAPts = aFrames.length
      ? Number(
          aFrames[0].best_effort_timestamp_time ?? aFrames[0].pts_time ?? 0,
        )
      : aStart;
    // Detect if audio frames have timestamp gaps
    let cumulative = 0;
    const segments = [];
    for (const f of aFrames) {
      const pts = Number(f.best_effort_timestamp_time ?? f.pts_time ?? 0);
      const ns = Number(f.nb_samples);
      segments.push({ pcmStart: cumulative, pcmEnd: cumulative + ns, pts });
      cumulative += ns;
    }
    const ptsForSample = (idx) => {
      // Binary search segments (if sample rate was already 48kHz)
      if (segments.length && Math.abs(cumulative - pcm.length) <= 4800) {
        let lo = 0,
          hi = segments.length - 1;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (segments[mid].pcmStart <= idx) lo = mid;
          else hi = mid - 1;
        }
        const s = segments[lo];
        return s.pts + (idx - s.pcmStart) / 48000;
      }
      return firstAPts + idx / 48000;
    };
    let cooldown = 0;
    for (let i = 0; i < pcm.length; i++) {
      if (cooldown > 0) {
        cooldown--;
        continue;
      }
      if (Math.abs(pcm[i]) > 0.05) {
        let j = i;
        while (j > 0 && Math.abs(pcm[j - 1]) > 0.01) j--;
        bursts.push({
          sample: j,
          time: ptsForSample(j),
          rawTime: firstAPts + j / 48000,
        });
        cooldown = 24000;
      }
    }
  }
  return {
    duration: Number(probe.format.duration),
    vStart,
    aStart,
    vFrames: vInfo.length,
    flashes,
    bursts,
  };
}

// Create a paused WebM fixture with an explicit 2.0-second timestamp gap at t = 4s
// (Segment 1: 0..4s with flash+beep at 1s and 3s; gap 4..6s; Segment 2: 6..10s with flash+beep at 7s and 9s)
function makePausedWebm(outFile) {
  ff(
    "-f",
    "lavfi",
    "-i",
    "color=c=0x101010:s=320x180:r=30:d=10,drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:enable='between(t,0.999,1.033)+between(t,2.999,3.033)+between(t,6.999,7.033)+between(t,8.999,9.033)',select='lt(t,4)+gte(t,6)',format=yuv420p",
    "-f",
    "lavfi",
    "-i",
    "aevalsrc='(between(t,1,1.03)*sin(2*PI*1000*(t-1))+between(t,3,3.03)*sin(2*PI*1000*(t-3))+between(t,7,7.03)*sin(2*PI*1000*(t-7))+between(t,9,9.03)*sin(2*PI*1000*(t-9)))*0.8':s=48000:d=10,aselect='lt(t,4)+gte(t,6)'",
    "-vsync",
    "passthrough",
    "-c:v",
    "libvpx-vp9",
    "-deadline",
    "realtime",
    "-g",
    "30",
    "-c:a",
    "libopus",
    "-b:a",
    "128k",
    outFile,
  );
}

// Create a VFR WebM fixture (alternating 10fps and 30fps regions with flashes+beeps at 1, 4, 7s)
function makeVfrWebm(outFile) {
  ff(
    "-f",
    "lavfi",
    "-i",
    "color=c=0x101010:s=320x180:r=30:d=9,drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:enable='between(t,0.999,1.033)+between(t,3.999,4.033)+between(t,6.999,7.033)',select='if(lt(t,3),1,eq(mod(n,3),0)+between(t,3.999,4.033)+between(t,6.999,7.033))',format=yuv420p",
    "-f",
    "lavfi",
    "-i",
    "aevalsrc='(between(t,1,1.03)*sin(2*PI*1000*(t-1))+between(t,4,4.03)*sin(2*PI*1000*(t-4))+between(t,7,7.03)*sin(2*PI*1000*(t-7)))*0.8':s=48000:d=9",
    "-vsync",
    "passthrough",
    "-c:v",
    "libvpx-vp9",
    "-deadline",
    "realtime",
    "-g",
    "30",
    "-c:a",
    "libopus",
    "-b:a",
    "128k",
    outFile,
  );
}

// For an intentionally delayed track, compare the *change* in offset with
// respect to the independently decoded source. Also check absolute timing so
// a matched shift, a duplicate pulse or a missing final pulse cannot pass.
function check(label, reference, pictures, sounds, from, until) {
  const flashes = reference.flashes.filter(
    (f) => f.pts >= from && f.pts < until,
  );
  const bursts = reference.bursts.filter(
    (b) => b.time >= from && b.time < until,
  );
  assert.ok(flashes.length > 1, label + " insufficient reference pulses");
  assert.equal(flashes.length, bursts.length, label + " source mismatch");
  assert.equal(pictures.length, flashes.length, label + " flash count");
  assert.equal(sounds.length, bursts.length, label + " burst count");
  let maxError = 0;
  for (let i = 0; i < flashes.length; i++) {
    const dv = pictures[i] + from - flashes[i].pts;
    const da = sounds[i] + from - bursts[i].time;
    const drift = Math.abs(da - dv) * 1000;
    const error = Math.max(Math.abs(dv) * 1000, Math.abs(da) * 1000, drift);
    assert.ok(error <= 2.5, label + " pulse " + i + " error " + error + " ms");
    if (Math.abs(flashes[i].pts - bursts[i].time) < 0.0025)
      assert.ok(
        Math.abs(pictures[i] - sounds[i]) <= 0.0025,
        label + " raw A/V error",
      );
    maxError = Math.max(maxError, error);
  }
  return +maxError.toFixed(4);
}

if (import.meta.main) {
  const dir = mkdtempSync(join(tmpdir(), "ownvero-sync-"));
  let browser;
  const bundle = await esbuild.build({
    stdin: {
      contents: `
        import * as exporter from "./src/exporter.ts";
        import * as pcm from "./src/pcm.ts";
        import * as demux from "./src/demux.ts";
        import * as frames from "./src/frames.ts";
        import * as model from "./src/model.ts";
        import * as store from "./src/store.ts";
        import * as sink from "./src/sink.ts";
        window.OWN = { exporter, pcm, demux, frames, model, store, sink };
      `,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    bundle: true,
    write: false,
    format: "iife",
  });

  try {
    const webm20 = join(dir, "clean20.webm");
    makeCleanFixture(webm20, [
      "-c:v",
      "libvpx-vp9",
      "-deadline",
      "realtime",
      "-g",
      "60",
      "-c:a",
      "libopus",
      "-b:a",
      "128k",
    ]);
    const mp4Opus20 = join(dir, "clean20-opus.mp4");
    makeCleanFixture(mp4Opus20, [
      "-c:v",
      "libx264",
      "-profile:v",
      "baseline",
      "-preset",
      "ultrafast",
      "-g",
      "60",
      "-c:a",
      "libopus",
      "-b:a",
      "128k",
    ]);
    const mp4AacB20 = join(dir, "clean20-aac-bframes.mp4");
    makeCleanFixture(mp4AacB20, [
      "-c:v",
      "libx264",
      "-profile:v",
      "main",
      "-bf",
      "2",
      "-preset",
      "ultrafast",
      "-g",
      "60",
      "-c:a",
      "aac",
      "-b:a",
      "128k",
    ]);
    const mp4Offset = join(dir, "offset-33ms.mp4");
    ff(
      "-itsoffset",
      "0.033333",
      "-i",
      mp4Opus20,
      "-i",
      mp4Opus20,
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-c",
      "copy",
      mp4Offset,
    );
    const webmSlice = join(dir, "slice-ss2.webm");
    ff("-ss", "2", "-i", webm20, "-c", "copy", "-copyts", webmSlice);
    const pausedWebm = join(dir, "paused.webm");
    makePausedWebm(pausedWebm);
    const vfrWebm = join(dir, "vfr.webm");
    makeVfrWebm(vfrWebm);

    const fractional = join(dir, "fractional.webm");
    makeCleanFixture(
      fractional,
      ["-c:v", "libvpx-vp9", "-deadline", "realtime", "-c:a", "libopus"],
      4,
      30,
      [32 / 30, 61 / 30, 92 / 30],
    );
    // Odd frame numbers at 60 Hz exercise timestamps that a 30 Hz
    // renderer would round away. Include a 24 Hz non-integer tick grid.
    const fast = join(dir, "fast60.webm");
    makeCleanFixture(
      fast,
      ["-c:v", "libvpx-vp9", "-deadline", "realtime", "-c:a", "libopus"],
      6,
      60,
      [61 / 60, 149 / 60, 301 / 60],
    );
    const film = join(dir, "film24.mp4");
    makeCleanFixture(
      film,
      ["-c:v", "libx264", "-profile:v", "main", "-bf", "2", "-c:a", "aac"],
      6,
      24,
      [25 / 24, 59 / 24, 121 / 24],
    );
    const cases = [
      ["fractional.webm", fractional, "video/webm", 4],
      ["clean20.webm", webm20, "video/webm", 20],
      ["clean20-opus.mp4", mp4Opus20, "video/mp4", 20],
      ["clean20-aac-bframes.mp4", mp4AacB20, "video/mp4", 20],
      ["offset-33ms.mp4", mp4Offset, "video/mp4", 20],
      ["slice-ss2.webm", webmSlice, "video/webm", 18],
      ["paused.webm", pausedWebm, "video/webm", 10],
      ["vfr.webm", vfrWebm, "video/webm", 9],
      ["fast60.webm", fast, "video/webm", 6, 60],
      ["film24.mp4", film, "video/mp4", 6, 24],
    ];

    console.log("=== 1. SOURCE FIXTURES (FFmpeg ground truth) ===");
    const truth = new Map();
    for (const [label, f] of cases) {
      const m = measureFile(f);
      if (label === "slice-ss2.webm") {
        // The keyframe chosen by -ss with stream copy depends on the demuxer.
        // Match the shared source origin used by the browser, even when
        // FFmpeg kept the original non-zero start in the container.
        const origin = Math.min(m.aStart, m.vStart);
        if (origin > 0.05) {
          for (const v of m.flashes) v.pts -= origin;
          for (const a of m.bursts) a.time -= origin;
        }
      }
      truth.set(label, m);
      console.log(
        label,
        JSON.stringify({
          dur: +m.duration.toFixed(3),
          vStart: +m.vStart.toFixed(4),
          aStart: +m.aStart.toFixed(4),
          vFrames: m.vFrames,
          flashes: m.flashes.map((x) => +x.pts.toFixed(4)),
          bursts: m.bursts.map((x) => +x.time.toFixed(4)),
          avMs: m.flashes.map((x, i) =>
            m.bursts[i]
              ? +((m.bursts[i].time - x.pts) * 1000).toFixed(2)
              : null,
          ),
        }),
      );
    }

    browser = await chromium.launch({
      executablePath: process.env.OWNVERO_CHROMIUM || undefined,
      headless: true,
    });
    const context = await browser.newContext();
    const page = await context.newPage();
    // Need a secure origin (or loopback) for IndexedDB/OPFS if testing exportMovie
    await page.route("http://127.0.0.1:49999/", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<!doctype html><html><body></body></html>",
      }),
    );
    await page.goto("http://127.0.0.1:49999/");
    await page.addScriptTag({ content: bundle.outputFiles[0].text });

    const rendered = join(dir, "rendered");
    await page.route("http://127.0.0.1:49999/output", async (route) => {
      writeFileSync(rendered, route.request().postDataBuffer());
      await route.fulfill({ status: 204 });
    });
    console.log(
      "\n=== 2. CHROMIUM StreamReader & Full Export (forced stream) ===",
    );
    for (const [label, file, mime, dur, fps = 30] of cases) {
      const b64 = readFileSync(file).toString("base64");
      const res = await page.evaluate(
        async ({ b64, mime, dur, fps }) => {
          const raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
          const blob = new Blob([raw], { type: mime });
          const { pcm, demux, frames } = window.OWN;
          const idx = await demux.audioIndex(blob, mime);
          const pkt = await demux.packetCounts(blob);

          // Test StreamReader directly
          const sr = await pcm.openReader(blob, mime, dur, 48000, {
            stream: true,
          });
          const streamBursts = [];
          let cooldown = 0;
          for (let sec = 0; sec < Math.ceil(dur); sec++) {
            const [l] = await sr.read(sec * 48000, 48000);
            for (let i = 0; i < l.length; i++) {
              if (cooldown > 0) {
                cooldown--;
                continue;
              }
              if (Math.abs(l[i]) > 0.05) {
                let j = i;
                while (j > 0 && Math.abs(l[j - 1]) > 0.01) j--;
                streamBursts.push(+((sec * 48000 + j) / 48000).toFixed(4));
                cooldown = 24000;
              }
            }
          }
          sr.close();

          // Test FrameReader directly (scan on the output frame grid)
          const fr = await frames.FrameReader.open(blob);
          const videoFlashes = [];
          if (fr) {
            const c = document.createElement("canvas");
            c.width = 16;
            c.height = 9;
            const g = c.getContext("2d", { willReadFrequently: true });
            let inFlash = false;
            const totalFrames = Math.ceil(dur * fps);
            for (let i = 0; i < totalFrames; i++) {
              const t = i / fps;
              const pic = await fr.at(t);
              let bright = false;
              if (pic) {
                g.drawImage(pic, 0, 0, 16, 9);
                const d = g.getImageData(0, 0, 16, 9).data;
                let sum = 0;
                for (let k = 0; k < d.length; k += 4) sum += d[k];
                bright = sum / (16 * 9) > 120;
              }
              if (bright && !inFlash) videoFlashes.push(+t.toFixed(4));
              inFlash = bright;
            }
            fr.close();
          }

          return {
            codec: idx.codec,
            skip: idx.skip,
            a0: +idx.times[0].toFixed(4),
            v0: +pkt.video.times[0].toFixed(4),
            videoFlashes,
            streamBursts,
            avMs: videoFlashes.map((vt, i) =>
              streamBursts[i] !== undefined
                ? +((streamBursts[i] - vt) * 1000).toFixed(2)
                : null,
            ),
          };
        },
        { b64, mime, dur, fps },
      );
      const src = truth.get(label);
      const srcAvMs = src.flashes.map((x, i) =>
        src.bursts[i]
          ? +((src.bursts[i].time - x.pts) * 1000).toFixed(2)
          : null,
      );
      const readerErrorMs = check(
        label,
        src,
        res.videoFlashes,
        res.streamBursts,
        0,
        dur,
      );
      console.log(
        label,
        JSON.stringify({ ...res, expectedAvMs: srcAvMs, readerErrorMs }),
      );
      const from = label === "clean20.webm" ? 2 : 0;
      for (const container of ["mp4", "webm"]) {
        const report = await page.evaluate(
          async ({ b64, mime, dur, from, container, fps }) => {
            const { store, model, exporter, sink } = window.OWN;
            const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
            const source = await store.importSource(
              new File([bytes], "sync", { type: mime }),
            );
            const p = model.project(source);
            p.edit.clips[0].start = from;
            p.edit.clips[0].end = dur;
            await store.save(p);
            try {
              const { blob, report } = await exporter.exportMovie(
                p,
                { ...exporter.defaultPreset, container, fps },
                {
                  name: "sync",
                  signal: new AbortController().signal,
                  allowSilent: () => false,
                  progress: () => {},
                },
              );
              if (!(await fetch("/output", { method: "POST", body: blob })).ok)
                throw Error("Output transfer failed");
              return report;
            } finally {
              await sink.removeExport("sync");
              await store.erase(p);
            }
          },
          { b64, mime, dur, from, container, fps },
        );
        const out = measureFile(rendered);
        assert.equal(out.vFrames, (dur - from) * fps, label + " output frames");
        assert.ok(
          Math.abs(out.duration - (dur - from)) < 0.025,
          label + " duration",
        );
        const pictures = out.flashes.map((f) => f.pts);
        const sounds = out.bursts.map((b) => b.time);
        const errorMs = check(
          label + " " + container,
          src,
          pictures,
          sounds,
          from,
          dur,
        );
        const avMs = pictures.map(
          (t, i) => +((sounds[i] - t) * 1000).toFixed(4),
        );
        console.log(
          "SYNC",
          JSON.stringify({
            label,
            container,
            fps,
            from,
            frames: report.frames,
            video: report.video,
            audio: report.audio,
            errorMs,
            avMs,
          }),
        );
      }
    }
  } finally {
    await browser?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
