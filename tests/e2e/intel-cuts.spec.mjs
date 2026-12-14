import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";

if (process.env.TEST_FFMPEG) {
  for (const [ext, codec] of [
    ["webm", "libopus"],
    ["mp4", "aac"],
  ])
    test(
      "Smart edit shortens a pause after 10:00 and restores it on undo in " +
        ext,
      async ({ page }, info) => {
        test.setTimeout(90000);
        const file = info.outputPath("long-take." + ext);
        execFileSync(process.env.TEST_FFMPEG, [
          "-v",
          "error",
          "-f",
          "lavfi",
          "-i",
          "sine=frequency=440:sample_rate=48000:duration=8",
          "-af",
          "volume=enable='between(t,2,4.5)':volume=0,adelay=600000:all=1",
          "-c:a",
          codec,
          file,
        ]);
        const click = (name) =>
          page.getByRole("button", { name, exact: true }).click();
        await page.goto("/");
        await page.locator("input[type=file]").first().setInputFiles(file);
        await click("Smart edit");
        await expect(page.getByLabel("Pause 1", { exact: true })).toBeChecked({
          timeout: 60000,
        });
        const slider = page.getByLabel("Comparison position");
        const after = Number(await slider.getAttribute("max"));
        await click("Original");
        const before = Number(await slider.getAttribute("max"));
        expect(before).toBeGreaterThan(600);
        expect(before - after).toBeGreaterThan(1.8);
        expect(before - after).toBeLessThan(2.2);
        await click("Apply edits");
        await expect(page.locator(".clips .clip")).toHaveCount(2);
        await click("Undo");
        await expect(page.locator(".clips .clip")).toHaveCount(1);
      },
    );
}
