import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
const button = (page, name) => page.getByRole("button", { name, exact: true });
const click = (page, name) => button(page, name).click();
const headers = { "X-Ownvero": "1" };

test("viewer controls, timed threads, chapters and anonymous feedback survive reload", async ({
  page,
}) => {
  const problems = [];
  page.on("pageerror", (err) => problems.push(err.message));
  const video = await readFile("tests/native-fixture.mp4");
  const upload = await page.request.post("/api/uploads", {
    headers,
    data: {
      title: "Video review",
      mime: "video/mp4",
      size: video.length,
      duration: 2,
      download: false,
      cues: [
        { start: 0, end: 1, text: "First scene" },
        { start: 1, end: 2, text: "Second scene" },
      ],
    },
  });
  expect(upload.ok()).toBe(true);
  const { id } = await upload.json();
  const url = "/api/uploads/" + id;
  expect(
    (
      await page.request.patch(url, {
        headers: {
          ...headers,
          "Upload-Offset": "0",
          "Content-Type": "application/octet-stream",
        },
        data: video,
      })
    ).ok(),
  ).toBe(true);
  const { token } = await (
    await page.request.post(url + "/complete", { headers, data: {} })
  ).json();
  const path = "/s/" + token;
  try {
    await page.route(
      "**/api/shares/" + token + "/comments",
      (route) =>
        route.fulfill({
          status: 503,
          json: { error: "Temporary interruption" },
        }),
      { times: 1 },
    );
    await page.goto(path + "?t=1");
    const player = page.locator("video");
    await expect
      .poll(() => player.evaluate((v) => v.currentTime))
      .toBeCloseTo(1);
    await expect(
      page.getByText("Comments may be out of date.", { exact: false }),
    ).toBeVisible();
    await click(page, "Refresh comments");
    await expect(
      page.getByText("Comments may be out of date.", { exact: false }),
    ).toBeHidden();
    await page.getByLabel("Playback speed").selectOption("1.5");
    expect(await player.evaluate((v) => v.playbackRate)).toBe(1.5);
    await click(page, "Mute");
    expect(await player.evaluate((v) => v.muted)).toBe(true);
    await click(page, "Captions");
    await expect(button(page, "Captions")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await click(page, "Hide discussion");
    await expect(page.getByRole("complementary")).toBeHidden();
    await click(page, "Show discussion");
    await click(page, "Edit shared link");
    await page.getByLabel("Published title").fill("Product walkthrough");
    await page
      .getByLabel("Message for viewers")
      .fill("Please check the final handoff.");
    await click(page, "Draft from captions");
    await page.getByLabel("Chapter 2 title").fill("Handoff");
    await page.getByLabel("Show download button").check();
    await click(page, "Save changes");
    await expect(
      page.getByRole("heading", { name: "Product walkthrough" }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Download video" }),
    ).toBeVisible();
    await click(page, "Chapters");
    await page.locator(".cue").filter({ hasText: "First scene" }).click();
    await expect
      .poll(() => player.evaluate((v) => v.currentTime))
      .toBeCloseTo(0);
    await click(page, "Transcript");
    await page.getByLabel("Search transcript").fill("Second");
    await expect(page.locator(".cue")).toHaveCount(1);
    await page.locator(".cue").click();
    await expect
      .poll(() => player.evaluate((v) => v.currentTime))
      .toBeCloseTo(1);
    await click(page, "Comments");
    await page.getByLabel("Display name").fill("Reviewer");
    await page
      .getByLabel("Comment", { exact: true })
      .fill("Please clarify the ending");
    await click(page, "Comment");
    await click(page, "Reply");
    await page.getByLabel("Comment", { exact: true }).fill("Added context");
    await click(page, "Send reply");
    await expect(
      page.getByText("Added context", { exact: true }),
    ).toBeVisible();
    await click(page, "Resolve");
    await expect(button(page, "Reopen")).toBeVisible();
    await click(page, "Helpful");
    await expect(button(page, "Helpful")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.reload();
    await expect(button(page, "Helpful")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await click(page, "Reopen");
    await expect(button(page, "Resolve")).toBeVisible();
    await page.screenshot({
      path: "output/playwright/review.png",
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await click(page, "Dark theme");
    await page.evaluate(() =>
      Promise.all(
        document
          .getAnimations()
          .filter((a) => a instanceof CSSTransition)
          .map((a) => a.finished.catch(() => {})),
      ),
    );
    await page.screenshot({
      path: "output/playwright/review-mobile.png",
      fullPage: true,
    });
    for (const width of [320, 390, 768, 800, 1024, 1380]) {
      await page.setViewportSize({ width, height: 844 });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
      expect(
        await page
          .locator(".controlStrip")
          .evaluate((e) => e.scrollWidth <= e.clientWidth),
      ).toBe(true);
    }
    await page.goto("/");
    await click(page, "Shared links");
    const item = page
      .locator(".managedLink")
      .filter({ hasText: "Product walkthrough" });
    await expect(item).toContainText("2 comments");
    await expect(item).toContainText("1 open thread");
    await item.getByRole("button", { name: "Edit shared link" }).click();
    await page.getByLabel("Allow new comments and replies").uncheck();
    await click(page, "Save changes");
    await expect(page.getByRole("dialog")).toBeHidden();
    await page.goto(path);
    await expect(page.getByText("This discussion is read-only.")).toBeVisible();
    expect(problems).toEqual([]);
  } finally {
    await page.request.delete("/api/shares/" + token, { headers });
  }
});
