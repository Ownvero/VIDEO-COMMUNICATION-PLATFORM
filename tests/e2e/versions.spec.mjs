import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

const button = (page, name) => page.getByRole("button", { name, exact: true });
const click = (page, name) => button(page, name).click();
const save = async (page, format) => {
  await click(page, "Export");
  const file = page.waitForEvent("download", { timeout: 20000 });
  await click(page, format);
  return (await file).path();
};

// First sample above a threshold in a PCM16 stereo WAV, in seconds.
function onset(wav) {
  const rate = wav.readUInt32LE(24);
  for (let i = 44; i + 1 < wav.length; i += 4)
    if (Math.abs(wav.readInt16LE(i)) > 3000) return (i - 44) / 4 / rate;
  return undefined;
}
function silentWav(seconds, rate = 44100) {
  const n = seconds * rate;
  const b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(n * 2, 40);
  return b;
}

test("track offsets, named versions and media relinking survive export and archive", async ({
  page,
}) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  // Shared audio that beeps for 100 ms every 600 ms from its first sample, so
  // the onset in an export shows where the track was placed.
  await page.evaluate(() => {
    navigator.mediaDevices.getDisplayMedia = async () => {
      const c = document.createElement("canvas");
      c.width = 640;
      c.height = 360;
      const g = c.getContext("2d");
      setInterval(() => {
        g.fillStyle = "blue";
        g.fillRect(0, 0, c.width, c.height);
      }, 30);
      const ctx = new AudioContext(),
        osc = ctx.createOscillator(),
        gate = ctx.createGain(),
        dest = ctx.createMediaStreamDestination();
      gate.gain.value = 0;
      const t0 = ctx.currentTime + 0.35;
      for (let k = 0; k < 20; k++) {
        gate.gain.setValueAtTime(0.6, t0 + k * 0.6);
        gate.gain.setValueAtTime(0, t0 + k * 0.6 + 0.1);
      }
      osc.connect(gate).connect(dest);
      osc.start();
      const screen = c.captureStream(30);
      screen.addTrack(dest.stream.getAudioTracks()[0]);
      return screen;
    };
  });
  await page.getByLabel("Recording mode").selectOption("Screen");
  await click(page, "Recording settings");
  await page.getByLabel("Request shared audio").check();
  await page.getByLabel("Record separate tracks").check();
  await click(page, "Done");
  await click(page, "Start recording");
  await expect(page.locator(".activeCapture")).toBeVisible();
  await page.waitForTimeout(2600);
  await page.getByRole("button", { name: /Stop/ }).click();
  await expect(button(page, "Play")).toBeEnabled({ timeout: 16000 });

  const timing = page.getByRole("slider", { name: /Shared audio timing/ });
  await expect(timing).toHaveValue("0");
  const before = onset(await readFile(await save(page, "WAV")));
  expect(before).toBeDefined();

  await click(page, "Versions");
  await page.getByLabel("Version name").fill("Original timing");
  await click(page, "Save version");
  await expect(page.locator(".versionList li")).toHaveCount(1);

  await click(page, "Canvas");
  await timing.fill("500");
  await expect(timing).toHaveValue("500");
  const after = onset(await readFile(await save(page, "WAV")));
  console.log("Shared audio onset", JSON.stringify({ before, after }));
  // The mix places the delayed track exactly half a second later.
  expect(Math.abs(after - before - 0.5)).toBeLessThan(0.002);

  // Restore the version, then undo the restore.
  await click(page, "Versions");
  await click(page, "Restore Original timing");
  await click(page, "Canvas");
  await expect(timing).toHaveValue("0");
  await page.keyboard.press("Control+z");
  await expect(timing).toHaveValue("500");

  // Versions and offsets travel in the editable project archive.
  const archive = await readFile(await save(page, "Editable project"));
  await click(page, "Back to library");
  await page.locator("input[type=file]").first().setInputFiles({
    name: "timing.ownvero",
    buffer: archive,
    mimeType: "application/octet-stream",
  });
  await expect(button(page, "Play")).toBeEnabled({ timeout: 15000 });
  await expect(timing).toHaveValue("500");
  await click(page, "Versions");
  await expect(page.locator(".versionList li")).toHaveCount(1);
  await expect(page.locator(".versionList")).toContainText("Original timing");
  await click(page, "Canvas");

  // Relinking refuses a file that cannot stand in for the source...
  const silence = { name: "silence.wav", mimeType: "audio/wav", buffer: silentWav(4) };
  const assets = page.locator(".asset");
  await assets
    .first()
    .getByLabel(/Replace media file for/)
    .setInputFiles(silence);
  await expect(page.getByText("This source needs a file with video.")).toBeVisible();
  await page.keyboard.press("Escape");
  // ...and replaces the shared-audio track while keeping the edit.
  const shared = assets.filter({ hasNotText: "Linked to" }).filter({ hasText: "Audio" });
  await expect(shared).toHaveCount(1);
  await shared.getByLabel(/Replace media file for/).setInputFiles(silence);
  await expect(shared).toContainText("silence");
  await expect(button(page, "Play")).toBeEnabled({ timeout: 15000 });
  await expect(timing).toHaveValue("500");
  const replaced = await readFile(await save(page, "WAV"));
  expect(onset(replaced)).toBeUndefined();
  expect(errors).toEqual([]);
});
