import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

test("check actual device storage, back up from the library and restore the untouched original", async ({
  page,
  browserName,
}, info) => {
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.goto("/");
  const file = page.locator("input[type=file]").first();
  const source = "tests/native-fixture.mp4";
  await file.setInputFiles(source);
  await expect(button("Play")).toBeEnabled();
  await button("Back to library").click();
  await page.locator("article").waitFor();
  await page.setViewportSize({ width: 320, height: 740 });
  await button("Local storage").click();
  const modal = page.getByRole("dialog", { name: "Local storage" });
  await expect(
    modal.locator(".mediaSizes").locator("span").first(),
  ).toContainText(/\d+ (KB|MB)/);
  const state = modal.getByRole("status");
  await expect(state).toHaveText(
    /Persistent storage is on|may remove local projects|could not be confirmed/,
  );
  if (await button("Request persistent storage").isVisible()) {
    await button("Request persistent storage").click();
    if (
      browserName === "firefox" &&
      (await state.innerText()).includes("Waiting")
    ) {
      // A native permission prompt cannot be answered in headless Firefox.
      // Check the pending state separately from a grant or denial.
      await expect(button("Request persistent storage")).toBeDisabled();
      info.annotations.push({
        type: "manual",
        description: "Firefox persistent storage consent pending",
      });
    } else {
      await expect(state).toHaveText(
        /Persistent storage is on|declined persistent storage|could not be confirmed/,
      );
    }
  }
  const persisted = await page.evaluate(() =>
    navigator.storage?.persisted?.().catch(() => undefined),
  );
  if (persisted !== undefined)
    expect(
      (await state.innerText()).startsWith("Persistent storage is on"),
    ).toBe(persisted);
  await button("Close").click();
  await button("Recording options").click();
  const backup = button("Download editable backup");
  await expect(backup).toHaveAccessibleDescription(
    /original media before cuts or masks/,
  );
  const event = page.waitForEvent("download");
  await backup.click();
  const download = await event;
  const name = download.suggestedFilename();
  expect(name).toBe("native-fixture.ownvero");
  const path = info.outputPath(name);
  await download.saveAs(path);
  const packed = await readFile(path);
  expect(packed.subarray(0, 4).toString()).toBe("OVR1");
  expect(
    packed.subarray(8 + packed.readUInt32BE(4)).equals(await readFile(source)),
  ).toBe(true);
  await button("Close").click();
  await file.setInputFiles(path);
  await expect(button("Play")).toBeEnabled();
  await button("Back to library").click();
  await expect(page.locator("article")).toHaveCount(2);
});
