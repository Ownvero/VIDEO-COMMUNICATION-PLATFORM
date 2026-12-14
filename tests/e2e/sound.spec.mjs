import { readFile } from "node:fs/promises";
import { test, expect } from "@playwright/test";
import { spawnSync } from "node:child_process";

// Loudness of a finished file, measured by FFmpeg's ebur128 filter (an
// implementation independent of src/audio.ts).
function loudness(path) {
  const result = spawnSync(
    "ffmpeg",
    [
      "-hide_banner",
      "-nostats",
      "-i",
      path,
      "-af",
      "ebur128=peak=sample",
      "-f",
      "null",
      "-",
    ],
    { encoding: "utf8" },
  );
  expect(result.status, result.stderr).toBe(0);
  const log = result.stderr;
  const summary = log.slice(log.lastIndexOf("Summary:"));
  return {
    integrated: Number(/I:\s+(-?[\d.]+) LUFS/.exec(summary)[1]),
    peak: Number(/Peak:\s+(-?[\d.]+) dBFS/.exec(summary)[1]),
  };
}
const ffmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

test("sound profile normalises loudness in precise movies and WAV", async ({
  page,
}) => {
  test.setTimeout(90000);
  test.skip(!ffmpeg, "FFmpeg is needed to measure the result");
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  await page.goto("/");
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles("tests/native-fixture.mp4");
  await expect(button("Play")).toBeEnabled();
  await click("Export");
  await page.getByLabel("Movie format").selectOption("webm");
  await page.getByLabel("Sound").selectOption("voice");
  const plan = page.locator(".precise .plan");
  await expect(plan).not.toContainText("Checking");
  // The quick WAV export uses the same Sound choice.
  const wavFile = page.waitForEvent("download", { timeout: 30000 });
  await click("WAV");
  const wav = loudness(await (await wavFile).path());
  console.log("WAV loudness", JSON.stringify(wav));
  // The fixture reads -23.8 LUFS before processing.
  expect(Math.abs(wav.integrated - -16)).toBeLessThanOrEqual(0.3);
  expect(wav.peak).toBeLessThanOrEqual(-0.9);

  await click("Export");
  await expect(page.getByLabel("Sound")).toHaveValue("voice");
  await expect(plan).not.toContainText("Checking");
  test.skip(await button("Precise WebM").isDisabled(), await plan.innerText());
  const movieFile = page.waitForEvent("download", { timeout: 60000 });
  await click("Precise WebM");
  const movie = loudness(await (await movieFile).path());
  console.log("Movie loudness", JSON.stringify(movie));
  // Opus coding changes the level slightly.
  expect(Math.abs(movie.integrated - -16)).toBeLessThanOrEqual(0.5);
  await page.getByText("Checks passed").click();
  await expect(page.locator(".exportJob")).toContainText(
    /Loudness -16\.0 LUFS \(was -2\d\.\d\)/,
  );
  await expect(page.locator(".exportJob")).toContainText(
    "gentle compression, loudness -16 LUFS",
  );
});

test("cleaned WAV preserves duration and uses the visible profile even if preferences change in another tab", async ({
  page,
}) => {
  test.setTimeout(90000);
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  await page.goto("/");
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles("tests/native-fixture.mp4");
  await expect(
    page.getByRole("button", { name: "Play", exact: true }),
  ).toBeEnabled();
  const wav = async (profile, changeStorage) => {
    await click("Export");
    await page.getByLabel("Sound", { exact: true }).selectOption(profile);
    if (changeStorage) {
      const other = await page.context().newPage();
      await other.goto("/");
      await other.evaluate(() =>
        localStorage.removeItem("ownvero.exportPreset"),
      );
      await other.close();
    }
    const pending = page.waitForEvent("download");
    await click("WAV");
    const data = await readFile(await (await pending).path());
    expect(data.length).toBe(44 + 2 * 44100 * 4);
    return data;
  };
  const original = await wav("original", false);
  const first = await wav("clean", true);
  const second = await wav("clean", false);
  expect(first.equals(original)).toBe(false);
  expect(first.equals(second)).toBe(true);
  expect((await wav("original", false)).equals(original)).toBe(true);
});
