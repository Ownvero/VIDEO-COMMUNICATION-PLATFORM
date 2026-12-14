import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
const btn = (p, name) => p.getByRole("button", { name, exact: true });
const click = (p, name) => btn(p, name).click();
const errors = new WeakMap();
test.beforeEach(async ({ page }) => {
  errors.set(page, []);
  page.on("pageerror", (e) => errors.get(page).push(e.message));
  await page.goto("/");
  await expect(btn(page, "Start recording")).toBeVisible();
});
test.afterEach(async ({ page }) => expect(errors.get(page)).toEqual([]));
test("an offline walkthrough generates a local, editable rough cut with comparable playback and one undo", async ({
  page,
  context,
}) => {
  test.setTimeout(65000);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await context.setOffline(true);
  const start = Date.now();
  await click(page, "Try Smart edit");
  await expect(btn(page, "Apply edits")).toBeEnabled({ timeout: 30000 });
  console.log("New project through local draft", Date.now() - start, "ms");
  await expect(page.getByText(/frames sampled locally/)).toContainText(
    "shorter",
  );
  await expect(page.getByText("Follow the action")).toBeVisible();
  await expect(page.getByText("Shorten pauses")).toBeVisible();
  await expect(page.getByText(/4 editable steps/)).toBeVisible();
  const seek = page.getByLabel("Comparison position");
  const after = Number(await seek.getAttribute("max"));
  expect(after).toBeLessThan(15);
  await click(page, "Original");
  const before = Number(await seek.getAttribute("max"));
  expect(before).toBeGreaterThan(after + 1);
  await click(page, "Edited");
  await page.getByLabel("Pause 1", { exact: true }).uncheck();
  expect(Number(await seek.getAttribute("max"))).toBeGreaterThan(after);
  await page.getByLabel("Pause 1", { exact: true }).check();
  await page.locator(".suggestions button").first().click();
  await expect(btn(page, "Pause comparison")).toBeVisible();
  await expect
    .poll(async () => Number(await seek.inputValue()))
    .toBeGreaterThan(0.4);
  await click(page, "Pause comparison");
  await page.screenshot({ path: "output/playwright/smart-compare.png" });
  await click(page, "Apply edits");
  await expect(page.locator(".chapterTrack button")).toHaveCount(4);
  await expect(page.locator(".clips .clip")).toHaveCount(3);
  await expect(
    page.getByRole("slider", { name: "Padding", exact: true }),
  ).toHaveValue("6");
  await click(page, "Undo");
  await expect(page.locator(".chapterTrack button")).toHaveCount(0);
  await expect(page.locator(".clips .clip")).toHaveCount(1);
  await expect(
    page.getByRole("slider", { name: "Padding", exact: true }),
  ).toHaveValue("0");
  await click(page, "Redo");
  await expect(page.locator(".chapterTrack button")).toHaveCount(4);
  await click(page, "Guide");
  await expect(page.getByAltText("Current guide frame")).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(375);
});
test("a private, pinned guide exports only reviewed masked frames and text, survives an archive round trip", async ({
  page,
  context,
}) => {
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles("tests/native-fixture.mp4");
  await expect(btn(page, "Play")).toBeEnabled();
  await click(page, "Add privacy mask");
  await click(page, "Notes");
  await page.getByLabel("Private notes").fill("NEVER_COPY_THIS_COMMENT");
  await click(page, "Guide");
  await page.getByLabel("Step title").fill("Check <frame> & colour");
  await page
    .getByLabel("Instructions", { exact: true })
    .fill("Move the cursor right.");
  await page.getByLabel("Picture position").fill("0.3");
  const still = page.getByAltText("Current guide frame");
  await expect(still).toBeVisible();
  await click(page, "Add pin");
  await still.click();
  await expect(btn(page, "Clear pin")).toBeVisible();
  await click(page, "Add step");
  await page.getByLabel("Step title").fill("Done");
  await click(page, "Export guide");
  await page.getByLabel("Include picture 2").uncheck();
  const wait = page.waitForEvent("download");
  await click(page, "Download HTML");
  const file = await (await wait).path();
  const html = await readFile(file, "utf8");
  expect(html).not.toContain("NEVER_COPY_THIS_COMMENT");
  expect(html).not.toContain("<script");
  const doc = await context.newPage();
  const requests = [];
  doc.on("request", (r) => {
    if (/^http/.test(r.url())) requests.push(r.url());
  });
  await doc.setContent(html);
  await expect(doc.locator("img")).toHaveCount(1);
  await expect(doc.locator("h2").first()).toHaveText("Check <frame> & colour");
  const pixels = await doc.locator("img").evaluate(async (img) => {
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const g = c.getContext("2d");
    g.drawImage(img, 0, 0);
    const sample = (x, y) => [
      ...g.getImageData(x * c.width, y * c.height, 1, 1).data,
    ];
    return [sample(0.2, 0.2), sample(0.75, 0.66), sample(0.5, 0.5)];
  });
  expect(Math.max(...pixels[0].slice(0, 3))).toBeLessThan(20);
  expect(pixels[1][0]).toBeGreaterThan(160);
  expect(pixels[2][1]).toBeGreaterThan(40);
  expect(requests).toEqual([]);
  await doc.close();
  await click(page, "Back to guide");
  await click(page, "Save guide");
  await expect(page.getByText("Saved locally")).toBeVisible();
  await click(page, "Export");
  const archive = page.waitForEvent("download");
  await click(page, "Editable project");
  const bytes = await readFile(await (await archive).path());
  await click(page, "Back to library");
  await page.locator("input[type=file]").first().setInputFiles({
    name: "story.ownvero",
    mimeType: "application/octet-stream",
    buffer: bytes,
  });
  await click(page, "Guide");
  await expect(btn(page, "Clear pin")).toBeVisible();
  await expect(page.getByLabel("Picture position")).toHaveValue("0.3");
  await click(page, "Export guide");
  await expect(page.getByLabel("Include picture 2")).not.toBeChecked();
});
test("a retake retains the original and maps a live marker into Studio", async ({
  page,
}) => {
  await page.getByLabel("Recording mode").selectOption("Camera");
  await click(page, "Start recording");
  await expect(btn(page, "Start over from here")).toBeEnabled({
    timeout: 15000,
  });
  await page.waitForTimeout(600);
  page.once("dialog", (d) => d.accept());
  await click(page, "Start over from here");
  await page.waitForTimeout(520);
  await page.keyboard.press("Alt+b");
  await expect(btn(page, "Mark chapter")).toContainText("1");
  await page.waitForTimeout(700);
  await page.getByRole("button", { name: /^Stop/ }).click();
  await expect(btn(page, "Play")).toBeEnabled({ timeout: 15000 });
  await expect(page.locator(".chapterTrack button")).toHaveCount(1);
  expect(
    Number(await page.getByLabel("Trim start", { exact: true }).inputValue()),
  ).toBeGreaterThan(0.4);
  await click(page, "Undo");
  await expect(page.getByLabel("Trim start", { exact: true })).toHaveValue("0");
  await click(page, "Redo");
  await click(page, "Jump to step 1");
  expect(
    Number(await page.getByLabel("Playhead", { exact: true }).inputValue()),
  ).toBeLessThan(1.2);
});

test("the built-in lesson opens offline even when MediaRecorder is unavailable", async ({
  page,
  context,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(globalThis, "MediaRecorder", { value: undefined });
  });
  await page.reload();
  await expect(page.getByText(/This browser cannot record/)).toBeVisible();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await context.setOffline(true);
  const movie = page.waitForResponse("**/walkthrough.mp4");
  await click(page, "Try Smart edit");
  expect((await movie).ok()).toBe(true);
  await expect(btn(page, "Apply edits")).toBeEnabled({ timeout: 30000 });
  await click(page, "Apply edits");
  await expect(page.locator(".chapterTrack button")).toHaveCount(4);
  await expect(page.locator(".clips .clip")).toHaveCount(3);
});
