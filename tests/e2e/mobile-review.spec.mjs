import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

// Upload a complete, playable 16 s walkthrough to the isolated test host.
// The review link and all feedback belong only to this run.
const headers = { "X-Ownvero": "1" };
async function publish(request) {
  const media = await readFile("public/walkthrough.mp4");
  const reply = await request.post("/api/uploads", {
    headers,
    data: {
      title: "Build a canvas style in Studio",
      mime: "video/mp4",
      size: media.length,
      duration: 16,
      download: false,
      chapters: [
        { time: 0, title: "Choose a palette" },
        { time: 5.8, title: "Set the aspect ratio to square" },
        { time: 8.15, title: "Round the corners" },
        { time: 12.3, title: "Save the style" },
      ],
      cues: [
        { start: 0, end: 3.4, text: "Choose a colour palette for the canvas." },
        { start: 5.8, end: 7.8, text: "Set the aspect ratio to square." },
        {
          start: 8.15,
          end: 10.25,
          text: "Adjust the padding and round the corners.",
        },
        {
          start: 12.3,
          end: 15.6,
          text: "Save the style and preview your video.",
        },
      ],
    },
  });
  expect(reply.ok()).toBe(true);
  const { id } = await reply.json();
  const url = "/api/uploads/" + id;
  const patch = await request.patch(url, {
    headers: {
      ...headers,
      "Upload-Offset": "0",
      "Content-Type": "application/octet-stream",
    },
    data: media,
  });
  expect(patch.ok()).toBe(true);
  const completed = await request.post(url + "/complete", {
    headers,
    data: {},
  });
  expect(completed.ok()).toBe(true);
  return (await completed.json()).token;
}
test("published video supports touch, keyboard, chapter and fullscreen navigation on a narrow display", async ({
  browser,
  browserName,
  request,
  baseURL,
}, info) => {
  const page = await browser.newPage({
    baseURL,
    viewport: { width: 320, height: 740 },
    hasTouch: true,
    isMobile: browserName !== "firefox",
  });
  const axe = browserName === "chromium" && process.env.OWNVERO_AXE;
  if (axe) await page.addInitScript({ path: axe });
  async function scan(view) {
    if (!axe) return;
    const report = await page.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      await Promise.allSettled(
        document
          .getAnimations()
          .filter((a) => a instanceof CSSTransition)
          .map((a) => a.finished),
      );
      const result = await window.axe.run();
      return {
        version: window.axe.version,
        violations: result.violations.map((v) => ({
          id: v.id,
          nodes: v.nodes.map((n) => n.target),
        })),
        passed: result.passes.length,
        manual: result.incomplete.map((i) => i.id),
      };
    });
    console.log(JSON.stringify({ view, ...report }));
    expect.soft(report.violations).toEqual([]);
  }
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const token = await publish(request);
  const btn = (name) => page.getByRole("button", { name, exact: true });
  const movie = page.locator("video");
  const at = () => movie.evaluate((v) => v.currentTime);
  try {
    await page.goto("/s/" + token);
    await expect(btn("Play video")).toBeVisible();
    await scan("320 Comments");
    await btn("Play video").tap();
    await expect.poll(at).toBeGreaterThan(0.1);
    await btn("Pause").tap();
    await expect.poll(() => movie.evaluate((v) => v.paused)).toBe(true);
    await btn("Mute").tap();
    await expect.poll(() => movie.evaluate((v) => v.muted)).toBe(true);
    await btn("Captions").tap();
    await expect
      .poll(() => movie.evaluate((v) => v.textTracks[0].mode))
      .toBe("hidden");
    await page.keyboard.press("c");
    await expect
      .poll(() => movie.evaluate((v) => v.textTracks[0].mode))
      .toBe("showing");
    await btn("Next chapter").tap();
    await expect.poll(at).toBeCloseTo(5.8);
    const chapterList = page.getByTitle("Show chapter list");
    await expect(chapterList).toHaveAccessibleName(
      /Set the aspect ratio to square 2 \/ 4/,
    );
    for (const width of [320, 360, 375, 390, 414, 430]) {
      await page.setViewportSize({ width, height: 780 });
      await expect(page.locator(".controlStrip")).toBeVisible();
      const layout = await page.evaluate(() => {
        const strips = [
          ...document.querySelectorAll(".controlStrip,.chapterBar,.reviewTabs"),
        ];
        const controls = [
          ...document.querySelectorAll(
            ".controlStrip .icon,.chapterBar button,.controlStrip select",
          ),
        ]
          .map((b) => b.getBoundingClientRect())
          .filter((r) => r.width);
        return {
          page: document.documentElement.scrollWidth,
          overflow: Math.max(
            ...strips.map((e) => e.scrollWidth - e.clientWidth),
          ),
          minWidth: Math.min(...controls.map((r) => r.width)),
          minHeight: Math.min(...controls.map((r) => r.height)),
        };
      });
      expect(layout.page).toBeLessThanOrEqual(width);
      expect(layout.overflow).toBe(0);
      expect(layout.minWidth).toBeGreaterThanOrEqual(40);
      expect(layout.minHeight).toBeGreaterThanOrEqual(40);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const slider = page.getByLabel("Seek video");
    const box = await slider.boundingBox();
    await slider.tap({ position: { x: box.width / 2, y: box.height / 2 } });
    await expect.poll(at).toBeCloseTo(8, 0);
    await chapterList.tap();
    const item = page.locator(".cue").filter({ hasText: "Round the corners" });
    await item.tap();
    await expect.poll(at).toBeCloseTo(8.15);
    await expect(movie).toBeInViewport({ ratio: 0.95 });
    await page.screenshot({
      path: "output/playwright/" + browserName + "-mobile-chapters.png",
      fullPage: true,
      animations: "disabled",
    });
    await scan("390 Chapters");
    await btn("Transcript").tap();
    await page.getByLabel("Search transcript").fill("Save");
    await page.locator(".cue").tap();
    await expect.poll(at).toBeCloseTo(12.3);
    await expect(movie).toBeInViewport({ ratio: 0.95 });
    await scan("390 Transcript");
    await page.keyboard.press("[");
    await expect.poll(at).toBeCloseTo(8.15);
    await page.keyboard.press("ArrowLeft");
    await expect.poll(at).toBeCloseTo(3.15);
    if (await page.evaluate(() => document.fullscreenEnabled)) {
      await btn("Fullscreen").tap();
      await expect(btn("Exit fullscreen")).toBeVisible();
      await expect(btn("Exit fullscreen")).toBeInViewport({ ratio: 1 });
      await btn("Exit fullscreen").tap();
      await expect(btn("Fullscreen")).toBeVisible();
      await page.setViewportSize({ width: 844, height: 390 });
      await btn("Fullscreen").tap();
      await expect(btn("Exit fullscreen")).toBeVisible();
      await expect(btn("Exit fullscreen")).toBeInViewport({ ratio: 1 });
      await btn("Next chapter").tap();
      await expect.poll(at).toBeCloseTo(5.8);
      await expect(movie).toBeInViewport({ ratio: 0.95 });
      const frame = await page.evaluate(() => {
        const el = document.fullscreenElement;
        const buttons = el
          .querySelector(".controlStrip")
          .getBoundingClientRect();
        return {
          width: innerWidth,
          height: innerHeight,
          controlsBottom: buttons.bottom,
          controlsRight: buttons.right,
        };
      });
      console.log("Fullscreen viewport and controls", frame);
      expect(frame.controlsBottom).toBeLessThanOrEqual(frame.height);
      expect(frame.controlsRight).toBeLessThanOrEqual(frame.width);
      await page.screenshot({
        path: "output/playwright/" + browserName + "-mobile-fullscreen.png",
        clip: { x: 0, y: 0, width: frame.width, height: frame.height },
        fullPage: true,
        animations: "disabled",
      });
      await scan("Fullscreen");
      await page.keyboard.press("f");
      await expect
        .poll(() => page.evaluate(() => !document.fullscreenElement))
        .toBe(true);
    } else {
      console.log("Fullscreen API unavailable");
      info.annotations.push({
        type: "manual",
        description: "Fullscreen API unavailable in this browser",
      });
    }
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    const response = await request.delete("/api/shares/" + token, { headers });
    expect(response.ok()).toBe(true);
  }
});
