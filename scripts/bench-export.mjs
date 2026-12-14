// Reproducible long-duration export benchmark & verification suite.
// Measures Chromium browser-tree RSS, CPU utilisation, elapsed time, throughput,
// output size, frame/packet counts, and independent FFmpeg/ffprobe A/V sync at
// start, middle, and end across all required durations and scenarios.
//
// Usage:
//   OWNVERO_CHROMIUM=/usr/bin/google-chrome node scripts/bench-export.mjs [--quick] [--only <csv>]
import assert from "node:assert/strict";
import { once } from "node:events";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { promisify, parseArgs } from "node:util";
import {
  mkdtempSync,
  readFileSync,
  createReadStream,
  rmSync,
  createWriteStream,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "@playwright/test";
import esbuild from "esbuild";
import { MovieWriter } from "../src/movie.ts";
import { mp4Audio } from "../src/demux.ts";
import { measureMemory, memoryReport } from "./bench-memory.mjs";

const runAsync = promisify(execFile);
const ff = (...args) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
const MiB = 1024 ** 2;
const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

// Sample ONLY the Chromium browser process tree via CDP SystemInfo.getProcessInfo + ps.
async function sampleTree(cdp, pageCDP) {
  const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
  const cpu = new Map(processInfo.map((p) => [p.id, p.cpuTime]));
  let rssMiB = 0;
  try {
    const { stdout } = await runAsync("ps", [
      "-o",
      "rss=",
      "-p",
      [...cpu.keys()].join(","),
    ]);
    const vals = stdout.trim().split(/\s+/).map(Number).filter(Number.isFinite);
    rssMiB = vals.reduce((a, b) => a + b, 0) / 1024;
  } catch {
    // Process exited between enumeration and ps
  }
  const memory = await measureMemory(processInfo, pageCDP);
  return { t: performance.now(), cpu, rssMiB, memory };
}

function cpuPercent(a, b) {
  const dt = (b.t - a.t) / 1000;
  if (!(dt > 0)) return 0;
  let dCpu = 0;
  for (const [pid, t1] of b.cpu) {
    const t0 = a.cpu.get(pid) ?? 0;
    if (t1 >= t0) dCpu += t1 - t0;
  }
  return (dCpu / dt) * 100;
}

// Generate a 1-segment reference WebM (VP9+Opus) of `segSec` seconds with a
// simultaneous white flash + 1 kHz audio burst at `pulses`.
function makeSegment(
  outFile,
  width,
  height,
  fps,
  segSec,
  pulses,
  motion = false,
) {
  const base = motion
    ? `testsrc2=size=${width}x${height}:r=${fps}:d=${segSec},lutyuv=y=val*0.55`
    : `color=c=0x101010:s=${width}x${height}:r=${fps}:d=${segSec}`;
  const vExpr = pulses
    .map(
      (t) =>
        `between(t,${(t - 0.0005).toFixed(4)},${(t + 1 / fps - 0.0005).toFixed(4)})`,
    )
    .join("+");
  const aExpr = pulses
    .map(
      (t) =>
        `between(t,${t.toFixed(4)},${(t + 0.03).toFixed(4)})*0.8*sin(2*PI*1000*(t-${t.toFixed(4)}))`,
    )
    .join("+");
  ff(
    "-f",
    "lavfi",
    "-i",
    `${base},drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:enable='${vExpr}',format=yuv420p`,
    "-f",
    "lavfi",
    "-i",
    `aevalsrc='${aExpr}|${aExpr}':s=48000:d=${segSec}`,
    "-c:v",
    "libvpx-vp9",
    "-deadline",
    "realtime",
    "-cpu-used",
    "8",
    "-g",
    String(fps * 2),
    "-c:a",
    "libopus",
    "-b:a",
    "96k",
    outFile,
  );
}

// Repeat the video stream on its exact frame grid. Re-encode audio once
// across all repetitions. Concatenating WebM files would repeat Opus pre-skip
// and end padding, introducing a discontinuity every minute.
function repeatFixture(segFile, count, outFile, dir, fps) {
  const video = join(dir, "video-" + count + ".webm");
  ff("-i", segFile, "-an", "-c:v", "copy", video);
  ff(
    "-stream_loop",
    String(count - 1),
    "-i",
    video,
    "-i",
    segFile,
    "-map",
    "0:v",
    "-map",
    "1:a",
    "-c:v",
    "copy",
    // FFmpeg 7 loops a 24 fps WebM after 59,999 ms. Rebuild only
    // this synthetic CFR fixture's timestamps before testing the app.
    "-bsf:v",
    `setts=ts=round(N*1000/${fps})`,
    "-af",
    `aloop=loop=${count - 1}:size=2880000,asetpts=N/SR/TB`,
    "-c:a",
    "libopus",
    "-b:a",
    "96k",
    "-t",
    String(60 * count),
    outFile,
  );
  const pts = execFileSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-select_streams",
      "v",
      "-show_entries",
      "packet=pts",
      "-of",
      "csv=p=0",
      outFile,
    ],
    { encoding: "utf8", maxBuffer: 4 * MiB },
  )
    .trim()
    .split("\n");
  assert.equal(pts.length, 60 * count * fps, "Incomplete source video");
  for (const [i, stamp] of pts.entries())
    assert.equal(
      Number(stamp),
      Math.round((i * 1000) / fps),
      "Source PTS at frame " + i,
    );
  return outFile;
}

function probeSyncAt(file, targetSec, audioFile = file) {
  const winStart = Math.max(0, targetSec - 0.5);
  const winDur = 1.2;
  // Decode video window with -copyts so pts_time reflects absolute file time
  const vProc = spawnSync(
    "ffmpeg",
    [
      "-ss",
      String(winStart),
      "-i",
      file,
      "-to",
      String(winStart + winDur),
      "-copyts",
      "-fps_mode",
      "passthrough",
      "-vf",
      "scale=16:9,format=gray,settb=AVTB,showinfo",
      "-f",
      "rawvideo",
      "-",
    ],
    { maxBuffer: 32 * 1024 * 1024 },
  );
  assert.equal(vProc.status, 0, vProc.stderr.toString());
  const stderr = vProc.stderr.toString("utf8");
  const ptsList = [...stderr.matchAll(/\bpts:\s*(-?\d+)/g)].map(
    (m) => Number(m[1]) / 1e6,
  );
  const rawGray = vProc.stdout;
  const fb = 16 * 9;
  let flashPts = null;
  for (let i = 0; i < ptsList.length && (i + 1) * fb <= rawGray.length; i++) {
    let sum = 0;
    for (let k = 0; k < fb; k++) sum += rawGray[i * fb + k];
    if (sum / fb > 120) {
      flashPts = ptsList[i];
      break;
    }
  }
  // Decode audio window accurately: fast seek to winStart, output f32le 48kHz mono
  // Use -ss AFTER -i? No, for 60-minute files fast-seek with -ss BEFORE -i + -copyts
  // and read first decoded frame pts via ashowinfo!
  const aProc = spawnSync(
    "ffmpeg",
    [
      "-ss",
      String(winStart),
      "-i",
      audioFile,
      "-to",
      String(winStart + winDur),
      "-copyts",
      "-ac",
      "1",
      "-ar",
      "48000",
      "-af",
      "asettb=1/48000,ashowinfo",
      "-f",
      "f32le",
      "-",
    ],
    { maxBuffer: 32 * 1024 * 1024 },
  );
  assert.equal(aProc.status, 0, aProc.stderr.toString());
  const aErr = aProc.stderr.toString("utf8");
  const aPtsMatches = [...aErr.matchAll(/\bpts:\s*(-?\d+)/g)];
  assert.ok(aPtsMatches.length, "No decoded audio at " + targetSec);
  const aFirstPts = Number(aPtsMatches[0][1]) / 48000;
  const pcm = new Float32Array(
    aProc.stdout.buffer,
    aProc.stdout.byteOffset,
    aProc.stdout.byteLength / 4,
  );
  let burstPts = null;
  for (let i = 0; i < pcm.length; i++) {
    if (Math.abs(pcm[i]) > 0.05) {
      let j = i;
      while (j > 0 && Math.abs(pcm[j - 1]) > 0.01) j--;
      burstPts = aFirstPts + j / 48000;
      break;
    }
  }
  return {
    targetSec,
    flashPts,
    burstPts,
    avDiffMs:
      flashPts !== null && burstPts !== null
        ? (burstPts - flashPts) * 1000
        : null,
  };
}

function probeSummary(file) {
  const info = JSON.parse(
    execFileSync("ffprobe", [
      "-v",
      "error",
      ...(file.endsWith(".webm") ? ["-count_packets"] : []),
      "-show_format",
      "-show_streams",
      "-of",
      "json",
      file,
    ]),
  );
  const v = info.streams.find((s) => s.codec_type === "video");
  const a = info.streams.find((s) => s.codec_type === "audio");
  return {
    duration: round(Number(info.format.duration), 3),
    bytes: Number(info.format.size),
    videoCodec: v?.codec_name ?? null,
    width: v?.width ?? 0,
    height: v?.height ?? 0,
    vFrames: v ? Number(v.nb_frames ?? v.nb_read_packets) : null,
    audioCodec: a?.codec_name ?? null,
  };
}

// Verify >4 GiB MP4 using real H.264 + Opus packets streamed through MovieWriter to disk.
async function verifyOver4GiB(dir, page) {
  const seed = join(dir, "seed4g.mp4");
  ff(
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=640x360:rate=30:duration=2",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=48000:duration=2",
    "-c:v",
    "libx264",
    "-profile:v",
    "baseline",
    "-preset",
    "ultrafast",
    "-g",
    "30",
    "-c:a",
    "libopus",
    seed,
  );
  const seedBlob = new Blob([readFileSync(seed)]);
  const mv = await mp4Audio(seedBlob, "vide");
  const ma = await mp4Audio(seedBlob, "soun");
  // Extract first keyframe (~20 KB) and pad it with an H.264 filler NAL (type 12)
  // to make each real decodable H.264 frame ~16 MiB so 270 frames = ~4.32 GiB!
  const key0 = new Uint8Array(
    await seedBlob
      .slice(mv.offsets[0], mv.offsets[0] + mv.sizes[0])
      .arrayBuffer(),
  );
  const padBytes = 16 * 1024 * 1024;
  // AVCC format: 4-byte big-endian NAL length + NAL header (0x0c = filler data) + 0xff... + 0x80
  const paddedKey = new Uint8Array(key0.length + 4 + padBytes);
  paddedKey.set(key0, 0);
  new DataView(paddedKey.buffer).setUint32(key0.length, padBytes);
  paddedKey[key0.length + 4] = 0x0c; // H.264 filler NAL
  paddedKey.fill(0xff, key0.length + 5, paddedKey.length - 1);
  paddedKey[paddedKey.length - 1] = 0x80;

  const opusPkt = new Uint8Array(
    await seedBlob
      .slice(ma.offsets[1], ma.offsets[1] + ma.sizes[1])
      .arrayBuffer(),
  );
  const head = new Uint8Array(19);
  head.set(new TextEncoder().encode("OpusHead"));
  head[8] = 1;
  head[9] = 2;
  new DataView(head.buffer).setUint16(10, 312, true);
  new DataView(head.buffer).setUint32(12, 48000, true);

  const payloadPath = join(dir, "big.mdat");
  const outPath = join(dir, "over4gib.mp4");
  const t0 = performance.now();
  const payloadStream = createWriteStream(payloadPath);
  const writer = new MovieWriter(
    {
      width: 640,
      height: 360,
      avc: mv.description,
      fps: 30,
      rate: 48000,
      sound: { codec: "opus", config: head, channels: 2, priming: 312 },
    },
    (b) => payloadStream.write(b),
  );
  const totalFrames = 270; // 9 seconds @ 30fps, 270 * 16 MiB = ~4.32 GiB (> 2^32!)
  const totalAudioPkts = 451; // ~9.02s of 20ms Opus packets
  let aIdx = 0;
  for (let i = 0; i < totalFrames; i++) {
    writer.video(paddedKey, true);
    while (aIdx < totalAudioPkts && aIdx * 960 <= (i + 1) * 1600) {
      writer.audio(opusPkt, 960);
      aIdx++;
    }
    if (payloadStream.writableNeedDrain) await once(payloadStream, "drain");
  }
  while (aIdx < totalAudioPkts) {
    writer.audio(opusPkt, 960);
    aIdx++;
  }
  await new Promise((r, j) => {
    payloadStream.on("error", j);
    payloadStream.end(r);
  });
  const header = writer.header(9 * 48000);
  assert.ok(Buffer.from(header).includes(Buffer.from("co64")), "Expected co64");
  // Assemble final file: header + payload
  const outStream = createWriteStream(outPath);
  outStream.write(header);
  await new Promise((res, rej) => {
    const rs = createReadStream(payloadPath);
    rs.on("error", rej);
    outStream.on("error", rej);
    outStream.on("finish", res);
    rs.pipe(outStream);
  });
  rmSync(payloadPath, { force: true });
  const size = statSync(outPath).size;
  assert.ok(size > 2 ** 32, `Expected > 4 GiB, got ${size}`);
  // Re-open the disk file using the application demuxer and read the last
  // keyframe at a byte offset above 2^32, then decode it independently.
  // Use the real File API. Node 24.22.3 openAsBlob wraps its reported
  // size at 2^32, even when stat and the on-disk contents are correct.
  const input = await page.evaluateHandle(() => {
    const el = document.createElement("input");
    el.type = "file";
    return document.body.appendChild(el);
  });
  await input.setInputFiles(outPath);
  const { last, count, fileSize, prefix } = await input.evaluate(
    async (el, length) => {
      const file = el.files[0];
      const track = await window.OWN.mp4Audio(file, "vide");
      const last = track.offsets[track.count - 1];
      const prefix = Array.from(
        new Uint8Array(await file.slice(last, last + length).arrayBuffer()),
      );
      return { last, count: track.count, fileSize: file.size, prefix };
    },
    key0.length,
  );
  await input.evaluate((el) => el.remove());
  await input.dispose();
  assert.equal(fileSize, size);
  assert.equal(count, totalFrames);
  assert.ok(last > 2 ** 32);
  assert.equal(prefix.length, key0.byteLength);
  assert.deepEqual(Uint8Array.from(prefix), key0);
  const summary = probeSummary(outPath);
  assert.equal(summary.vFrames, totalFrames);
  assert.equal(summary.duration, 9);
  const ffmpegDecodedAt = [0, 4.5, 8.5, 8.9];
  for (const ss of ffmpegDecodedAt.map(String)) {
    const chk = spawnSync("ffmpeg", [
      "-v",
      "error",
      "-ss",
      ss,
      "-i",
      outPath,
      "-frames:v",
      "2",
      "-an",
      "-vf",
      "scale=16:9,format=gray",
      "-f",
      "rawvideo",
      "-",
    ]);
    assert.equal(
      chk.status,
      0,
      `FFmpeg decode failed at ${ss}s: ${chk.stderr}`,
    );
    assert.equal(
      chk.stdout.byteLength,
      2 * 16 * 9,
      "Expected two decoded frames at " + ss,
    );
    assert.equal(chk.stderr.toString().trim(), "", `FFmpeg errors at ${ss}s`);
  }
  rmSync(outPath, { force: true });
  return {
    name: "over-4gib-mp4-real-decode",
    bytes: size,
    giB: round(size / 1024 ** 3, 2),
    frames: summary.vFrames,
    duration: summary.duration,
    elapsedSec: round((performance.now() - t0) / 1000, 2),
    co64: true,
    ffmpegDecodedAt,
    lastOffset: last,
  };
}

const { values } = parseArgs({
  options: {
    quick: { type: "boolean", default: false },
    only: { type: "string", default: "" },
  },
});
const filter = values.only ? new Set(values.only.split(",")) : null;
const want = (id) => !filter || filter.has(id);

const dir = mkdtempSync(join(tmpdir(), "ownvero-bench-"));
const results = [];
let browser, srv;

try {
  // Build browser harness bundle with exporter, render (WAV), jobs, store, model, sink
  const bundle = await esbuild.build({
    stdin: {
      contents: `
        import * as exporter from "./src/exporter.ts";
        import * as render from "./src/render.ts";
        import * as jobs from "./src/jobs.ts";
        import * as store from "./src/store.ts";
        import * as model from "./src/model.ts";
        import * as sink from "./src/sink.ts";
        import { mp4Audio } from "./src/demux.ts";
        window.OWN = { exporter, render, jobs, store, model, sink, mp4Audio };
      `,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    bundle: true,
    write: false,
    format: "iife",
  });

  // Start lightweight HTTP static route to serve fixture files to Chromium via fetch()
  // so multi-hundred-MB fixtures never pass through base64 / Playwright IPC!
  const { createServer } = await import("node:http");
  const files = new Map();
  let lastSavedPath = "";
  srv = createServer(async (req, res) => {
    if (req.url === "/") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<!doctype html><html><body></body></html>");
      return;
    }
    if (req.url === "/bundle.js") {
      res.writeHead(200, { "Content-Type": "text/javascript" });
      res.end(bundle.outputFiles[0].text);
      return;
    }
    if (req.url.startsWith("/fixture/")) {
      const p = files.get(req.url.slice(9));
      if (!p) {
        res.writeHead(404);
        res.end();
        return;
      }
      const st = statSync(p);
      res.writeHead(200, {
        "Content-Type": p.endsWith(".mp4") ? "video/mp4" : "video/webm",
        "Content-Length": st.size,
      });
      createReadStream(p).pipe(res);
      return;
    }
    if (req.url.startsWith("/upload/") && req.method === "POST") {
      const name = req.url.slice(8);
      if (
        !/^[a-z0-9-]+\.(wav|mp4|webm)$/.test(name) ||
        req.headers.origin !== origin
      ) {
        res.writeHead(403);
        res.end();
        return;
      }
      lastSavedPath = join(dir, "out-" + name);
      const ws = createWriteStream(lastSavedPath);
      req.pipe(ws);
      ws.on("finish", () => {
        res.writeHead(200);
        res.end("ok");
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  const origin = `http://127.0.0.1:${srv.address().port}`;

  browser = await chromium.launch({
    executablePath: process.env.OWNVERO_CHROMIUM || undefined,
    headless: true,
  });
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on("console", (m) => {
    if (m.type() === "log") console.error(m.text());
  });
  const cdp = await browser.newBrowserCDPSession();
  const pageCDP = await context.newCDPSession(page);
  await page.goto(origin + "/");
  await page.addScriptTag({ url: origin + "/bundle.js" });
  // Test realm only. Count packet I/O without retaining references to
  // source blobs or queued writes. D-021 used a read and write per packet.
  await page.evaluate(() => {
    const count = (prototype, name) => {
      const original = prototype[name];
      prototype[name] = function (...args) {
        window.__io[name]++;
        return original.apply(this, args);
      };
    };
    window.__io = { slice: 0, write: 0 };
    count(Blob.prototype, "slice");
    if (globalThis.FileSystemWritableFileStream)
      count(FileSystemWritableFileStream.prototype, "write");
  });

  async function runScenario({
    id,
    fixturePath,
    mime = "video/webm",
    container = "mp4",
    height = 0,
    fps = 30,
    quality = "balanced",
    syncPoints = [],
    wav = false,
    allowSilent = false,
    diskless = false,
    extraTracks = null,
    expectedDuration = null,
  }) {
    const key = id + (mime.includes("mp4") ? ".mp4" : ".webm");
    files.set(key, fixturePath);
    const trackKeys = {};
    if (extraTracks) {
      for (const [role, path] of Object.entries(extraTracks)) {
        const k = `${id}-${role}.webm`;
        files.set(k, path);
        trackKeys[role] = k;
      }
    }

    await page.evaluate(() => {
      window.__io = { slice: 0, write: 0 };
    });
    const startSnap = await sampleTree(cdp, pageCDP);
    const samples = [startSnap];
    let inFlight;
    const timer = setInterval(() => {
      if (inFlight) return;
      inFlight = sampleTree(cdp, pageCDP)
        .then((sample) => samples.push(sample))
        .catch(() => {})
        .finally(() => {
          inFlight = undefined;
        });
    }, 1000);

    const t0 = performance.now();
    let report;
    try {
      report = await page.evaluate(
        async ({
          id,
          key,
          mime,
          container,
          height,
          fps,
          quality,
          wav,
          allowSilent,
          diskless,
          trackKeys,
          expectedDuration,
        }) => {
          const loadSource = async (k, m, name) => {
            const resp = await fetch("/fixture/" + k);
            const blob = await resp.blob();
            const file = new File([blob], name, { type: m });
            return await window.OWN.store.importSource(file);
          };
          const main = await loadSource(key, mime, id);
          if (expectedDuration) {
            if (Math.abs(main.duration - expectedDuration) > 0.05)
              throw Error("Fixture duration changed: " + main.duration);
            main.duration = expectedDuration;
          }
          const allSources = [main];
          if (Object.keys(trackKeys).length) {
            main.tracks = {};
            for (const [role, k] of Object.entries(trackKeys)) {
              const m = role === "camera" ? "video/webm" : "audio/webm";
              const s = await loadSource(k, m, `${id}-${role}`);
              if (expectedDuration) s.duration = expectedDuration;
              main.tracks[role] = s.id;
              allSources.push(s);
            }
          }
          const p = window.OWN.model.project(main);
          p.sources = allSources;
          await window.OWN.store.save(p);

          if (wav) {
            const wt0 = performance.now();
            const blob = await window.OWN.render.render(
              p,
              "WAV",
              new AbortController().signal,
              () => {},
            );
            const elapsed = (performance.now() - wt0) / 1000;
            await fetch(`/upload/${id}.wav`, { method: "POST", body: blob });
            await window.OWN.store.erase(p);
            return {
              container: "wav",
              seconds: main.duration,
              bytes: blob.size,
              elapsed,
              disk: blob.size > 64 * 1024 ** 2,
              video: "none",
              audio: "pcm_s16le",
            };
          }

          let last = 0;
          const { blob, report } = await window.OWN.exporter.exportMovie(
            p,
            { container, height, fps, quality },
            {
              signal: new AbortController().signal,
              progress: (n) => {
                if (Math.floor(n * 100) > last && n > 0) {
                  last = Math.floor(n * 100);
                  if (last % 10 === 0) console.log(id, last + "%");
                }
              },
              allowSilent: () => allowSilent,
              name: "bench-" + id,
              sink: diskless
                ? await window.OWN.sink.openSink("bench-" + id, false)
                : undefined,
            },
          );
          await fetch(`/upload/${id}.${container}`, {
            method: "POST",
            body: blob,
          });
          await window.OWN.sink.removeExport("bench-" + id);
          await window.OWN.store.erase(p);
          return report;
        },
        {
          id,
          key,
          mime,
          container,
          height,
          fps,
          quality,
          wav,
          allowSilent,
          diskless,
          trackKeys,
          expectedDuration,
        },
      );
    } finally {
      clearInterval(timer);
    }
    const totalSec = (performance.now() - t0) / 1000;
    await inFlight;
    const endSnap = await sampleTree(cdp, pageCDP);
    samples.push(endSnap);
    const peakRss = Math.max(...samples.map((s) => s.rssMiB));
    const { slice: blobSlices, write: diskWrites } = await page.evaluate(
      () => window.__io,
    );
    // This bound only applies to the highly compressible 360p long-run
    // fixtures. A single per-frame reader or writer would exceed it.
    if (fps === 24 && expectedDuration >= 1800) {
      assert.ok(report.disk, `${id}: expected disk-backed export`);
      for (const [kind, count] of Object.entries({ blobSlices, diskWrites }))
        assert.ok(
          count > 0 && count < report.frames / 4,
          `${id}: ${count} ${kind} for ${report.frames} frames`,
        );
    }
    if (diskless) {
      assert.equal(report.disk, false);
      assert.ok(
        report.bytes > 256 * 1024,
        "Diskless test must cross a block boundary",
      );
    }
    const cpuPct = round(cpuPercent(startSnap, endSnap), 1);

    const summary = probeSummary(lastSavedPath);
    assert.equal(summary.bytes, report.bytes);
    assert.ok(
      Math.abs(summary.duration - report.seconds) < 0.025,
      "Unexpected duration",
    );
    if (!wav) {
      assert.equal(summary.width, report.width);
      assert.equal(summary.height, height || report.height);
      assert.equal(summary.vFrames, report.frames);
      assert.equal(summary.audioCodec !== null, !allowSilent);
    } else assert.equal(summary.audioCodec, "pcm_s16le");
    const sync = [];
    if (!wav && !allowSilent && syncPoints.length) {
      for (const pt of syncPoints) {
        // Check each stream against its own input as well as the absolute
        // output clock. These fixtures have frame-aligned flashes. The
        // multitrack fixture carries the reference tone in a separate file.
        const src = probeSyncAt(fixturePath, pt, extraTracks?.mic);
        const out = probeSyncAt(lastSavedPath, pt);
        assert.ok(
          src.avDiffMs !== null,
          `${id}: source pulse missing at ${pt}s`,
        );
        assert.ok(
          out.avDiffMs !== null,
          `${id}: export pulse missing at ${pt}s`,
        );
        sync.push({
          ...out,
          sourceFlashPts: src.flashPts,
          sourceBurstPts: src.burstPts,
          audioErrMs: (out.burstPts - src.burstPts) * 1000,
          videoErrMs: (out.flashPts - src.flashPts) * 1000,
        });
      }
    }
    // Verify FFmpeg decodes start and end cleanly
    for (const start of [0, Math.max(0, summary.duration - 2)]) {
      const decoded = spawnSync("ffmpeg", [
        "-v",
        "error",
        "-ss",
        String(start),
        "-i",
        lastSavedPath,
        "-t",
        "2",
        "-f",
        "null",
        "-",
      ]);
      assert.equal(decoded.status, 0);
      const decErr = decoded.stderr.toString().trim();
      assert.equal(decErr, "", `${id}: FFmpeg decode errors: ${decErr}`);
    }
    rmSync(lastSavedPath, { force: true });
    const row = {
      id,
      container: report.container,
      resolution: report.width
        ? `${report.width}x${report.height}@${report.fps}`
        : "audio-only",
      durationSec: round(report.seconds, 2),
      elapsedSec: round(report.elapsed, 2),
      endToEndSec: round(totalSec, 2),
      rssSamples: samples.length,
      blobSlices,
      diskWrites,
      ...memoryReport(samples),
      speedX: round(report.seconds / Math.max(0.01, report.elapsed), 2),
      frames: report.frames,
      bytes: report.bytes,
      sizeMiB: round(report.bytes / MiB, 2),
      peakRssMiB: round(peakRss, 1),
      endRssMiB: round(endSnap.rssMiB, 1),
      cpuPct,
      video: report.video,
      audio: report.audio,
      diskBacked: report.disk,
      ffprobe: summary,
      sync,
    };
    console.log("BENCH", JSON.stringify(row));
    results.push(row);
    return row;
  }

  // --- 1. 20s 720p30 reference (MP4, WebM, WAV) ---
  const ref20 = join(dir, "ref20-720p30.webm");
  if (want("20s-mp4") || want("20s-webm") || want("20s-wav")) {
    makeSegment(ref20, 1280, 720, 30, 20, [1, 10, 19]);
  }
  if (want("20s-mp4"))
    await runScenario({
      id: "20s-720p30-mp4",
      fixturePath: ref20,
      expectedDuration: 20,
      container: "mp4",
      fps: 30,
      syncPoints: [1, 10, 19],
    });
  if (want("20s-webm"))
    await runScenario({
      id: "20s-720p30-webm",
      fixturePath: ref20,
      expectedDuration: 20,
      container: "webm",
      fps: 30,
      syncPoints: [1, 10, 19],
    });
  if (want("20s-wav"))
    await runScenario({
      id: "20s-wav",
      fixturePath: ref20,
      expectedDuration: 20,
      wav: true,
    });

  // --- 2. 60s 720p30 (MP4, WebM) ---
  const ref60 = join(dir, "ref60-720p30.webm");
  if (want("60s-mp4") || want("60s-webm") || want("10m-mp4")) {
    makeSegment(ref60, 1280, 720, 30, 60, [1, 30, 59]);
  }
  if (want("60s-mp4"))
    await runScenario({
      id: "60s-720p30-mp4",
      fixturePath: ref60,
      expectedDuration: 60,
      container: "mp4",
      fps: 30,
      syncPoints: [1, 30, 59],
    });
  if (want("60s-webm"))
    await runScenario({
      id: "60s-720p30-webm",
      fixturePath: ref60,
      expectedDuration: 60,
      container: "webm",
      fps: 30,
      syncPoints: [1, 30, 59],
    });

  for (const [name, width, height] of [
    ["motion", 1280, 720],
    ["1080p", 1920, 1080],
    ["4k", 3840, 2160],
  ]) {
    const diskless = name === "motion" && want("diskless");
    if (!want(name) && !diskless) continue;
    const path = join(dir, name + ".webm");
    makeSegment(path, width, height, 30, 10, [1, 5, 9], name === "motion");
    const scenario = {
      fixturePath: path,
      expectedDuration: 10,
      height,
      fps: 30,
      syncPoints: [1, 5, 9],
    };
    if (want(name))
      await runScenario({ ...scenario, id: "10s-" + name + "-mp4" });
    if (diskless)
      await runScenario({
        ...scenario,
        id: "10s-motion-diskless-mp4",
        diskless,
      });
  }

  // --- 3. Multi-track (screen + camera + mic + system audio) ---
  if (want("multitrack")) {
    const scr = join(dir, "mt-screen.webm");
    const cam = join(dir, "mt-camera.webm");
    const mic = join(dir, "mt-mic.webm");
    const sys = join(dir, "mt-sys.webm");
    ff(
      "-f",
      "lavfi",
      "-i",
      "color=c=0x101010:s=640x360:r=30:d=10,drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:enable='between(t,0.999,1.033)+between(t,4.999,5.033)+between(t,8.999,9.033)',format=yuv420p",
      "-c:v",
      "libvpx-vp9",
      "-deadline",
      "realtime",
      "-g",
      "30",
      scr,
    );
    ff(
      "-f",
      "lavfi",
      "-i",
      "color=c=0x2266aa:s=320x240:r=30:d=10,format=yuv420p",
      "-c:v",
      "libvpx-vp9",
      "-deadline",
      "realtime",
      "-g",
      "30",
      cam,
    );
    ff(
      "-f",
      "lavfi",
      "-i",
      "aevalsrc='(between(t,1,1.03)*sin(2*PI*1000*(t-1))+between(t,5,5.03)*sin(2*PI*1000*(t-5))+between(t,9,9.03)*sin(2*PI*1000*(t-9)))*0.5':s=48000:d=10",
      "-ac",
      "2",
      "-c:a",
      "libopus",
      mic,
    );
    ff(
      "-f",
      "lavfi",
      "-i",
      "aevalsrc='(between(t,1,1.03)*sin(2*PI*500*(t-1))+between(t,5,5.03)*sin(2*PI*500*(t-5))+between(t,9,9.03)*sin(2*PI*500*(t-9)))*0.4':s=48000:d=10",
      "-ac",
      "2",
      "-c:a",
      "libopus",
      sys,
    );
    await runScenario({
      id: "multitrack-screen-cam-mic-sys",
      fixturePath: scr,
      container: "mp4",
      fps: 30,
      extraTracks: { camera: cam, mic, system: sys },
      syncPoints: [1, 5, 9],
      expectedDuration: 10,
    });
  }

  // --- 4. Paused recording with timestamp gap ---
  if (want("paused")) {
    const paused = join(dir, "paused-gap.webm");
    ff(
      "-f",
      "lavfi",
      "-i",
      "color=c=0x101010:s=640x360:r=30:d=12,drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:enable='between(t,0.999,1.033)+between(t,8.999,9.033)+between(t,10.999,11.033)',select='lt(t,4)+gte(t,7)',format=yuv420p",
      "-f",
      "lavfi",
      "-i",
      "aevalsrc='(between(t,1,1.03)*sin(2*PI*1000*(t-1))+between(t,9,9.03)*sin(2*PI*1000*(t-9))+between(t,11,11.03)*sin(2*PI*1000*(t-11)))*0.8':s=48000:d=12,aselect='lt(t,4)+gte(t,7)'",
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
      paused,
    );
    await runScenario({
      id: "paused-3s-gap-mp4",
      fixturePath: paused,
      container: "mp4",
      fps: 30,
      syncPoints: [1, 9, 11],
      expectedDuration: 12,
    });
  }

  // --- 5. Silent recording ---
  if (want("silent")) {
    const sil = join(dir, "silent.webm");
    ff(
      "-f",
      "lavfi",
      "-i",
      "testsrc=size=640x360:rate=30:duration=5",
      "-c:v",
      "libvpx-vp9",
      "-deadline",
      "realtime",
      "-g",
      "30",
      sil,
    );
    await runScenario({
      id: "silent-mp4",
      fixturePath: sil,
      container: "mp4",
      fps: 30,
      allowSilent: true,
    });
  }

  // --- 6. Cancel, interrupted crash recovery & storage exhaustion ---
  if (want("recovery")) {
    const ref = join(dir, "recovery.webm");
    makeSegment(ref, 640, 360, 30, 6, [1, 3, 5]);
    files.set("recovery.webm", ref);
    const recRes = await page.evaluate(async () => {
      const { exporter, sink, store, model } = window.OWN;
      const data = await (await fetch("/fixture/recovery.webm")).blob();
      const source = await store.importSource(
        new File([data], "recovery.webm", { type: "video/webm" }),
      );
      const p = model.project(source);
      await store.save(p);
      let quotaMsg = "";
      try {
        await exporter.checkSpace(100 * 1024 ** 4);
      } catch (e) {
        quotaMsg = e.message;
      }
      // Inject one write failure into a real export after output has begun.
      // A quota exception is not a successful or partial download.
      const disk = await sink.openSink("quota");
      let discarded = false;
      const failingSink = {
        ...disk,
        async drain() {
          if (disk.size)
            throw new DOMException("Quota exceeded", "QuotaExceededError");
        },
        async discard() {
          await disk.discard();
          discarded = true;
        },
      };
      let midExportRefused = false;
      try {
        await exporter.exportMovie(p, exporter.defaultPreset, {
          name: "quota",
          sink: failingSink,
          signal: new AbortController().signal,
          progress: () => {},
          allowSilent: () => false,
        });
      } catch (e) {
        midExportRefused =
          disk.size > 0 && discarded && e.name === "QuotaExceededError";
      }
      const cancel = new AbortController();
      let cancelled = false;
      try {
        await exporter.exportMovie(p, exporter.defaultPreset, {
          name: "cancel",
          signal: cancel.signal,
          allowSilent: () => false,
          progress: (n) => {
            if (n >= 0.2) cancel.abort();
          },
        });
      } catch (e) {
        cancelled = cancel.signal.aborted && e.name === "AbortError";
      }
      const folder = await (
        await navigator.storage.getDirectory()
      ).getDirectoryHandle("exports");
      const present = (name) =>
        folder.getFileHandle(name).then(
          () => true,
          () => false,
        );
      return {
        quotaRefused: /Not enough browser storage/.test(quotaMsg),
        midExportRefused,
        cancelled,
        noPartial: !(await present("quota")) && !(await present("cancel")),
        mediaIntact: (await store.media(source)).size === data.size,
      };
    });
    // Open the same origin in two tabs, then close the actual owner while it
    // is encoding. Only after the close should another tab recover its job.
    const peer = async () => {
      const tab = await context.newPage();
      await tab.goto(origin + "/");
      await tab.addScriptTag({ url: origin + "/bundle.js" });
      return tab;
    };
    const owner = await peer();
    const id = await owner.evaluate(async () => {
      const { jobs, store, exporter } = window.OWN;
      const p = (await store.all("projects"))[0];
      const id = jobs.start(
        p,
        { ...exporter.defaultPreset, height: 1080 },
        () => false,
      );
      await store.saveEdit({ ...p, title: "Newer edit" }, [], p);
      return id;
    });
    await owner.waitForFunction(
      (id) => window.OWN.jobs.get(id).progress > 0,
      id,
      { timeout: 60000 },
    );
    recRes.liveProtected = await page.evaluate(async (id) => {
      await window.OWN.jobs.recover();
      const folder = await (
        await navigator.storage.getDirectory()
      ).getDirectoryHandle("exports");
      return !window.OWN.jobs.get(id) && !!(await folder.getFileHandle(id));
    }, id);
    assert.equal(
      await owner.evaluate((id) => window.OWN.jobs.get(id).state, id),
      "running",
    );
    await owner.close();
    const after = await peer();
    Object.assign(
      recRes,
      await after.evaluate(async (id) => {
        const { jobs, store } = window.OWN;
        await jobs.recover();
        const job = jobs.get(id);
        const folder = await (
          await navigator.storage.getDirectory()
        ).getDirectoryHandle("exports");
        const orphanRemoved = await folder.getFileHandle(id).then(
          () => false,
          (e) => e.name === "NotFoundError",
        );
        const p = (await store.all("projects"))[0];
        const snapshotRestored =
          job?.state === "interrupted" &&
          job.original?.title === "recovery" &&
          p.title === "Newer edit";
        jobs.dismiss(id);
        await store.erase(p);
        return {
          orphanRemoved,
          snapshotRestored,
          journalCleared: !(await store.exportEntries()).length,
        };
      }, id),
    );
    await after.close();
    console.log("BENCH_RECOVERY", JSON.stringify(recRes));
    for (const [key, value] of Object.entries(recRes))
      assert.equal(value, true, key);
    results.push({ id: "recovery-and-quota", ...recRes });
  }
  // --- 7. Real >4 GiB MP4 verification with FFmpeg decode ---
  if (want("4gib")) {
    const big = await verifyOver4GiB(dir, page);
    console.log("BENCH_4GIB", JSON.stringify(big));
    results.push(big);
  }

  // --- 8. 10-minute (600s) 720p30 MP4 ---
  if (!values.quick && want("10m-mp4")) {
    const f10m = repeatFixture(
      ref60,
      10,
      join(dir, "ref10m-720p30.webm"),
      dir,
      30,
    );
    await runScenario({
      id: "10m-720p30-mp4",
      fixturePath: f10m,
      container: "mp4",
      fps: 30,
      quality: "light",
      syncPoints: [1, 300 + 30, 599],
      expectedDuration: 600,
    });
  }

  // --- 9. 30-minute (1800s) & 60-minute (3600s) 360p24 MP4 (bounded memory & long-run sync) ---
  if (!values.quick && (want("30m-mp4") || want("60m-mp4"))) {
    const seg60_360 = join(dir, "seg60-360p24.webm");
    makeSegment(seg60_360, 640, 360, 24, 60, [1, 30, 59]);
    if (want("30m-mp4")) {
      const f30m = repeatFixture(
        seg60_360,
        30,
        join(dir, "ref30m-360p24.webm"),
        dir,
        24,
      );
      await runScenario({
        id: "30m-360p24-mp4",
        fixturePath: f30m,
        container: "mp4",
        fps: 24,
        quality: "light",
        syncPoints: [1, 900 + 30, 1799],
        expectedDuration: 1800,
      });
    }
    if (want("60m-mp4")) {
      const f60m = repeatFixture(
        seg60_360,
        60,
        join(dir, "ref60m-360p24.webm"),
        dir,
        24,
      );
      await runScenario({
        id: "60m-360p24-mp4",
        fixturePath: f60m,
        container: "mp4",
        fps: 24,
        quality: "light",
        syncPoints: [1, 1800 + 30, 3599],
        expectedDuration: 3600,
      });
    }
  }

  assert.ok(results.length, "No benchmark selected");
  // Compare unrounded measurements to the 2.5 ms limit.
  for (const r of results) {
    for (const s of r.sync ?? []) {
      assert.ok(
        Math.abs(s.audioErrMs) <= 2.5 && Math.abs(s.videoErrMs) <= 2,
        `${r.id} at ${s.targetSec}s: source-relative error ${s.audioErrMs} ms audio, ${s.videoErrMs} ms video`,
      );
      assert.ok(
        s.avDiffMs !== null &&
          Math.abs(s.avDiffMs) <= 2.5 &&
          Math.abs(s.flashPts - s.targetSec) <= 0.0025,
        `${r.id} at ${s.targetSec}s: A/V diff ${s.avDiffMs} ms (flash=${s.flashPts}, burst=${s.burstPts})`,
      );
    }
  }
  console.log(
    "BENCH_COMPLETE",
    JSON.stringify({ count: results.length, passed: true }),
  );
} finally {
  await browser?.close();
  srv?.close();
  rmSync(dir, { recursive: true, force: true });
}
