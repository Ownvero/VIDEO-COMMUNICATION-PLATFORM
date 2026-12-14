// Capture a real Studio project in a fresh, local Playwright context, then
// record its actions with an illustrative pointer and a generated audio track.
import { execFileSync } from "node:child_process";
import { chromium } from "@playwright/test";
import { writeFile, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { config } from "../server/auth.mjs";
import { start } from "../server/index.mjs";
import { withDuration } from "../src/webm.ts";
const dir = await mkdtemp(join(tmpdir(), "ownvero-tour-"));
const server = await start(config({ PORT: "0", DATA_DIR: dir }));
const browser = await chromium.launch({
  executablePath: process.env.OWNVERO_CHROMIUM || undefined,
});
try {
  const page = await browser.newPage({
    viewport: { width: 1360, height: 820 },
  });
  page.setDefaultTimeout(12000);
  await page.goto("http://127.0.0.1:" + server.address().port);
  await page.getByText("Style your canvas", { exact: true }).click();
  await page.locator(".strip img").first().waitFor();
  await page.getByLabel("Playhead", { exact: true }).fill("1.3");
  await page.waitForTimeout(500);
  const frames = [];
  const shot = async (t, locator, action) => {
    const r = await locator.boundingBox();
    if (action) await action(locator);
    await page.waitForTimeout(270);
    const src =
      "data:image/png;base64," + (await page.screenshot()).toString("base64");
    frames.push({ t, x: r.x + r.width * 0.5, y: r.y + r.height * 0.5, src });
  };
  const button = (name) => page.getByRole("button", { name, exact: true });
  await shot(0, page.getByLabel("Video preview"));
  await shot(1.8, button("Sky style"), (b) => b.click());
  await shot(3.2, button("Tide style"), (b) => b.click());
  await shot(6, page.getByLabel("Aspect ratio"), (s) =>
    s.selectOption({ label: "Square · 1:1" }),
  );
  await shot(
    8.3,
    page.getByRole("slider", { name: "Padding", exact: true }),
    (r) => r.fill("15"),
  );
  await shot(10, page.getByRole("slider", { name: "Corners" }), (r) =>
    r.fill("58"),
  );
  await shot(12.6, button("Save canvas style"), (b) => b.click());
  await shot(14, button("Play"), (b) => b.click());
  await shot(15, button("Pause"), (b) => b.click());
  const recorder = await browser.newPage();
  await recorder.exposeFunction("finishVideo", async (data) => {
    const blob = await withDuration(
      new Blob([Buffer.from(data.split(",").at(-1), "base64")], {
        type: "video/webm",
      }),
      16,
    );
    await writeFile(
      "public/walkthrough.webm",
      Buffer.from(await blob.arrayBuffer()),
    );
  });
  await recorder.evaluate(async (frames) => {
    for (const f of frames) {
      const img = new Image();
      img.src = f.src;
      await img.decode();
      f.img = img;
    }
    const c = document.createElement("canvas");
    c.width = 1360;
    c.height = 820;
    const g = c.getContext("2d");
    const stream = c.captureStream(24);
    const ctx = new AudioContext();
    await ctx.resume();
    const output = ctx.createMediaStreamDestination();
    stream.addTrack(output.stream.getAudioTracks()[0]);
    const rec = new MediaRecorder(stream, {
      mimeType: "video/webm;codecs=vp8,opus",
      videoBitsPerSecond: 4400000,
      videoKeyFrameIntervalDuration: 500,
    });
    const chunks = [];
    rec.ondataavailable = (e) => chunks.push(e.data);
    const done = new Promise((res) => (rec.onstop = res));
    const start = performance.now(),
      at = ctx.currentTime;
    rec.start();
    for (const [i, n] of [
      0, 0.4, 0.8, 1.2, 1.6, 2, 2.4, 2.8, 3.2, 5.8, 6.2, 6.6, 7, 7.4, 7.8, 8.2,
      8.6, 9, 9.4, 9.8, 12.4, 12.8, 13.2, 13.6, 14, 14.4, 14.8, 15.2,
    ].entries()) {
      const osc = ctx.createOscillator(),
        gain = ctx.createGain(),
        t = at + n;
      osc.frequency.value = [
        293.66, 440, 554.37, 659.25, 493.88, 440, 369.99, 293.66,
      ][i % 8];
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(0.095, t + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.55);
      osc.connect(gain).connect(output);
      osc.start(t);
      osc.stop(t + 0.6);
    }
    await new Promise((resolve) => {
      function paint(now) {
        const time = (now - start) / 1000;
        const i = Math.max(
          0,
          frames.findLastIndex((f) => f.t <= time),
        );
        const f = frames[i],
          next = frames[i + 1] || f;
        g.drawImage(f.img, 0, 0);
        const u = Math.min(1, Math.max(0, 1 - (next.t - time) / 0.7)),
          v = u * u * (3 - 2 * u);
        g.save();
        g.translate(f.x + (next.x - f.x) * v, f.y + (next.y - f.y) * v);
        const delta = time - f.t;
        g.fillStyle = "rgba(255,100,71,.23)";
        g.beginPath();
        g.arc(0, 0, 26, 0, Math.PI * 2);
        g.fill();
        if (delta < 0.65 && i) {
          g.strokeStyle = "rgba(255,90,56," + (1 - delta / 0.65) + ")";
          g.lineWidth = 4;
          g.beginPath();
          g.arc(0, 0, 16 + delta * 65, 0, Math.PI * 2);
          g.stroke();
        }
        const pointer = new Path2D(
          "M0 0 L4 31 L11 23 L18 35 L24 32 L17 20 L28 19 Z",
        );
        g.lineJoin = "round";
        g.strokeStyle = "white";
        g.lineWidth = 4;
        g.fillStyle = "#121317";
        g.stroke(pointer);
        g.fill(pointer);
        g.restore();
        if (time < 16) requestAnimationFrame(paint);
        else resolve();
      }
      requestAnimationFrame(paint);
    });
    rec.stop();
    await done;
    await ctx.close();
    const data = await new Promise((res) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.readAsDataURL(new Blob(chunks));
    });
    await window.finishVideo(data);
  }, frames);
  // Only the developer refreshing this example needs FFmpeg.
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-i",
    "public/walkthrough.webm",
    "-vf",
    "fps=15,scale=1088:656",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-threads",
    "2",
    "-preset",
    "veryfast",
    "-g",
    "15",
    "-bf",
    "0",
    "-crf",
    "19",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-movflags",
    "+faststart",
    "public/walkthrough.mp4",
  ]);
} finally {
  await browser.close();
  await new Promise((r) => server.close(r));
  await server.closedDatabase;
  await rm(dir, { recursive: true, force: true });
}
