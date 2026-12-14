// A deliberately small, identical editing journey on all three engines.
// Run after npm run build and npx playwright install chromium firefox webkit.
import { chromium, firefox, webkit, expect } from "@playwright/test";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { start } from "../server/index.mjs";
import { config } from "../server/auth.mjs";
import assert from "node:assert/strict";

const dir = await mkdtemp(join(tmpdir(), "ownvero-engines-"));
const server = await start(config({ DATA_DIR: dir, PORT: "0" }));
const url = "http://127.0.0.1:" + server.address().port;
const engines = { chromium, firefox, webkit };
const selected =
  process.argv.length > 2 ? process.argv.slice(2) : Object.keys(engines);
const failures = [];
try {
  for (const name of selected) {
    let browser;
    const result = { name };
    try {
      const engine = engines[name];
      browser = await engine.launch({
        executablePath:
          process.env["OWNVERO_" + name.toUpperCase()] || undefined,
      });
      result.version = browser.version();
      const page = await browser.newPage({
        viewport: { width: 1380, height: 880 },
      });
      page.setDefaultTimeout(30000);
      const errors = [];
      if (process.env.BROWSER_DEBUG) {
        page.on("console", (m) => console.error(name, m.text()));
        page.on("pageerror", (e) => console.error(name, e));
      }
      page.on("pageerror", (e) => errors.push(e.message));
      const button = (name) => page.getByRole("button", { name, exact: true });
      const fits = async (width, height) => {
        await page.setViewportSize({ width, height });
        await expect
          .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
          .toBeLessThanOrEqual(width);
      };
      const capture = async (label) => {
        if (process.env.OWNVERO_SHOTS)
          await page.screenshot({
            path: join(process.env.OWNVERO_SHOTS, name + "-" + label + ".png"),
          });
      };
      await page.goto(url);
      await expect(
        page.getByRole("heading", { name: "Library", exact: true }),
      ).toBeVisible({ timeout: 20000 });
      result.capabilities = await page.evaluate(async () => {
        const support = async (api, config) =>
          !!(await api?.isConfigSupported?.(config).catch(() => null))
            ?.supported;
        const video = (codec) =>
          support(globalThis.VideoEncoder, {
            codec,
            width: 1280,
            height: 720,
            framerate: 30,
            bitrate: 2e6,
          });
        const audio = (codec) =>
          support(globalThis.AudioEncoder, {
            codec,
            numberOfChannels: 2,
            sampleRate: 48000,
            bitrate: 160000,
          });
        const v = document.createElement("video");
        return {
          displayPicker: !!navigator.mediaDevices?.getDisplayMedia,
          recorder: !!globalThis.MediaRecorder,
          disk: !!navigator.storage?.getDirectory,
          mp4Playback: v.canPlayType(
            'video/mp4; codecs="avc1.42001f,mp4a.40.2"',
          ),
          webmPlayback: v.canPlayType('video/webm; codecs="vp9,opus"'),
          h264: await video("avc1.42001f"),
          vp9: await video("vp09.00.31.08"),
          aac: await audio("mp4a.40.2"),
          opus: await audio("opus"),
        };
      });
      if (result.capabilities.recorder) {
        await expect(button("Start recording")).toBeEnabled();
      } else {
        await expect(button("Start recording")).toHaveCount(0);
        await expect(
          page.getByText(/This browser cannot record/),
        ).toBeVisible();
      }
      await capture("library");
      await fits(320, 640);
      await fits(375, 740);
      await capture("library-mobile");
      await fits(1380, 880);
      await button("Dark theme").click();
      await expect(button("Light theme")).toBeVisible();
      await page.getByText("Trim and split clips", { exact: true }).click();
      if (process.env.BROWSER_DEBUG)
        page
          .getByRole("alert")
          .waitFor({ timeout: 18000 })
          .then(async () =>
            console.error(await page.getByRole("alert").first().textContent()),
          )
          .catch(() => {});
      await expect(button("Play")).toBeEnabled({ timeout: 20000 });
      await capture("studio");
      await fits(320, 640);
      await fits(375, 740);
      await expect
        .poll(() =>
          page
            .locator(".ticks time")
            .evaluateAll((times) =>
              times
                .slice(1)
                .every(
                  (time, i) =>
                    time.getBoundingClientRect().left >=
                    times[i].getBoundingClientRect().right + 4,
                ),
            ),
        )
        .toBe(true);
      await capture("studio-mobile");
      await fits(1380, 880);
      await page.getByLabel("Playhead", { exact: true }).fill("1");
      await button("Split").click();
      await expect(button("Undo")).toBeEnabled();
      await expect(
        page.getByText("Saved locally", { exact: true }),
      ).toBeVisible();
      await page.reload();
      await expect(button("Light theme")).toBeVisible();
      await page.locator("article .open").click();
      await expect(button("Undo")).toBeEnabled({ timeout: 15000 });
      await button("Undo").click();
      await expect(button("Redo")).toBeEnabled();
      await button("Redo").click();
      await button("Export").click();
      const plan = page.locator(".precise .plan");
      await expect(plan).not.toContainText("Checking");
      result.plan = await plan.innerText();
      const pending = page.waitForEvent("download");
      await button("Editable project").click();
      const download = await pending;
      await download.saveAs(join(dir, name + ".ownvero"));
      assert.equal(await download.failure(), null);
      const bytes = await readFile(join(dir, name + ".ownvero"));
      assert.equal(bytes.subarray(0, 4).toString(), "OVR1");
      const end = 8 + bytes.readUInt32BE(4);
      const manifest = JSON.parse(bytes.subarray(8, end));
      assert.equal(manifest.edit.clips.length, 3);
      assert.equal(manifest.sources[0].bytes, bytes.length - end);
      if (!result.capabilities.recorder && result.capabilities.mp4Playback) {
        // Playback-only WebKit builds need the alternate lesson. Exercise the
        // actual analysis and edit, even when capture itself is unavailable.
        await page.goto(url);
        const movie = page.waitForResponse("**/walkthrough.mp4");
        await button("Try Smart edit").click();
        assert.equal((await movie).ok(), true);
        await expect(button("Apply edits")).toBeEnabled({ timeout: 60000 });
        await button("Apply edits").click();
        await expect(page.locator(".chapterTrack button")).toHaveCount(4);
        await expect(page.locator(".clips .clip")).toHaveCount(3);
        result.mp4Lesson = "pass";
      }
      assert.deepEqual(errors, []);
      result.journey = "pass";
    } catch (error) {
      result.journey = "failed";
      failures.push(name);
      console.error(name, error);
    } finally {
      await browser?.close();
    }
    console.log("BROWSER", JSON.stringify(result));
  }
} finally {
  const closed = once(server, "close");
  server.close();
  await closed;
  await server.closedDatabase;
  await rm(dir, { recursive: true, force: true });
}
assert.deepEqual(failures, []);
