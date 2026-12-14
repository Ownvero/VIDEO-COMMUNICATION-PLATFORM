import { test, expect } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dynamics } from "../../src/audio.ts";

test("AudioWorklet produces the same stereo samples as streaming dynamics", async ({
  page,
}) => {
  await page.goto("/");
  const settings = { gate: -45, compressor: -20, trimDb: 3 };
  const channels = [0, 1].map((c) =>
    Float32Array.from({ length: 48000 }, (_, i) =>
      i < 8000 || i > 26000 ? 0.001 : c ? 0.9 : 0.3,
    ),
  );
  const actual = await page.evaluate(
    async ({ settings, data }) => {
      const cx = new OfflineAudioContext(2, data[0].length, 48000);
      await cx.audioWorklet.addModule("/audio-worklet.js");
      const fx = new AudioWorkletNode(cx, "ownvero-mix", {
        channelCount: 2,
        channelCountMode: "explicit",
        outputChannelCount: [2],
        processorOptions: settings,
      });
      const src = cx.createBufferSource();
      // Firefox acquires the buffer when assigned to the source.
      const buffer = cx.createBuffer(2, data[0].length, 48000);
      data.forEach((samples, c) => buffer.getChannelData(c).set(samples));
      src.buffer = buffer;
      src.connect(fx).connect(cx.destination);
      src.start();
      const out = await cx.startRendering();
      return [0, 1].map((c) => Array.from(out.getChannelData(c)));
    },
    { settings, data: channels.map((c) => Array.from(c)) },
  );
  dynamics(48000, settings)(channels);
  for (const c of [0, 1]) {
    const delta = channels[c].reduce(
      (max, v, i) => Math.max(max, Math.abs(v - actual[c][i])),
      0,
    );
    expect(delta).toBeLessThan(1e-6);
  }
});

test("Studio measures the mix, persists effects, previews and normalises exports", async ({
  page,
}) => {
  test.setTimeout(90000);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const audio = page.getByText("Audio processing", { exact: true });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles("tests/native-fixture.mp4");
  await expect(button("Play")).toBeEnabled();
  await audio.click();
  await page.getByLabel("Noise gate").check();
  await page.getByLabel("Compressor").check();
  await page.getByRole("slider", { name: "Compression threshold" }).fill("-28");
  await click("Measure loudness");
  await expect(page.getByText(/Before normalisation/)).toContainText("LUFS");
  await page.getByLabel("Target loudness").selectOption("-16");
  await click("Normalise mix");
  const gain = page.getByText(/Normalisation gain/);
  await expect(gain).toBeVisible();
  const first = await gain.textContent();
  await click("Measure loudness");
  await click("Normalise mix");
  await expect(gain).toHaveText(first);
  await expect(page.locator("header .saved")).toHaveText("Saved locally");
  await page.reload();
  await page.locator("article .open").click();
  await audio.click();
  await expect(
    page.getByRole("slider", { name: "Compression threshold" }),
  ).toHaveValue("-28");
  await expect(gain).toHaveText(first);
  // Tap the real preview output. The service worker may satisfy a module
  // request from cache without an observable browser response event.
  await page.evaluate(() => {
    const connect = AudioWorkletNode.prototype.connect;
    AudioWorkletNode.prototype.connect = function (...args) {
      const analyser = this.context.createAnalyser();
      connect.call(this, analyser);
      const samples = new Float32Array(analyser.fftSize);
      window.previewRms = () => {
        analyser.getFloatTimeDomainData(samples);
        return Math.sqrt(
          samples.reduce((sum, x) => sum + x * x, 0) / samples.length,
        );
      };
      return analyser.connect(...args);
    };
  });
  await click("Play");
  await expect
    .poll(() => page.evaluate(() => window.previewRms?.() ?? 0), {
      intervals: [50],
    })
    .toBeGreaterThan(0.1);
  await expect(page.getByLabel("Playhead", { exact: true })).not.toHaveValue(
    "0",
  );
  await click("Pause");
  await click("Reset audio processing");
  await expect(gain).toHaveCount(0);
  await click("Undo");
  await expect(gain).toHaveText(first);

  const ffmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
  for (const format of ["WAV", "WebM", "Precise MP4"]) {
    await click("Export");
    if (format === "Precise MP4")
      await expect(page.locator(".precise .plan")).not.toContainText(
        "Checking",
      );
    if (
      !(await button(format).isVisible()) ||
      !(await button(format).isEnabled())
    ) {
      expect(format).not.toBe("WAV");
      test.info().annotations.push({
        type: "capability",
        description: format + " unavailable",
      });
      await page.keyboard.press("Escape");
      continue;
    }
    const file = page.waitForEvent("download");
    await click(format);
    const path = await (await file).path();
    if (format === "WAV") {
      const wav = await readFile(path);
      expect(wav.toString("ascii", 8, 12)).toBe("WAVE");
      expect(wav.readUInt32LE(24)).toBe(44100);
      expect(wav.length).toBeGreaterThan(350000);
    }
    if (ffmpeg) {
      const check = spawnSync(
        "ffmpeg",
        [
          "-hide_banner",
          "-i",
          path,
          "-vn",
          "-af",
          "ebur128",
          "-f",
          "null",
          "-",
        ],
        { encoding: "utf8" },
      );
      expect(check.status, check.stderr).toBe(0);
      const lu = Number(
        check.stderr
          .split("Summary:")
          .at(-1)
          .match(/I:\s+([-\d.]+) LUFS/)[1],
      );
      console.log(format, lu, "LUFS", first);
      expect(Math.abs(lu + 16)).toBeLessThan(format === "WAV" ? 0.15 : 0.6);
    }
  }
  expect(errors).toEqual([]);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("the joined Mac AAC timeline exports both tones in order after negative preroll", async ({
  page,
}) => {
  await page.goto("/");
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles("tests/native-fixture.mp4");
  await expect(
    page.getByRole("button", { name: "Play", exact: true }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: "WAV", exact: true }).click();
  const download = await pending;
  const wav = await readFile(await download.path());
  const rate = 44100;
  expect(wav.readUInt32LE(24)).toBe(rate);
  expect(wav.length).toBe(44 + 2 * rate * 4);
  for (const [second, frequency] of [220, 440].entries()) {
    let crossings = 0;
    for (let i = (second + 0.25) * rate; i < (second + 0.75) * rate; i++) {
      const pos = 44 + i * 4;
      if (wav.readInt16LE(pos) < 0 && wav.readInt16LE(pos + 4) >= 0)
        crossings++;
    }
    expect(Math.abs(crossings * 2 - frequency)).toBeLessThanOrEqual(2);
  }
});
