import { test, expect } from "@playwright/test";
const btn = (page, name) => page.getByRole("button", { name, exact: true });
const click = (page, name) => btn(page, name).click();
const drag = async (page, a, b) => {
  await page.mouse.move(...a);
  await page.mouse.down();
  await page.mouse.move(...b, { steps: 10 });
  await page.mouse.up();
};
const errors = new WeakMap();
test.beforeEach(async ({ page }) => {
  errors.set(page, []);
  page.on("pageerror", (e) => errors.get(page).push(e.message));
  await page.goto("/");
});
test.afterEach(async ({ page }) => expect(errors.get(page)).toEqual([]));
test("offline lessons, actual filmstrip, pointer trim, reorder and a single undo per gesture", async ({
  page,
  context,
}) => {
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await context.setOffline(true);
  await page.reload();
  await page.getByText("Trim and split clips", { exact: true }).click();
  await expect(page.locator(".strip img").first()).toBeVisible();
  await expect(page.locator(".wave svg").first()).toBeVisible();
  const start = page.getByLabel("Trim start", { exact: true }),
    end = page.getByLabel("Trim end", { exact: true });
  const initial = +(await end.inputValue());
  const h = await btn(page, "Drag trim end").boundingBox();
  const r = await page.locator(".ruler").boundingBox();
  await drag(
    page,
    [h.x + h.width / 2, h.y + 20],
    [h.x + h.width / 2 - r.width / 6 + 3, h.y + 20],
  );
  expect(+(await end.inputValue())).toBeCloseTo((initial * 2) / 3, 2);
  await click(page, "Undo");
  expect(+(await end.inputValue())).toBe(initial);
  await expect(btn(page, "Undo")).toBeDisabled();
  await btn(page, "Clip 2").dragTo(btn(page, "Clip 1"));
  await expect(start).toHaveValue(String(initial));
  await click(page, "Edit history");
  await page.getByText("1 edit ago").click();
  await btn(page, "Clip 1").click();
  await expect(start).toHaveValue("0");
  await click(page, "Replace selected clip");
  expect(+(await end.inputValue())).toBeCloseTo(2 * initial, 2);
  await expect(page.getByText("Saved locally")).toBeVisible();
  await page.reload();
  await page.locator("article .open").click();
  await expect(btn(page, "Undo")).toBeEnabled();
  await click(page, "Undo");
  expect(+(await end.inputValue())).toBeCloseTo(initial, 2);
});
test("canvas styles, draw-to-mask, point zoom and editable captions persist across reopen", async ({
  page,
}) => {
  await page.getByText("Style your canvas", { exact: true }).click();
  await expect(btn(page, "Play")).toBeEnabled();
  await click(page, "Dusk style");
  await click(page, "Save canvas style");
  await click(page, "Sky style");
  await click(page, "Apply saved style");
  await expect(btn(page, "Dusk style")).toHaveAttribute("aria-pressed", "true");
  const canvas = page.getByLabel("Video preview");
  const sample = () =>
    canvas.evaluate((c) => [
      ...c.getContext("2d").getImageData(c.width / 2, c.height / 2, 1, 1).data,
    ]);
  await expect.poll(sample).not.toEqual([0, 0, 0, 255]);
  const box = await canvas.boundingBox(),
    x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  await click(page, "Draw privacy mask");
  await drag(page, [x - 45, y - 25], [x + 45, y + 25]);
  await expect.poll(sample).toEqual([0, 0, 0, 255]);
  await click(page, "Zoom to a point");
  await page.mouse.click(x, y);
  await page.getByText("Zoom keyframes", { exact: true }).click();
  await expect(page.getByRole("slider", { name: "Magnification" })).toHaveValue(
    "2",
  );
  await expect.poll(sample).toEqual([0, 0, 0, 255]);
  await click(page, "Captions");
  await page.getByLabel("Caption style").selectOption("Highlight");
  await page.getByLabel("Caption text").first().fill("Scene one");
  await expect(page.getByText("Saved locally")).toBeVisible();
  await click(page, "Back to library");
  await page.locator("article .open").click();
  await expect(btn(page, "Dusk style")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(sample).toEqual([0, 0, 0, 255]);
  await click(page, "Captions");
  await expect(page.getByLabel("Caption style")).toHaveValue("Highlight");
  await expect(page.getByLabel("Caption text").first()).toHaveValue(
    "Scene one",
  );
  await page.setViewportSize({ width: 375, height: 740 });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(375);
});
test("multi-import, create folder from selection, archived restoration and keyboard search", async ({
  page,
}) => {
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles(["tests/native-fixture.mp4", "tests/server-colours.webm"]);
  await expect(page.locator("article")).toHaveCount(2);
  async function all() {
    await click(page, "Select recordings");
    await click(page, "Select all");
  }
  await all();
  await click(page, "Move");
  await click(page, "Move into a new folder");
  await page.getByLabel("Folder name").fill("Product reviews");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Create folder" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Product reviews" }),
  ).toBeVisible();
  await expect(page.locator("article")).toHaveCount(2);
  await all();
  await click(page, "Archive selected");
  await expect(page.locator("article")).toHaveCount(0);
  await click(page, "Archive");
  await expect(page.locator("article")).toHaveCount(2);
  await all();
  await click(page, "Unarchive");
  await expect(page.locator("article")).toHaveCount(0);
  await page.reload();
  await expect(page.locator("article")).toHaveCount(2);
  await page.keyboard.press("Control+k");
  await expect(page.getByLabel("Find action")).toBeFocused();
  await page.keyboard.type("Product reviews");
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "Product reviews" }),
  ).toBeVisible();
  await expect(page.locator("article")).toHaveCount(2);
  await click(page, "Rename folder");
  await page.getByLabel("Folder name").fill("Team");
  await click(page, "Save name");
  await expect(page.getByRole("heading", { name: "Team" })).toBeVisible();
  page.once("dialog", (d) => d.accept());
  await click(page, "Remove folder");
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
  await expect(page.locator("article")).toHaveCount(2);
});
