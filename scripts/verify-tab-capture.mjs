// PULSE_SINK=your_null_sink node scripts/verify-tab-capture.mjs
// Optional --muted intentionally retains Playwright's audio mute switch.
// Use a private PulseAudio null sink and the full Chromium binary, not
// chromium-headless-shell. Requires a local build and FFmpeg with FFprobe.
// Exit 1 on a workflow error, 2 on a completed capture failing quality.
// Linux Chrome for Testing, headless. This uses getDisplayMedia with a title
// matching only the generated tab in a new sandboxed browser. No fake device,
// shared browser, external URL, desktop selection or microphone is permitted.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { chromium } from "@playwright/test";
import { config } from "../server/auth.mjs";
import { start } from "../server/index.mjs";
import { measurePulses, pulseFilters } from "./capture-pulses.mjs";

const run = promisify(execFile);
const title = "Ownvero-" + randomUUID();
const dir = await mkdtemp(join(tmpdir(), "ownvero-tab-test-"));
const seconds = 10;
const muted = process.argv.includes("--muted");
const button = (page, name) => page.getByRole("button", { name, exact: true });
const url = (server) => "http://127.0.0.1:" + server.address().port;
const target = createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html" });
  res.end(
    "<title>" +
      title +
      '</title><body style="margin:0;overflow:hidden"><canvas width="1280" height="720"></canvas></body>',
  );
});

function paint() {
  const canvas = document.querySelector("canvas");
  const g = canvas.getContext("2d", { alpha: false });
  const audio = new AudioContext({ sampleRate: 48000 });
  const buffer = audio.createBuffer(1, audio.sampleRate, audio.sampleRate);
  const pcm = buffer.getChannelData(0);
  for (let i = 0; i < pcm.length / 10; i++)
    pcm[i] = 0.05 * Math.sin((2 * Math.PI * 660 * i) / audio.sampleRate);
  const node = audio.createBufferSource();
  node.buffer = buffer;
  node.loop = true;
  node.connect(audio.destination);
  const origin = audio.currentTime;
  node.start(origin);
  function draw() {
    const t = audio.currentTime - origin;
    g.fillStyle = t % 1 < 0.1 ? "white" : "#173962";
    g.fillRect(0, 0, 1280, 720);
    g.fillStyle = "#ff9933";
    g.fillRect(Math.floor(360 * t) % 1200, 60, 80, 600);
    g.fillStyle = "black";
    g.fillRect(10, 10, 450, 60);
    g.font = "32px monospace";
    g.fillStyle = "white";
    g.fillText("Ownvero · " + t.toFixed(3) + " s", 20, 50);
    requestAnimationFrame(draw);
  }
  draw();
  return audio.resume();
}

function restrictCapture() {
  const devices = navigator.mediaDevices;
  const capture = devices.getDisplayMedia.bind(devices);
  devices.enumerateDevices = async () => [];
  devices.getUserMedia = async () => {
    throw Error("Device access forbidden");
  };
  devices.getDisplayMedia = async (options) => {
    if (!options.audio || window.tabTest)
      throw Error("Unexpected input request");
    const stream = await capture({
      ...options,
      monitorTypeSurfaces: "exclude",
      selfBrowserSurface: "exclude",
      surfaceSwitching: "exclude",
      systemAudio: "exclude",
    });
    const [video] = stream.getVideoTracks();
    const { displaySurface, width, height, frameRate } = video.getSettings();
    window.tabTest = {
      displaySurface,
      width,
      height,
      frameRate,
      audioTracks: stream.getAudioTracks().length,
    };
    if (displaySurface !== "browser") {
      for (const track of stream.getTracks()) track.stop();
      throw Error("Expected browser tab");
    }
    return stream;
  };
}

let server, browser;
try {
  await once(target.listen(0, "127.0.0.1"), "listening");
  server = await start(config({ PORT: "0", DATA_DIR: join(dir, "data") }));
  const sink = process.env.PULSE_SINK;
  const { stdout: list } = await run("pactl", ["list", "short", "sinks"]);
  assert.ok(
    sink &&
      list.split("\n").some((row) => {
        const [, name, driver] = row.split("\t");
        return name === sink && driver === "module-null-sink.c";
      }),
    "Select a PulseAudio null sink via PULSE_SINK for this headless test",
  );
  browser = await chromium.launch({
    headless: true,
    ignoreDefaultArgs: muted ? [] : ["--mute-audio"],
    channel: "chromium",
    executablePath: process.env.OWNVERO_CHROMIUM || undefined,
    chromiumSandbox: true,
    args: ["--auto-select-tab-capture-source-by-title=" + title],
  });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    serviceWorkers: "block",
  });
  context.setDefaultTimeout(18000);
  await context.route("**/*", (route) =>
    [url(server), url(target)].includes(
      new URL(route.request().url()).origin,
    ) && route.request().method() === "GET"
      ? route.continue()
      : route.abort(),
  );
  const source = await context.newPage();
  await source.goto(url(target));
  await source.locator("canvas").click();
  await source.evaluate(paint);
  assert.equal(await source.title(), title);
  const page = await context.newPage();
  await page.addInitScript(restrictCapture);
  await page.goto(url(server));
  assert.equal(context.pages().length, 2);
  await page.getByLabel("Recording mode").selectOption("Screen");
  await button(page, "Recording settings").click();
  await page.getByLabel("Resolution").selectOption("720");
  await page.getByLabel("Frame rate").selectOption("30");
  await page.getByLabel("Request shared audio").check();
  await button(page, "Done").click();
  await button(page, "Start recording").click();
  await page.getByRole("heading", { name: "Recording", exact: true }).waitFor();
  const input = await page.evaluate(() => window.tabTest);
  console.error("Selected", input);
  assert.equal(input.displaySurface, "browser");
  await page.waitForTimeout(seconds * 1000);
  await page.screenshot({ path: "output/playwright/tab-capture.png" });
  const quality = await page.locator(".captureQuality").textContent();
  await page.getByRole("button", { name: /^Stop/ }).click();
  const warning = page.getByRole("dialog", { name: "Check recording quality" });
  await warning.or(button(page, "Play")).first().waitFor();
  const message = (await warning.isVisible())
    ? await warning.locator("p").first().textContent()
    : null;
  if (message) {
    await page.screenshot({
      path: "output/playwright/tab-capture-warning.png",
    });
    await button(page, "Open in Studio").click();
  }
  await button(page, "Play").waitFor();
  await page.reload();
  await page.locator("article .open").click();
  await button(page, "Play").click();
  await page.waitForFunction(
    () =>
      Number(document.querySelector('[aria-label="Playhead"]')?.value) > 0.4,
  );
  await button(page, "Pause").click();
  const duration = Number(
    await page
      .getByRole("slider", { name: "Playhead", exact: true })
      .getAttribute("max"),
  );
  const saved = await page.evaluate(async () => {
    const get = (request) =>
      new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    const db = await get(indexedDB.open("ownvero"));
    try {
      const read = (name) => db.transaction(name).objectStore(name);
      const projects = await get(read("projects").getAll());
      if (projects.length !== 1 || projects[0].sources.length !== 1)
        throw Error("Expected one saved source");
      const [{ bytes, chunks, id }] = projects[0].sources;
      if (!chunks || !bytes || bytes > 64 * 1024 * 1024)
        throw Error("Unexpected source size");
      const parts = [];
      for (let i = 0; i < chunks; i++) {
        const part = await get(read("chunks").get([id, i]));
        if (!part?.size) throw Error("Missing media fragment");
        parts.push(part);
      }
      const stored = new Blob(parts);
      if (stored.size !== bytes) throw Error("Journal byte count mismatch");
      const digest = await crypto.subtle.digest(
        "SHA-256",
        await stored.arrayBuffer(),
      );
      const sha256 = Array.from(new Uint8Array(digest), (n) =>
        n.toString(16).padStart(2, "0"),
      ).join("");
      return { bytes, chunks, sha256 };
    } finally {
      db.close();
    }
  });
  await button(page, "Export").click();
  const download = page.waitForEvent("download");
  await button(page, "Editable project").click();
  const data = await readFile(await (await download).path());
  assert.equal(data.toString("ascii", 0, 4), "OVR1");
  const offset = 8 + data.readUInt32BE(4);
  const manifest = JSON.parse(data.toString("utf8", 8, offset));
  const media = data.subarray(offset);
  assert.equal(manifest.sources.length, 1);
  assert.equal(media.length, manifest.sources[0].bytes);
  assert.equal(createHash("sha256").update(media).digest("hex"), saved.sha256);
  await writeFile(join(dir, "output.webm"), media);
  const { stdout } = await run(
    "ffprobe",
    [
      "-v",
      "error",
      "-count_packets",
      "-show_packets",
      "-show_entries",
      "stream=index,codec_name,codec_type,width,height,nb_read_packets:packet=stream_index,pts_time,duration_time",
      "-of",
      "json",
      "output.webm",
    ],
    { cwd: dir },
  );
  const { streams, packets } = JSON.parse(stdout);
  const audio = streams.find((s) => s.codec_type === "audio");
  const video = streams.find((s) => s.codec_type === "video");
  assert.equal(streams.length, 2);
  assert.equal(video.width, 1280);
  assert.equal(video.height, 720);
  const times = packets.filter((p) => p.stream_index === audio.index);
  const audioSeconds = times.reduce((n, p) => n + Number(p.duration_time), 0);
  const span =
    Number(times.at(-1).pts_time) +
    Number(times.at(-1).duration_time) -
    Number(times[0].pts_time);
  const audioGapMs = Math.round((span - audioSeconds) * 1000);
  const encodedFps =
    Math.round((100 * Number(video.nb_read_packets)) / duration) / 100;
  assert.ok(Number.isFinite(audioGapMs));
  assert.ok(Number.isFinite(encodedFps));
  console.error("Streams", streams);
  assert.equal(input.audioTracks, 1);
  await run(
    "ffmpeg",
    [
      "-v",
      "error",
      "-xerror",
      "-threads",
      "2",
      "-i",
      "output.webm",
      "-map",
      "0:v",
      "-map",
      "0:a",
      ...pulseFilters,
      "-f",
      "null",
      "-",
    ],
    { cwd: dir },
  );
  const pulses = await measurePulses(dir, duration);
  const issues = [];
  if (encodedFps < 30 * 0.99) issues.push("Below 99% of nominal fps");
  if (Math.abs(audioGapMs) > 250)
    issues.push("Audio packet span and duration differ by over 250 ms");
  if (
    pulses.paired !== pulses.periods ||
    pulses.unmatchedFlashes ||
    pulses.unmatchedTones
  )
    issues.push("Missing or ambiguous pulse pairs");
  if (!Number.isFinite(pulses.maxAbsoluteMs) || pulses.maxAbsoluteMs >= 50)
    issues.push("Peak pulse offset unmeasured or at least 50 ms");
  if (!Number.isFinite(pulses.changeMs) || Math.abs(pulses.changeMs) >= 50)
    issues.push("Pulse drift unmeasured or at least 50 ms");
  console.log(
    JSON.stringify(
      {
        chromium: browser.version(),
        muted,
        requested: { height: 720, fps: 30, seconds },
        input,
        quality,
        message,
        duration,
        saved,
        archiveMatches: true,
        decoded: true,
        streams,
        encodedFps,
        audioGapMs,
        pulses,
        issues,
      },
      null,
      2,
    ),
  );
  assert.ok(duration >= seconds - 1);
  if (issues.length) process.exitCode = 2;
} finally {
  await browser?.close();
  target.close();
  if (server) {
    const closed = once(server, "close");
    server.close();
    await closed;
    await server.closedDatabase;
  }
  await rm(dir, { recursive: true, force: true });
}
