// Opt-in real-time measurement. This script starts its own isolated loopback
// service and throwaway browser. No camera, microphone or screen is sampled.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { parseArgs, promisify } from "node:util";
import { access, mkdtemp, open, rm, statfs } from "node:fs/promises";
import { tmpdir, cpus, platform, release, totalmem } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "@playwright/test";
import { config } from "../server/auth.mjs";
import { measurePulses, pulseFilters } from "./capture-pulses.mjs";
import { start } from "../server/index.mjs";

const { values } = parseArgs({
  options: {
    seconds: { type: "string" },
    height: { type: "string", default: "720" },
    fps: { type: "string", default: "30" },
    recover: { type: "boolean", default: false },
    probe: { type: "boolean", default: false },
    codec: { type: "string", default: "auto" },
    software: { type: "boolean", default: false },
  },
});
const seconds = Number(values.seconds),
  height = Number(values.height),
  fps = Number(values.fps);
if (
  !Number.isSafeInteger(seconds) ||
  seconds < 5 ||
  seconds > 86400 ||
  ![720, 1080, 1440, 2160].includes(height) ||
  !["auto", "vp9"].includes(values.codec) ||
  ![24, 30, 60].includes(fps)
) {
  throw new Error(
    "Usage: node scripts/soak.mjs --seconds 15 [--recover] [--probe] [--codec auto|vp9] [--software] [--height 720|1080|1440|2160] [--fps 24|30|60]. Duration must be 5–86400 whole seconds.",
  );
}
const MiB = 1024 ** 2;
const round = (n) => Math.round(n * 100) / 100;
const run = promisify(execFile);
const clock = () => performance.now();

// Inject only at the device boundary. All encoding, writes, recovery and
// playback go through the shipped app. Use absolute frame deadlines so
// scheduler delays are visible instead of being hidden by a slower clock.
function synthetic({ height, fps, origin }) {
  if (location.origin !== origin) return;
  const devices = navigator.mediaDevices;
  const state = (window.soak = { requests: 0, missed: 0, started: 0 });
  devices.enumerateDevices = async () => [];
  devices.getUserMedia = async () => {
    throw new Error("Real input disabled");
  };
  devices.getDisplayMedia = async (options) => {
    if (!options.audio || state.started)
      throw new Error("Expected one synthetic screen with audio");
    const canvas = document.createElement("canvas");
    canvas.width = (height * 16) / 9;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { alpha: false });
    const stream = canvas.captureStream(0);
    const [track] = stream.getVideoTracks();
    const audio = new AudioContext({ sampleRate: 48000 });
    await audio.resume();
    const tone = audio.createBuffer(1, audio.sampleRate, audio.sampleRate);
    const samples = tone.getChannelData(0);
    for (let i = 0; i < samples.length / 10; i++)
      samples[i] = 0.12 * Math.sin((2 * Math.PI * 660 * i) / audio.sampleRate);
    const source = audio.createBufferSource(),
      destination = audio.createMediaStreamDestination();
    source.buffer = tone;
    source.loop = true;
    source.connect(destination);
    stream.addTrack(destination.stream.getAudioTracks()[0]);
    const audioOrigin = audio.currentTime;
    source.start(audioOrigin);
    state.started = performance.now();
    let next = 0;
    function draw() {
      if (track.readyState === "ended") {
        void audio.close();
        return;
      }
      const elapsed = performance.now() - state.started;
      const slot = Math.floor((elapsed * fps) / 1000);
      if (slot >= next) {
        state.missed += slot - next;
        next = slot + 1;
        // Request deadlines use an independent wall clock. Derive the
        // flash from the actual tone source's phase so a throttled Web Audio
        // graph cannot masquerade as encoder drift.
        state.audioMs = (audio.currentTime - audioOrigin) * 1000;
        ctx.fillStyle = state.audioMs % 1000 < 100 ? "white" : "#173962";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = "#ff9933";
        ctx.fillRect((slot * 11) % canvas.width, 0, 80, canvas.height);
        ctx.fillStyle = "#101820";
        ctx.fillRect(0, height / 2 - 36, 420, 72);
        ctx.fillStyle = "white";
        ctx.font = "36px monospace";
        ctx.fillText("Frame " + slot, 24, height / 2 + 12);
        track.requestFrame();
        state.requests++;
      }
      setTimeout(
        draw,
        Math.max(1, (next * 1000) / fps - (performance.now() - state.started)),
      );
    }
    draw();
    return stream;
  };
  state.snapshot = () => {
    const v = document.querySelector(".activeCapture video");
    if (!v || !state.started) throw Error("Recording stopped early");
    const { totalVideoFrames, droppedVideoFrames } =
      v.getVideoPlaybackQuality();
    return {
      sourceAudioMs: state.audioMs,
      requests: state.requests,
      missed: state.missed,
      elapsedMs: performance.now() - state.started,
      savedStatus: document.querySelector(".activeCapture .captureQuality")
        ?.textContent,
      warning: document.querySelector(".activeCapture .hint")?.textContent,
      totalVideoFrames,
      droppedVideoFrames,
    };
  };
  document.addEventListener(
    "click",
    (event) => {
      if (event.target.closest(".activeCapture button.primary"))
        state.stopped = state.snapshot();
    },
    true,
  );
  state.installed = true;
}

async function capacity(page, dir, initial) {
  const { bavail, bsize } = await statfs(dir);
  const { quota, usage } = await page.evaluate(() =>
    navigator.storage.estimate(),
  );
  const headroom = quota - usage;
  const projected =
    seconds *
    Math.max(
      1_100_000,
      ((height === 2160 ? 22 : height === 1440 ? 12 : 7) *
        1e6 *
        (fps === 60 ? 1.6 : 1) *
        1.25) /
        8,
    );
  if (
    bavail * bsize < 1024 * MiB + (initial ? 2 * projected : 0) ||
    !(headroom > 128 * MiB + (initial ? projected : 0))
  ) {
    throw Error(
      "Insufficient free disk space or browser quota for this run. See docs/performance.md.",
    );
  }
  return {
    freeMiB: round((bavail * bsize) / MiB),
    quotaLeftMiB: round(headroom / MiB),
  };
}

async function usage(cdp) {
  const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
  const cpu = new Map(processInfo.map((p) => [p.id, p.cpuTime]));
  let rssMiB = null;
  if (["darwin", "linux"].includes(platform())) {
    try {
      const { stdout } = await run("ps", [
        "-o",
        "rss=",
        "-p",
        [...cpu.keys()].join(","),
      ]);
      const entries = stdout.trim().split(/\s+/).map(Number);
      if (entries.length === cpu.size && entries.every(Number.isFinite))
        rssMiB = entries.reduce((a, b) => a + b, 0) / 1024;
    } catch {
      /* A process may exit between enumeration and sampling. */
    }
  }
  return { time: clock(), cpu, rssMiB };
}

// Read back the saved WebM one IndexedDB chunk at a time. Measure encoded
// blocks and timestamps directly. Duration metadata alone cannot verify a take.
async function inspectSaved(recover) {
  function get(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  const db = await get(indexedDB.open("ownvero"));
  const read = (name) => db.transaction(name).objectStore(name);
  const projects = await get(read("projects").getAll());
  if (projects.length !== 1 || projects[0].sources.length !== 1)
    throw Error("Expected one saved source");
  const [s] = projects[0].sources;
  if (!s.mime.startsWith("video/webm"))
    throw Error("This harness measures WebM only");
  const tracks = new Map();
  let clock = 0,
    scale = 1,
    bytes = 0,
    carry = new Uint8Array();
  function integer(buf, start, end) {
    let n = 0;
    for (let i = start; i < end; i++) n = n * 256 + buf[i];
    return n;
  }
  function vint(buf, pos, keepMarker = false) {
    if (pos >= buf.length) return;
    const width = Math.clz32(buf[pos]) - 23;
    if (width > 8) throw Error("Invalid EBML width");
    if (pos + width > buf.length) return;
    const mask = 255 >>> width;
    let value = buf[pos] & mask,
      open = value === mask;
    if (keepMarker) value = buf[pos];
    for (let i = pos + 1; i < pos + width; i++) {
      open &&= buf[i] === 255;
      value = value * 256 + buf[i];
    }
    return { value, open, end: pos + width };
  }
  function parse(buf) {
    let pos = 0;
    while (pos < buf.length) {
      const id = vint(buf, pos, true);
      const size = id && vint(buf, id.end);
      if (!size) break;
      const at = size.end;
      // Enter streaming Segment, Info, Tracks and Cluster containers.
      if (
        [0x18538067, 0x1549a966, 0x1654ae6b, 0x1f43b675, 0xa0].includes(
          id.value,
        )
      ) {
        pos = at;
        continue;
      }
      if (size.open || size.value > 16 * 1024 * 1024)
        throw Error("Unexpected WebM block size");
      const end = at + size.value;
      if (end > buf.length) break;
      if (id.value === 0x2ad7b1) scale = integer(buf, at, end) / 1e6;
      if (id.value === 0xe7) clock = integer(buf, at, end);
      if (id.value === 0xae) {
        let number, type;
        for (let i = at; i < end;) {
          const tag = vint(buf, i, true),
            field = vint(buf, tag.end),
            last = field.end + field.value;
          if (last > end) throw Error("Invalid track");
          if (tag.value === 0xd7) number = integer(buf, field.end, last);
          if (tag.value === 0x83) type = integer(buf, field.end, last);
          i = last;
        }
        tracks.set(number, { type, count: 0 });
      }
      if (id.value === 0xa3 || id.value === 0xa1) {
        const num = vint(buf, at),
          track = tracks.get(num.value);
        if (!track || num.end + 3 > end || buf[num.end + 2] & 6)
          throw Error("Unknown or laced WebM track");
        const relative = new DataView(
          buf.buffer,
          buf.byteOffset + num.end,
          2,
        ).getInt16(0);
        const pts = (clock + relative) * scale;
        if (!track.count) track.first = pts;
        track.last = pts;
        track.count++;
      }
      pos = end;
    }
    return buf.slice(pos);
  }
  try {
    for (let i = 0; i < s.chunks; i++) {
      const part = await get(read("chunks").get([s.id, i]));
      if (!part?.size || part.size > 64 * 1024 * 1024)
        throw Error("Missing or oversized persisted chunk");
      const playable = part.slice(0, Math.max(0, s.bytes - bytes));
      bytes += part.size;
      const buf = new Uint8Array(carry.length + playable.size);
      buf.set(carry);
      buf.set(new Uint8Array(await playable.arrayBuffer()), carry.length);
      carry = parse(buf);
    }
  } finally {
    db.close();
  }
  const video = [...tracks.values()].find((t) => t.type === 1),
    audio = [...tracks.values()].find((t) => t.type === 2);
  if (
    bytes !== (s.storedBytes ?? s.bytes) ||
    bytes < s.bytes ||
    !video?.count ||
    !audio?.count ||
    ((!recover || s.storedBytes != null) && carry.length)
  )
    throw Error(
      "Incomplete recording: " +
        JSON.stringify({
          bytes,
          expected: s.storedBytes ?? s.bytes,
          video,
          audio,
          trailingBytes: carry.length,
        }),
    );
  return {
    trailingBytes: carry.length,
    mime: s.mime,
    width: s.width,
    height: s.height,
    seconds: s.duration,
    chunks: s.chunks,
    bytes: s.bytes,
    storedBytes: bytes,
    video,
    audio,
    endpointDeltaMs: video.last - video.first - (audio.last - audio.first),
  };
}

const button = (page, name) => page.getByRole("button", { name, exact: true });
async function verifyStudio(page) {
  const play = button(page, "Play");
  await play.waitFor();
  await play.click();
  await page.waitForFunction(
    () =>
      Number(document.querySelector('[aria-label="Playhead"]')?.value) > 0.45,
  );
  await button(page, "Pause").click();
  const playhead = page.getByRole("slider", { name: "Playhead", exact: true });
  const total = Number(await playhead.getAttribute("max"));
  assert.ok(total > 1, "Expected a playable recording");
  const tail = Math.max(0.5, total - 1.5);
  await playhead.fill(tail.toFixed(3));
  await play.click();
  await page.waitForFunction(
    (t) =>
      Number(document.querySelector('[aria-label="Playhead"]')?.value) >
      t + 0.35,
    tail,
  );
  if (await button(page, "Pause").isVisible())
    await button(page, "Pause").click();
  return total;
}

// Ask Studio for its real editable archive. This harness records exactly one
// source, so FFmpeg can read the entire WebM directly after the OVR1 manifest.
async function probeArchive(page, saved, signal, dir) {
  await button(page, "Export").click();
  const downloading = page.waitForEvent("download", { timeout: 120000 });
  await button(page, "Editable project").click();
  const path = await (await downloading).path();
  const file = await open(path, "r");
  let offset;
  try {
    const prefix = Buffer.alloc(8);
    assert.equal((await file.read(prefix)).bytesRead, 8);
    assert.equal(prefix.toString("ascii", 0, 4), "OVR1");
    offset = 8 + prefix.readUInt32BE(4);
    assert.equal((await file.stat()).size - offset, saved.bytes);
  } finally {
    await file.close();
  }
  const args = [
    "-v",
    "error",
    "-skip_initial_bytes",
    String(offset),
    "-f",
    "matroska",
  ];
  const { stdout } = await run(
    "ffprobe",
    [
      ...args,
      "-count_packets",
      "-show_entries",
      "stream=codec_name,codec_type,width,height,nb_read_packets",
      "-of",
      "json",
      path,
    ],
    { signal },
  );
  const { streams } = JSON.parse(stdout);
  const video = streams.find((s) => s.codec_type === "video");
  const audio = streams.find((s) => s.codec_type === "audio");
  assert.equal(streams.length, 2);
  if (values.codec === "vp9") assert.equal(video.codec_name, "vp9");
  assert.equal(video.width, saved.width);
  assert.equal(video.height, saved.height);
  assert.equal(Number(video.nb_read_packets), saved.video.count);
  assert.equal(Number(audio.nb_read_packets), saved.audio.count);
  await run(
    "ffmpeg",
    [
      ...args,
      "-xerror",
      "-threads",
      "2",
      "-i",
      path,
      "-map",
      "0:v",
      "-map",
      "0:a",
      ...pulseFilters,
      "-f",
      "null",
      "-",
    ],
    { signal, cwd: dir },
  );
  const pulses = await measurePulses(dir, saved.seconds);
  return { streams, decoded: true, pulses };
}

async function measure(dir, origin, context, signal) {
  const cdp = await context.browser().newBrowserCDPSession();
  const errors = [];
  context.on("page", (p) =>
    p.on("pageerror", (err) => errors.push(err.message)),
  );
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin && route.request().method() === "GET")
      return route.continue();
    return route.abort();
  });
  await context.addInitScript(synthetic, { height, fps, origin });
  const page = await context.newPage();
  context.setDefaultTimeout(30000);
  const navigation = clock();
  await page.goto(origin);
  await button(page, "Start recording").waitFor();
  const loadMs = round(clock() - navigation);
  assert.ok(
    await page.evaluate(() => window.soak?.installed),
    "Synthetic input not installed",
  );
  const before = await capacity(page, dir, true);
  await page.getByLabel("Recording mode").selectOption("Screen");
  await button(page, "Recording settings").click();
  if (values.codec !== "auto")
    await page.getByLabel("Video codec").selectOption(values.codec);
  await page.getByLabel("Resolution").selectOption(String(height));
  await page.getByLabel("Frame rate").selectOption(String(fps));
  await page.getByLabel("Request shared audio").check();
  await button(page, "Done").click();
  const t = clock();
  await button(page, "Start recording").click();
  await page.getByRole("heading", { name: "Recording", exact: true }).waitFor();
  const recordingUiMs = round(clock() - t);
  await page.waitForFunction(
    () => document.querySelector(".activeCapture video")?.readyState >= 2,
  );
  const previewMs = round(clock() - t);
  const initial = await usage(cdp);
  let previous = initial,
    cpuSeconds = 0,
    observations = 0,
    peakMiB = initial.rssMiB;
  let lastReport = 0,
    recording;
  for (;;) {
    signal.throwIfAborted();
    recording = await page.evaluate(() => window.soak.snapshot());
    const remaining = seconds * 1000 - recording.elapsedMs;
    if (remaining <= 0) break;
    if (recording.elapsedMs - lastReport > 30000) {
      lastReport = recording.elapsedMs;
      console.error(
        "Synthetic capture",
        Math.round(lastReport / 1000),
        "/",
        seconds,
        "s",
      );
    }
    await sleep(Math.min(remaining, 5000), undefined, { signal });
    await capacity(page, dir, false);
    const current = await usage(cdp);
    for (const [id, value] of current.cpu) {
      if (previous.cpu.has(id))
        cpuSeconds += Math.max(0, value - previous.cpu.get(id));
    }
    if (current.rssMiB !== null)
      peakMiB = Math.max(peakMiB ?? 0, current.rssMiB);
    observations++;
    previous = current;
  }
  let studio = page;
  const stopped = clock();
  if (values.recover) {
    await page.close();
    studio = await context.newPage();
    await studio.goto(origin);
    await button(studio, "Recover").click();
  } else {
    await page.getByRole("button", { name: /^Stop/ }).click();
    recording = await page.evaluate(() => window.soak.stopped);
    const quality = page.getByRole("dialog", {
      name: "Check recording quality",
    });
    await quality.or(button(page, "Play")).first().waitFor({ timeout: 120000 });
    if (await quality.isVisible()) {
      recording.finalWarning = await quality.locator("p").first().textContent();
      await button(page, "Open in Studio").click();
    }
  }
  await studio.waitForFunction(
    () => !!document.querySelector("button.play:not(:disabled)"),
    undefined,
    { timeout: 120000 },
  );
  const finalizeMs = round(clock() - stopped);
  const saved = await studio.evaluate(inspectSaved, values.recover);
  if (values.codec === "vp9") assert.match(saved.mime, /vp9/);
  assert.equal(saved.height, height);
  assert.equal(saved.width, (height * 16) / 9);
  await studio.reload();
  await studio.locator("article .open").click();
  const replaySeconds = await verifyStudio(studio);
  const after = await capacity(studio, dir, false);
  const archive = values.probe
    ? await probeArchive(studio, saved, signal, dir)
    : undefined;
  assert.deepEqual(errors, []);
  const report = {
    device: {
      platform: platform() + " " + release(),
      cpu: cpus()[0]?.model,
      memoryMiB: Math.round(totalmem() / MiB),
      node: process.version,
      chromium: context.browser().version(),
    },
    requested: {
      seconds,
      height,
      fps,
      recover: values.recover,
      codec: values.codec,
      software: values.software,
      probe: values.probe,
    },
    timing: {
      loadMs,
      recordingUiMs,
      previewMs,
      finalizeMs,
      studioReplayDurationSeconds: round(replaySeconds),
    },
    recording,
    saved,
    archive,
    resources: {
      samples: observations,
      chromiumCpuPercentOneCore: round(
        (cpuSeconds * 100000) / (previous.time - initial.time),
      ),
      peakSampledRssMiB: peakMiB === null ? null : round(peakMiB),
      before,
      after,
    },
    metrics: {
      encodedFps: round(saved.video.count / saved.seconds),
      encodedKbps: round((saved.bytes * 8) / saved.seconds / 1000),
      previewDroppedPercent: recording.totalVideoFrames
        ? round(
            (recording.droppedVideoFrames / recording.totalVideoFrames) * 100,
          )
        : null,
      requestShortfallPercent: values.recover
        ? null
        : round(
            (Math.max(0, recording.requests - saved.video.count) /
              recording.requests) *
              100,
          ),
    },
  };
  console.log(JSON.stringify(report, null, 2));
  const minimum = seconds - (values.recover ? 2.5 : 1);
  assert.ok(
    saved.seconds >= minimum && replaySeconds >= minimum,
    "Project duration shorter than expected",
  );
  assert.ok(
    saved.audio.last - saved.audio.first >= minimum * 1000 &&
      saved.video.last - saved.video.first >= minimum * 1000,
    "Missing tail of recorded audio or video",
  );
}

await access(new URL("../dist/app.js", import.meta.url)).catch(() => {
  throw Error("Run npm run build first.");
});
const dir = await mkdtemp(join(tmpdir(), "ownvero-soak-"));
const controller = new AbortController();
for (const event of ["SIGINT", "SIGTERM"])
  process.once(event, () => controller.abort());
let server, context;
try {
  server = await start(config({ PORT: "0", DATA_DIR: join(dir, "data") }));
  const origin = "http://127.0.0.1:" + server.address().port;
  context = await chromium.launchPersistentContext(join(dir, "browser"), {
    headless: true,
    executablePath: process.env.OWNVERO_CHROMIUM || undefined,
    serviceWorkers: "block",
    args: [
      "--use-fake-device-for-media-stream",
      "--mute-audio",
      ...(values.software ? ["--disable-gpu"] : []),
    ],
  });
  await measure(dir, origin, context, controller.signal);
} finally {
  await context?.close();
  if (server) {
    const closed = once(server, "close");
    server.close();
    await closed;
    await server.closedDatabase;
  }
  await rm(dir, { recursive: true, force: true });
}
