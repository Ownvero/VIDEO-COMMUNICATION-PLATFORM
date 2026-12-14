// Capture the Sound, Track timing and Versions panels of a real Studio
// session in a fresh local Playwright context. The recording uses a generated
// test pattern and tone, so the images contain no personal data.
//   OWNVERO_CHROMIUM=/opt/pw-browsers/chromium node scripts/screens.mjs
import { chromium } from "@playwright/test";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { config } from "../server/auth.mjs";
import { start } from "../server/index.mjs";

const dir = await mkdtemp(join(tmpdir(), "ownvero-screens-"));
const server = await start(config({ PORT: "0", DATA_DIR: dir }));
const browser = await chromium.launch({
  executablePath: process.env.OWNVERO_CHROMIUM || undefined,
});
const out = (name) => join("docs", "images", name);
try {
  const page = await browser.newPage({
    viewport: { width: 1360, height: 820 },
    deviceScaleFactor: 2,
  });
  page.setDefaultTimeout(20000);
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.goto("http://127.0.0.1:" + server.address().port);
  await page.evaluate(() => {
    navigator.mediaDevices.getDisplayMedia = async () => {
      const c = document.createElement("canvas");
      c.width = 1280;
      c.height = 720;
      const g = c.getContext("2d");
      let n = 0;
      setInterval(() => {
        const grad = g.createLinearGradient(0, 0, c.width, c.height);
        grad.addColorStop(0, "#1d4e89");
        grad.addColorStop(1, "#4fb0c6");
        g.fillStyle = grad;
        g.fillRect(0, 0, c.width, c.height);
        g.fillStyle = "white";
        g.font = "bold 64px sans-serif";
        g.fillText("Generated test pattern", 120, 340);
        g.font = "40px monospace";
        g.fillText("frame " + n++, 120, 420);
      }, 33);
      const ctx = new AudioContext(),
        osc = ctx.createOscillator(),
        gate = ctx.createGain(),
        dest = ctx.createMediaStreamDestination();
      gate.gain.value = 0;
      const t0 = ctx.currentTime + 0.2;
      for (let k = 0; k < 20; k++) {
        gate.gain.setValueAtTime(0.4, t0 + k * 0.5);
        gate.gain.setValueAtTime(0, t0 + k * 0.5 + 0.2);
      }
      osc.connect(gate).connect(dest);
      osc.start();
      const screen = c.captureStream(30);
      screen.addTrack(dest.stream.getAudioTracks()[0]);
      return screen;
    };
  });
  await page.getByLabel("Recording mode").selectOption("Screen");
  await button("Recording settings").click();
  await page.getByLabel("Request shared audio").check();
  await page.getByLabel("Record separate tracks").check();
  await button("Done").click();
  await button("Start recording").click();
  await page.locator(".activeCapture").waitFor();
  await page.waitForTimeout(3000);
  await page.getByRole("button", { name: /Stop/ }).click();
  for (let i = 0; !(await button("Play").isEnabled().catch(() => false)); i++) {
    if (i > 80) throw new Error("The recording did not open in Studio");
    await page.waitForTimeout(250);
  }

  const timing = page.getByRole("slider", { name: /Shared audio timing/ });
  await timing.fill("250");
  await page.waitForTimeout(400);
  await timing.scrollIntoViewIfNeeded();
  await page.screenshot({ path: out("track-timing.png") });

  await button("Versions").click();
  await page.getByLabel("Version name").fill("Before timing fix");
  await button("Save version").click();
  await page.getByLabel("Version name").fill("Client cut");
  await button("Save version").click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: out("versions.png") });

  await button("Export").click();
  await page.getByLabel("Sound").selectOption("clean");
  await page.locator(".precise .plan").waitFor();
  await page.waitForFunction(
    () => !document.querySelector(".precise .plan")?.textContent.includes("Checking"),
  );
  await page.waitForTimeout(300);
  await page.screenshot({ path: out("export-sound.png") });
  console.log("Wrote", ["track-timing", "versions", "export-sound"].map((n) => out(n + ".png")).join(", "));
} finally {
  await browser.close();
  server.close();
}
