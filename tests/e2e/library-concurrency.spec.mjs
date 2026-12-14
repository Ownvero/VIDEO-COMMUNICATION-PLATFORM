import { test, expect } from "@playwright/test";
const button = (page, name) => page.getByRole("button", { name, exact: true });
const folders = (page) =>
  page.getByRole("navigation", { name: "Local folders" });

async function draft(page, name) {
  await button(page, "New folder").click();
  await page.getByLabel("Folder name").fill(name);
}

async function create(page) {
  await button(page.getByRole("dialog"), "Create folder").click();
}

async function remove(page) {
  page.once("dialog", (dialog) => dialog.accept());
  await button(page, "Remove folder").click();
}

test("folder drafts in two tabs cannot overwrite a committed folder", async ({
  page,
  context,
}) => {
  const stale = await context.newPage();
  await page.goto("/");
  await stale.goto("/");
  await draft(page, "Operations");
  await draft(stale, "Release");
  await create(page);
  await expect(page.getByRole("heading", { name: "Operations" })).toBeVisible();
  // Submit the original form without bringing the tab to the foreground.
  // A focus refresh here would replace the very snapshot being tested.
  await stale
    .getByLabel("Folder name")
    .evaluate((input) => input.form.requestSubmit());
  await expect(stale.getByRole("alert")).toContainText(
    "Folders changed in another tab",
  );
  await expect(folders(stale)).toContainText("Operations");
  await draft(stale, "Release");
  await create(stale);
  await expect(stale.getByRole("heading", { name: "Release" })).toBeVisible();
  await stale.reload();
  await expect(folders(stale).getByRole("button")).toHaveCount(2);
  await stale.close();
});

test("removing an apparently empty folder protects a recording moved from another tab", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await draft(page, "Research");
  await create(page);
  await expect(page.getByText("This folder is empty")).toBeVisible();
  const other = await context.newPage();
  await other.goto("/");
  await other
    .locator("input[type=file]")
    .first()
    .setInputFiles("tests/native-fixture.mp4");
  await expect(button(other, "Play")).toBeEnabled();
  await button(other, "Back to library").click();
  await button(other, "Recording options").click();
  await button(other, "Move to folder").click();
  await button(other.getByRole("dialog"), "Research").click();
  await expect(folders(other)).toContainText("1");
  await remove(page);
  await expect(page.getByRole("alert")).toContainText(
    "Folders changed in another tab",
  );
  await expect(page.locator("article h3")).toHaveText("native-fixture");
  await remove(page);
  await expect(folders(page).getByRole("button")).toHaveCount(0);
  await page.reload();
  await expect(page.locator("article h3")).toHaveText("native-fixture");
  await other.close();
});

test("a completed import survives removal of the destination in another tab", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await draft(page, "Receiving");
  await create(page);
  await expect(page.getByText("This folder is empty")).toBeVisible();
  const other = await context.newPage();
  await other.goto("/");
  await folders(other)
    .getByRole("button", { name: /Receiving/ })
    .click();
  await remove(other);
  await expect(folders(other).getByRole("button")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Receiving" })).toBeVisible();
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles("tests/native-fixture.mp4");
  await expect(button(page, "Play")).toBeEnabled();
  await button(page, "Back to library").click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
  await expect(page.locator("article h3")).toHaveText("native-fixture");
  // The root displays every recording, so also check for a dangling ID.
  const projects = await page.evaluate(async () => {
    const read = (req) =>
      new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    const db = await read(indexedDB.open("ownvero"));
    try {
      const records = await read(
        db.transaction("projects").objectStore("projects").getAll(),
      );
      return records.map((r) => [r.title, r.folder ?? null]);
    } finally {
      db.close();
    }
  });
  expect(projects).toEqual([["native-fixture", null]]);
  await other.close();
});
