import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { packetCounts } from "../../src/demux.ts";

test("A rejected hardware preference retries the same cut through a real fallback encoder", async ({
  page,
}) => {
  // Fault injection affects only the preference request. The fallback must
  // actually encode, mux, decode, verify and download the requested movie.
  await page.goto("/");
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles("tests/native-fixture.mp4");
  const button = (name) => page.getByRole("button", { name, exact: true });
  await expect(button("Play")).toBeEnabled();
  await page.evaluate(() => {
    const check = VideoEncoder.isConfigSupported.bind(VideoEncoder);
    const configure = VideoEncoder.prototype.configure;
    window.encoders = [];
    VideoEncoder.isConfigSupported = async (config) =>
      check(
        config.hardwareAcceleration === "prefer-hardware"
          ? { ...config, hardwareAcceleration: "no-preference" }
          : config,
      );
    VideoEncoder.prototype.configure = function (config) {
      window.encoders.push(config.hardwareAcceleration);
      if (config.hardwareAcceleration === "prefer-hardware")
        throw new DOMException("Encoder occupied", "NotSupportedError");
      return configure.call(this, config);
    };
  });
  await button("Export").click();
  await expect(page.locator(".precise .plan")).toContainText(
    "hardware preferred",
  );
  const pending = page.waitForEvent("download", { timeout: 30000 });
  await button("Precise MP4").click();
  const movie = new Blob([await readFile(await (await pending).path())]);
  const { video, audio } = await packetCounts(movie);
  expect(video.count).toBe(60);
  expect(video.times[0]).toBe(0);
  expect(video.keys[0]).toBe(1);
  expect(audio.count).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.encoders)).toEqual([
    "prefer-hardware",
    expect.stringMatching(/^(prefer-software|no-preference)$/),
  ]);
  await page.getByText("Checks passed").click();
  await expect(page.locator(".exportJob")).toContainText("fallback requested");
});
