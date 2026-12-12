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
      "**/api/shares/" + token + "/comments?review=1",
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

test("a private chapter preview, frame pin and two successive review rounds connect Studio with a guest", async ({
  page,
  browser,
}) => {
  const problems = [];
  const guest = await browser.newPage({
    viewport: { width: 1380, height: 880 },
  });
  for (const p of [page, guest])
    p.on("pageerror", (err) => problems.push(err.message));
  const published = [];
  try {
    await page.goto("/");
    await page
      .locator("input[type=file]")
      .first()
      .setInputFiles("tests/native-fixture.mp4");
    await expect(button(page, "Play")).toBeEnabled();
    await click(page, "Guide");
    await page.getByLabel("Step title").fill("Opening");
    await page.getByLabel("Instructions").fill("Private planning note");
    await click(page, "Add step");
    await page.getByLabel("Step title").fill("Rough ending");
    await page.getByLabel("Step position").fill("1");
    await page.getByLabel("Instructions").fill("Do not publish");
    await click(page, "Save guide");
    await click(page, "Share");
    await expect(
      page.getByLabel("Include chapter titles and times"),
    ).not.toBeChecked();
    await expect(page.getByLabel("Request a review")).not.toBeChecked();
    const meta = page.waitForRequest(
      (r) => r.method() === "POST" && r.url().endsWith("/api/uploads"),
    );
    await click(page, "Publish link");
    const defaults = (await meta).postDataJSON();
    expect(defaults).not.toHaveProperty("chapters");
    expect(defaults).not.toHaveProperty("requestReview");
    const first = await page.getByLabel("Share URL").inputValue();
    published.push(first.split("/").pop());
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Close", exact: true })
      .click();
    await click(page, "Share");
    await page.getByLabel("Include chapter titles and times").check();
    await page.getByLabel("Shared chapter 2").fill("Handoff");
    await page.getByLabel("Request a review").check();
    await page
      .getByLabel("Question for the reviewer")
      .fill("Does the handoff make sense?");
    const opted = page.waitForRequest(
      (r) => r.method() === "POST" && r.url().endsWith("/api/uploads"),
    );
    await click(page, "Publish link");
    const record = (await opted).postDataJSON();
    expect(record.chapters).toEqual([
      { time: 0, title: "Opening" },
      { time: 1, title: "Handoff" },
    ]);
    expect(JSON.stringify(record)).not.toMatch(
      /Private planning note|Do not publish|Rough ending/,
    );
    const url = await page.getByLabel("Share URL").inputValue();
    const token = url.split("/").pop();
    published.push(token);
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Close", exact: true })
      .click();
    await click(page, "Back to library");
    await click(page, "Shared links");
    await click(page, "Awaiting review");
    await expect(page.locator(".managedLink")).toHaveCount(1);
    await click(page, "All links");
    await guest.goto(url);
    const player = guest.locator("video");
    await expect(button(guest, "Play video")).toBeVisible();
    await click(guest, "Next chapter");
    await expect
      .poll(() => player.evaluate((v) => v.currentTime))
      .toBeCloseTo(1);
    await guest.keyboard.press("[");
    await expect
      .poll(() => player.evaluate((v) => v.currentTime))
      .toBeCloseTo(0);
    await guest.keyboard.press("]");
    await expect
      .poll(() => player.evaluate((v) => v.currentTime))
      .toBeCloseTo(1);
    await click(guest, "Pin on video");
    await guest.keyboard.press("Escape");
    await expect(button(guest, "Place video pin")).toBeHidden();
    await click(guest, "Pin on video");
    await guest.keyboard.press("ArrowRight");
    await guest.keyboard.press("Enter");
    await expect(guest.getByText("Video pin attached")).toBeVisible();
    await click(guest, "Remove video pin");
    await click(guest, "Pin on video");
    const surface = button(guest, "Place video pin");
    const rect = await surface.boundingBox();
    await surface.click({
      position: { x: rect.width * 0.25, y: rect.height * 0.6 },
    });
    await expect(guest.getByText("Video pin attached")).toBeVisible();
    await guest.getByLabel("Display name").fill("Sam");
    await guest
      .getByLabel("Comment", { exact: true })
      .fill("Could the action sit here?");
    await click(guest, "Comment");
    const point = button(guest, "Show pin by Sam");
    await expect(point).toBeVisible();
    await guest.reload();
    await click(guest, "Next chapter");
    await expect(point).toBeVisible();
    await point.click();
    await expect(guest.locator(".comment.selectedNote")).toContainText(
      "Could the action sit here?",
    );
    for (const width of [320, 390, 810, 1380]) {
      await guest.setViewportSize({ width, height: 880 });
      await expect
        .poll(() =>
          point.evaluate((btn) => {
            const parent = btn.parentElement.getBoundingClientRect();
            const p = btn.getBoundingClientRect();
            return (p.x + p.width / 2 - parent.x) / parent.width;
          }),
        )
        .toBeCloseTo(0.25, 1);
      expect(
        await guest.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
      if (width === 390)
        await guest.screenshot({
          path: "output/playwright/decision-mobile.png",
          fullPage: true,
        });
    }
    await guest.screenshot({
      path: "output/playwright/decision.png",
      fullPage: true,
    });
    await click(guest, "Request changes");
    await guest.getByLabel("Reviewer name").fill("Sam");
    await expect(button(guest, "Send change request")).toBeDisabled();
    await guest
      .getByLabel("What needs to change?")
      .fill("Make the button easier to find.");
    await click(guest, "Send change request");
    await expect(guest.locator(".decisionCard")).toContainText(
      "Changes requested",
    );
    await click(page, "Refresh shared links");
    await click(page, "Changes requested");
    const item = page.locator(".managedLink");
    await expect(item).toHaveCount(1);
    await expect(item).toContainText("Sam");
    await expect(item).toContainText("Make the button easier to find.");
    await expect(item.locator(".timeLink")).toHaveAttribute(
      "href",
      url + "?t=1",
    );
    await page.evaluate(() =>
      Promise.all(
        document
          .getAnimations()
          .filter((a) => a instanceof CSSTransition)
          .map((a) => a.finished.catch(() => {})),
      ),
    );
    await page.screenshot({
      path: "output/playwright/review-list.png",
      fullPage: true,
    });
    for (const width of [320, 390, 768, 1024, 1380]) {
      await page.setViewportSize({ width, height: 880 });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
      if (width === 390)
        await page.screenshot({
          path: "output/playwright/review-list-mobile.png",
          fullPage: true,
        });
    }
    await click(page, "Request again");
    await page
      .getByLabel("Question for the reviewer")
      .fill("Are the steps clear?");
    await click(page, "Save changes");
    await expect(page.getByRole("dialog")).toBeHidden();
    await click(page, "Awaiting review");
    await expect(item).toContainText("Are the steps clear?");
    await item.locator("summary").click();
    await expect(item.locator("details")).toContainText(
      "Make the button easier to find.",
    );
    await click(guest, "Refresh comments");
    await expect(guest.locator(".decisionCard")).toContainText(
      "Are the steps clear?",
    );
    await click(guest, "Approve");
    await click(guest, "Send approval");
    await expect(guest.locator(".decisionCard")).toContainText("Approved");
    await click(page, "Refresh shared links");
    await click(page, "Approved");
    await expect(item).toContainText("Sam");
    expect(problems).toEqual([]);
  } finally {
    await guest.close();
    for (const token of published)
      await page.request.delete("/api/shares/" + token, { headers });
  }
});
