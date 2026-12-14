import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

const button = (page, name) => page.getByRole("button", { name, exact: true });
async function open(page, path) {
  await page.goto("/");
  await page.locator("input[type=file]").first().setInputFiles(path);
  await expect(button(page, "Play")).toBeEnabled();
  return page.getByLabel("Playhead", { exact: true });
}

test("Studio scrubs directly to the second Mac edit and resumes from the selected picture", async ({
  page,
}) => {
  const head = await open(page, "tests/native-fixture.mp4");
  const colour = () =>
    page.getByLabel("Video preview").evaluate((c) => {
      const [r, , b] = c.getContext("2d").getImageData(150, 90, 1, 1).data;
      return r - b;
    });
  // The fixture contains two edit-list segments. The second one must be
  // seekable before any playback, then after moving in either direction.
  await head.fill("1.6");
  await expect.poll(colour).toBeLessThan(-150);
  await head.fill("0.25");
  await expect.poll(colour).toBeGreaterThan(150);
  await head.fill("1.2");
  await expect.poll(colour).toBeLessThan(-150);
  await button(page, "Play").click();
  await expect
    .poll(async () => Number(await head.inputValue()))
    .toBeGreaterThan(1.5);
  await expect(button(page, "Play")).toBeVisible();
  await expect.poll(colour).toBeLessThan(-150);
  // Timeline thumbnails must use the second segment too.
  const last = page.locator(".strip img").last();
  await expect
    .poll(async () =>
      last.evaluate(async (image) => {
        await image.decode();
        const c = document.createElement("canvas");
        c.width = 144;
        c.height = 80;
        const g = c.getContext("2d");
        g.drawImage(image, 0, 0);
        const [r, , b] = g.getImageData(65, 33, 1, 1).data;
        return r - b;
      }),
    )
    .toBeLessThan(-150);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("Direct VP8 capture import plays locally and preserves the original alpha recording in the archive", async ({
  page,
}) => {
  const path = "public/walkthrough.webm";
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const head = await open(page, path);
  await expect(page.locator(".asset")).toContainText("1360 × 820");
  await button(page, "Play").click();
  await expect
    .poll(async () => {
      const pos = Number(await head.inputValue());
      return pos > 0.25 && pos < 10;
    })
    .toBe(true);
  await button(page, "Pause").click();
  await head.fill("12");
  await expect(head).toHaveValue("12");
  await button(page, "Export").click();
  const pending = page.waitForEvent("download");
  await button(page, "Editable project").click();
  const archive = await readFile(await (await pending).path());
  expect(archive.toString("ascii", 0, 4)).toBe("OVR1");
  expect(
    archive.subarray(8 + archive.readUInt32BE(4)).equals(await readFile(path)),
  ).toBe(true);
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("Processed preview remains audible across seeks, pauses and rewinds", async ({
  page,
}) => {
  const head = await open(page, "tests/native-fixture.mp4");
  await page.getByText("Audio processing", { exact: true }).click();
  await page.getByLabel("Compressor").check();
  await page.evaluate(() => {
    const connect = AudioWorkletNode.prototype.connect;
    AudioWorkletNode.prototype.connect = function (...args) {
      const tap = this.context.createAnalyser();
      connect.call(this, tap);
      const samples = new Float32Array(tap.fftSize);
      window.measureMix = () => {
        tap.getFloatTimeDomainData(samples);
        return Math.sqrt(
          samples.reduce((sum, x) => sum + x * x, 0) / samples.length,
        );
      };
      return tap.connect(...args);
    };
  });
  for (const at of ["0", "1.05", "0.2"]) {
    await head.fill(at);
    await page.evaluate(() => {
      delete window.measureMix;
    });
    await button(page, "Play").click();
    await expect
      .poll(() => page.evaluate(() => window.measureMix?.() ?? 0), {
        intervals: [32],
      })
      .toBeGreaterThan(0.02);
    await expect
      .poll(async () => Number(await head.inputValue()), { intervals: [32] })
      .toBeGreaterThan(Number(at) + 0.04);
    await button(page, "Pause").click();
  }
  await expect(page.getByRole("alert")).toHaveCount(0);
});
