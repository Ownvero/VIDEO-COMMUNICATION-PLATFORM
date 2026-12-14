import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

test("Review a wrapped instruction, place a guide pin from the keyboard and opt in to its picture", async ({
  page,
}) => {
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  await page.goto("/");
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles("tests/native-fixture.mp4");
  await click("Captions");
  await page.locator('input[accept=".srt,.vtt"]').setInputFiles({
    name: "steps.vtt",
    mimeType: "text/vtt",
    buffer: Buffer.from(
      "WEBVTT\n\n00:00.000 --> 00:00.450\nPlease send\n\n00:00.450 --> 00:01.000\nthe release to priya@example.org by Friday.\n",
    ),
  });
  await expect(page.getByLabel("Caption text")).toHaveCount(2);
  await click("Guide");
  await expect(page.getByLabel("Step title")).toHaveValue(
    "Please send the release to [redacted] by Friday.",
  );
  await click("Add pin");
  await page.getByLabel("Pin from left").press("ArrowLeft");
  await page.getByLabel("Pin from top").press("ArrowDown");
  await expect(page.getByLabel("Pin from left")).toHaveValue("49");
  await expect(page.getByLabel("Pin from top")).toHaveValue("49");
  await click("Export guide");
  const include = page.getByLabel("Include picture 1");
  await expect(include).not.toBeChecked();
  await expect(page.getByText(/Check the picture/)).toBeVisible();
  await include.check();
  const download = page.waitForEvent("download");
  await click("Download HTML");
  const html = await readFile(await (await download).path(), "utf8");
  expect(html).not.toContain("priya@example.org");
  expect(html).toContain("49% from the left and 49% from the top");
  expect(html).toContain("data:image/jpeg");
});
