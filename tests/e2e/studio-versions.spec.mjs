import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

const button = (page, name) => page.getByRole("button", { name, exact: true });
const click = (page, name) => button(page, name).click();
const upload = (page, file) =>
  page.locator("input[type=file]").first().setInputFiles(file);
const confirm = (page) => page.once("dialog", (d) => d.accept());
const saved = (page) =>
  expect(page.locator("header .saved")).toHaveText("Saved locally");

async function open(page) {
  await page.goto("/");
  await upload(page, "tests/native-fixture.mp4");
  await expect(button(page, "Play")).toBeEnabled();
}

async function download(page, name) {
  await click(page, "Export");
  const file = page.waitForEvent("download");
  await click(page, name);
  return readFile(await (await file).path());
}

test("name, reopen, restore, undo, rename and delete independent Studio versions", async ({
  page,
}) => {
  await open(page);
  const name = page.getByLabel("Version name");
  const overlay = page.getByLabel("Text overlay");
  await click(page, "Edit history");
  await name.fill("  First cut ");
  await click(page, "Save version");
  await name.fill("FIRST CUT");
  await click(page, "Save version");
  await expect(page.getByRole("alert")).toContainText("already exists");
  await click(page, "Close");
  await overlay.fill("Confidential");
  await click(page, "Add privacy mask");
  await click(page, "Duplicate clip");
  await click(page, "Edit history");
  await name.fill("Review");
  await click(page, "Save version");
  await click(page, "Rename Review");
  await name.fill("Client cut");
  await click(page, "Save name");
  await click(page, "Close");
  await saved(page);
  await page.reload();
  await page.locator("article .open").click();
  await click(page, "Edit history");
  await expect(button(page, "Restore Client cut")).toBeVisible();
  confirm(page);
  await click(page, "Restore First cut");
  await expect(overlay).toHaveValue("");
  await expect(button(page, "Clip 2")).toHaveCount(0);
  await expect(button(page, "Remove mask")).toHaveCount(0);
  await click(page, "Undo");
  await expect(overlay).toHaveValue("Confidential");
  await expect(button(page, "Clip 2")).toBeVisible();
  await expect(button(page, "Remove mask")).toBeVisible();
  await click(page, "Redo");
  await expect(overlay).toHaveValue("");
  await click(page, "Edit history");
  confirm(page);
  await click(page, "Delete First cut");
  await expect(button(page, "Restore First cut")).toHaveCount(0);
  await click(page, "Close");
  await saved(page);
  const archive = await download(page, "Editable project");
  await click(page, "Back to library");
  await upload(page, {
    name: "versions.ownvero",
    buffer: archive,
    mimeType: "application/octet-stream",
  });
  await expect(button(page, "Play")).toBeEnabled();
  await click(page, "Edit history");
  await expect(button(page, "Restore First cut")).toHaveCount(0);
  confirm(page);
  await click(page, "Restore Client cut");
  await expect(overlay).toHaveValue("Confidential");
  await expect(button(page, "Clip 2")).toBeVisible();
  await expect(button(page, "Remove mask")).toBeVisible();
  await click(page, "Play");
  await expect(button(page, "Pause")).toBeVisible();
});

test("a malicious clip reference in a saved version fails archive import atomically", async ({
  page,
}) => {
  await open(page);
  await click(page, "Edit history");
  await page.getByLabel("Version name").fill("Draft");
  await click(page, "Save version");
  await click(page, "Close");
  await saved(page);
  const archive = await download(page, "Editable project");
  const n = archive.readUInt32BE(4);
  const body = JSON.parse(archive.subarray(8, 8 + n).toString());
  body.versions[0].edit.clips[0].source = "unrelated";
  const header = Buffer.from(JSON.stringify(body));
  archive.writeUInt32BE(header.length, 4);
  await click(page, "Back to library");
  await upload(page, {
    name: "bad.ownvero",
    buffer: Buffer.concat([
      archive.subarray(0, 8),
      header,
      archive.subarray(8 + n),
    ]),
    mimeType: "application/octet-stream",
  });
  await expect(page.getByRole("alert")).toContainText("Invalid clip");
  await page.reload();
  await expect(page.locator("article")).toHaveCount(1);
  await expect(button(page, "Recover")).toHaveCount(0);
});
