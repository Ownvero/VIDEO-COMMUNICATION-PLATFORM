// Run after npm run build. Use an isolated, pinned copy of axe-core:
// npm install --prefix /tmp/ownvero-accessibility --ignore-scripts axe-core@4.14.1
// OWNVERO_AXE=/tmp/ownvero-accessibility/node_modules/axe-core/axe.min.js node scripts/verify-accessibility.mjs
import { chromium, expect } from "@playwright/test";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { start } from "../server/index.mjs";
import { config } from "../server/auth.mjs";

const axe = process.env.OWNVERO_AXE;
if (!axe) throw Error("Set OWNVERO_AXE to a local axe.min.js file.");
const dir = await mkdtemp(join(tmpdir(), "ownvero-axe-"));
const server = await start(config({ PORT: "0", DATA_DIR: dir }));
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.OWNVERO_CHROMIUM || undefined,
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
    ],
  });
  const page = await browser.newPage({
    viewport: { width: 1380, height: 880 },
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const failures = [];
  await page.addInitScript({ path: axe });
  await page.goto("http://127.0.0.1:" + server.address().port + "/");
  console.log(
    "Chromium",
    browser.version(),
    "axe-core",
    await page.evaluate(() => window.axe.version),
  );

  async function scan(view) {
    const result = await page.evaluate(async () => {
      // Inspect the chosen theme after foreground and background transitions
      // finish. Simultaneous transitions can cross at the same luminance.
      await new Promise(requestAnimationFrame);
      await Promise.allSettled(
        document
          .getAnimations()
          .filter((animation) => animation instanceof CSSTransition)
          .map((animation) => animation.finished),
      );
      const report = await window.axe.run();
      return {
        passed: report.passes.length,
        manual: report.incomplete.map((item) => item.id),
        violations: report.violations.map(({ id, impact, nodes }) => ({
          id,
          impact,
          nodes: nodes.map(({ target, failureSummary }) => ({
            target,
            failureSummary,
          })),
        })),
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    });
    await page.screenshot({
      path: "output/accessibility/" + view + ".png",
      animations: "disabled",
    });
    console.log(JSON.stringify({ view, ...result }));
    if (result.violations.length || result.overflow > 0) failures.push(view);
  }
  await button("Start recording").waitFor();
  await expect(button("Quick actions")).toBeVisible();
  await expect(button("Library")).toHaveAccessibleDescription("0");
  await expect(button("Try Smart edit")).toHaveAccessibleDescription(
    "16-second walkthrough",
  );
  await expect(button("Microphone")).toHaveAttribute("aria-pressed", "false");
  await scan("library");
  await click("Local storage");
  await scan("storage");
  await click("Close");
  await click("Quick actions");
  await scan("quick-actions");
  await page.keyboard.press("Escape");
  await click("Recording settings");
  await scan("settings");
  await click("Done");
  await page.getByLabel("Recording mode").selectOption("Camera");
  await click("Start recording");
  await button("Mark chapter").waitFor();
  await scan("recording");
  await page.getByRole("button", { name: /^Stop/ }).click();
  await button("Play").waitFor();
  await expect(button("Clip 1")).toHaveAccessibleDescription(/Camera/);
  await scan("studio");
  await page.getByText("Audio processing", { exact: true }).click();
  await page.getByLabel("Compressor").check();
  await click("Dark theme");
  await scan("studio-dark");
  await click("Export");
  await scan("export-dark");
  await click("Close");
  await click("Back to library");
  await page.locator("article .open").first().waitFor();
  await scan("library-dark");
  await page.setViewportSize({ width: 390, height: 844 });
  await scan("mobile");
  await page.locator("article .open").first().click();
  await button("Play").waitFor();
  await scan("studio-mobile");
  await click("Back to library");
  await page.setViewportSize({ width: 1380, height: 880 });
  await click("Light theme");
  await click("Try Smart edit");
  await button("Apply edits").waitFor({ timeout: 45000 });
  await scan("smart-edit");
  await click("Apply edits");
  await click("Guide");
  await page.getByAltText("Current guide frame").waitFor();
  await scan("guide");
  await click("Close");
  await click("Back to library");
  await page.getByLabel("Search recordings").fill("canvas");
  await page.locator(".searchHits button").first().waitFor();
  await scan("search");
  expect(failures).toEqual([]);
} finally {
  await browser?.close();
  const closed = once(server, "close");
  server.close();
  await closed;
  await server.closedDatabase;
  await rm(dir, { recursive: true, force: true });
}
