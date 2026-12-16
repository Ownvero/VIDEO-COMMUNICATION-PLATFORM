import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

const button = (page, name) => page.getByRole("button", { name, exact: true });
const click = (page, name) => button(page, name).click();

test("per-clip transitions, title styling, caption styles, quick zoom, filler cleanup and archive round-trip", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Library", exact: true }),
  ).toBeVisible();

  // Separate tracks quick toggle appears on Screen + camera mode.
  await page.getByLabel("Recording mode").selectOption("Screen + camera");
  const sep = button(page, "Separate tracks");
  await expect(sep).toBeVisible();
  await expect(sep).toHaveAttribute("aria-pressed", "false");
  await sep.click();
  await expect(sep).toHaveAttribute("aria-pressed", "true");

  // Import test video into Studio.
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles("tests/native-fixture.mp4");
  await expect(button(page, "Play")).toBeEnabled();

  // Apply clip transition and verify badge appears on timeline.
  await page.getByLabel("Clip transition").selectOption("zoom");
  await expect(page.locator(".clipBadge")).toContainText("Zoom");

  // Apply title overlay with Minimal style & bottom position.
  await page.getByLabel("Text overlay").fill("Product Demo");
  await page.getByLabel("Title style").selectOption("Minimal");
  await page.getByLabel("Title position").selectOption("bottom");

  // Quick zoom preset adds 4 smooth keyframes.
  await page.locator("summary", { hasText: "Zoom keyframes" }).click();
  await click(page, "Quick 1.5×");
  await expect(page.getByText("Clear clip zoom")).toBeVisible();

  // Switch to Captions, import cues with filler words, test Modern/Karaoke & filler cleanup.
  await click(page, "Captions");
  await page.locator('input[accept=".srt,.vtt"]').setInputFiles({
    name: "fillers.vtt",
    mimeType: "text/vtt",
    buffer: Buffer.from(
      "WEBVTT\n\n00:00:00.000 --> 00:00:00.700\nUm...\n\n00:00:00.800 --> 00:00:01.900\nUh, welcome to to Ownvero.",
    ),
  });
  await expect(page.locator(".fillerBar")).toContainText("3 filler words found");
  await click(page, "Clean text");
  await expect(page.getByLabel("Caption text")).toHaveValue(
    "Welcome to Ownvero.",
  );

  // Enable Burn into video and select Karaoke style + Top position.
  await page.getByLabel("Burn into video").check();
  await page.getByLabel("Caption style").selectOption("Karaoke");
  await page.getByLabel("Caption position").selectOption("top");

  // Export editable .ownvero archive and re-import to verify full validation & persistence.
  await click(page, "Export");
  const download = page.waitForEvent("download", { timeout: 14000 });
  await click(page, "Editable project");
  const archivePath = await (await download).path();

  await click(page, "Back to library");
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles({
      name: "enhanced.ownvero",
      mimeType: "application/octet-stream",
      buffer: await readFile(archivePath),
    });
  await expect(button(page, "Play")).toBeEnabled();
  await expect(page.getByLabel("Clip transition")).toHaveValue("zoom");
  await expect(page.getByLabel("Title style")).toHaveValue("Minimal");
  await expect(page.getByLabel("Title position")).toHaveValue("bottom");
  await click(page, "Captions");
  await expect(page.getByLabel("Caption style")).toHaveValue("Karaoke");
  await expect(page.getByLabel("Caption position")).toHaveValue("top");
});

test("separate-track camera recording supports Split, Full camera and Hide layouts", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("Recording mode").selectOption("Screen + camera");
  await click(page, "Separate tracks");
  await page.getByRole("button", { name: "Start recording" }).click();
  await expect(page.locator(".activeCapture")).toBeVisible();
  await page.waitForTimeout(1600);
  await page.getByRole("button", { name: /^Stop/ }).click();
  await expect(button(page, "Play")).toBeEnabled({ timeout: 15000 });

  // Switch through Tella-style per-clip camera layouts.
  await click(page, "Split screen");
  await expect(button(page, "Split screen")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.locator(".clipBadge")).toContainText("Split");

  await click(page, "Full camera");
  await expect(button(page, "Full camera")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.locator(".clipBadge")).toContainText("Full cam");

  await click(page, "Hide camera");
  await expect(button(page, "Hide camera")).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  // Camera shape, mirror, and shadow controls work cleanly.
  await page.getByLabel("Camera shape").selectOption("rounded");
  await page.getByLabel("Mirror camera").check();
  await expect(page.getByLabel("Mirror camera")).toBeChecked();
});
