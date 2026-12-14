import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";

const {
  TEST_SPEECH,
  TEST_FFMPEG,
  OWNVERO_WHISPER_CLI,
  OWNVERO_WHISPER_DIR,
  OWNVERO_WHISPER_MODEL,
} = process.env;

if (
  TEST_SPEECH &&
  TEST_FFMPEG &&
  OWNVERO_WHISPER_CLI &&
  (OWNVERO_WHISPER_DIR || OWNVERO_WHISPER_MODEL)
) {
  test("Local Whisper preserves the project clock after ten minutes of silence", async ({
    page,
  }, info) => {
    test.setTimeout(90000);
    const file = info.outputPath("late.webm");
    execFileSync(TEST_FFMPEG, [
      "-v",
      "error",
      "-i",
      TEST_SPEECH,
      "-af",
      "adelay=600000:all=1",
      "-c:a",
      "libopus",
      file,
    ]);
    const requests = [];
    page.on("request", (r) => {
      if (r.method() === "POST" && r.url().endsWith("/api/transcription"))
        requests.push(r);
    });
    const click = (name) =>
      page.getByRole("button", { name, exact: true }).click();
    await page.goto("/");
    await page.locator("input[type=file]").first().setInputFiles(file);
    await click("Captions");
    await click("Generate captions");
    await expect(page.getByLabel("Caption preview")).toContainText(/welcome/i, {
      timeout: 60000,
    });
    expect(requests).toHaveLength(1);
    const size = Number(await requests[0].headerValue("content-length"));
    expect(size).toBeGreaterThan(5 * 32000);
    expect(size).toBeLessThan(20 * 32000);
    await click("Use captions");
    await click("Export");
    const download = page.waitForEvent("download");
    await click("SRT captions");
    const srt = await readFile(await (await download).path(), "utf8");
    expect(srt).toMatch(/00:(?:09:59|10:0[01]),\d{3} --> 00:10:0\d,\d{3}/);
    expect(srt).toMatch(/welcome/i);
  });
}
