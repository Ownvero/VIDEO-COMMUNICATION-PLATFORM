import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";

// Loudness of a finished file, measured by FFmpeg's ebur128 filter (an
// implementation independent of src/dsp.ts).
function loudness(path) {
  const log = execFileSync(
    "sh",
    [
      "-c",
      'ffmpeg -hide_banner -nostats -i "$1" -af ebur128=peak=sample -f null - 2>&1',
      "sh",
      path,
    ],
    { encoding: "utf8" },
  );
  const summary = log.slice(log.lastIndexOf("Summary:"));
  return {
    integrated: Number(/I:\s+(-?[\d.]+) LUFS/.exec(summary)[1]),
    peak: Number(/Peak:\s+(-?[\d.]+) dBFS/.exec(summary)[1]),
  };
}
let ffmpeg = true;
try {
  execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
} catch {
  ffmpeg = false;
}

test("sound profile normalises loudness in precise movies and WAV", async ({
  page,
}) => {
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
  if (await button("Precise WebM").isDisabled()) {
    test.info().annotations.push({
      type: "capability",
      description: await plan.innerText(),
    });
    return;
  }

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
