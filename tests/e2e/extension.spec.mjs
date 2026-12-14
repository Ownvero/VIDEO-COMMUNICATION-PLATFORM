import { test, expect, chromium } from "@playwright/test";
import { resolve } from "node:path";
import { existsSync } from "node:fs";
test("MV3 opens isolated offline recorder, captures synthetic camera and exports", async () => {
  test.setTimeout(90000);
  const dir = resolve("artifacts/extension");
  test.skip(
    !existsSync(dir + "/manifest.json"),
    "Run npm run package to test the extracted extension",
  );
  const context = await chromium.launchPersistentContext("", {
    ...(process.env.OWNVERO_CHROMIUM
      ? { executablePath: process.env.OWNVERO_CHROMIUM }
      : { channel: "chromium" }),
    headless: true,
    env: { ...process.env, LANG: process.env.LANG || "C.UTF-8" },
    args: [
      "--disable-extensions-except=" + dir,
      "--load-extension=" + dir,
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
    ],
  });
  try {
    const worker =
      context.serviceWorkers()[0] ||
      (await context.waitForEvent("serviceworker", { timeout: 10000 }));
    const p = await context.newPage();
    await p.goto(worker.url().replace("launch.js", "index.html"));
    await expect(p.getByText("Shared links")).toHaveCount(0);
    await p.getByLabel("Recording mode").selectOption("Camera");
    await p.getByText("Start recording").click();
    await expect(p.locator(".activeCapture")).toBeVisible();
    await p.waitForTimeout(1900);
    await p.getByRole("button", { name: /Stop/ }).click();
    await expect(
      p.getByRole("button", { name: "Play", exact: true }),
    ).toBeEnabled({ timeout: 15000 });
    await expect(p.getByRole("button", { name: "Share" })).toHaveCount(0);
    await p.getByText("Export", { exact: true }).click();
    const pending = p.waitForEvent("download");
    await p.getByText("WebM", { exact: true }).click();
    expect((await pending).suggestedFilename()).toMatch(/webm$/);
  } finally {
    await context.close();
  }
});

test("MV3 badge follows the active recording through pause, resume and save", async () => {
  const dir = resolve("artifacts/extension");
  const context = await chromium.launchPersistentContext("", {
    ...(process.env.OWNVERO_CHROMIUM
      ? { executablePath: process.env.OWNVERO_CHROMIUM }
      : { channel: "chromium" }),
    args: [
      "--disable-extensions-except=" + dir,
      "--load-extension=" + dir,
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
    ],
  });
  try {
    const worker =
      context.serviceWorkers()[0] ||
      (await context.waitForEvent("serviceworker"));
    const p = await context.newPage();
    await p.goto(worker.url().replace("launch.js", "index.html"));
    await p.getByLabel("Recording mode").selectOption("Audio");
    await p.getByText("Start recording").click();
    const badge = () => worker.evaluate(() => chrome.action.getBadgeText({}));
    await expect.poll(badge).toBe("REC");
    await p.getByRole("button", { name: /^Pause/ }).click();
    await expect.poll(badge).toBe("Ⅱ");
    await p.getByRole("button", { name: /^Resume/ }).click();
    await expect.poll(badge).toBe("REC");
    await p.waitForTimeout(1300);
    await p.getByRole("button", { name: /^Stop/ }).click();
    await expect(
      p.getByRole("button", { name: "Play", exact: true }),
    ).toBeEnabled();
    await expect.poll(badge).toBe("");
  } finally {
    await context.close();
  }
});
