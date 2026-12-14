import { test, expect } from "@playwright/test";

function button(page, name) {
  return page.getByRole("button", { name, exact: true });
}
test("open a matching caption offline, return to the query and jump from quick actions", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await page.getByText("Trim and split clips", { exact: true }).click();
  await expect(button(page, "Play")).toBeEnabled();
  await button(page, "Back to library").click();
  await page.locator("article").waitFor();
  await context.setOffline(true);
  await page.keyboard.press("Control+/");
  const search = page.getByLabel("Search recordings");
  await expect(search).toBeFocused();
  await search.fill("Undo to restore.");
  await expect(page.locator(".resultCount")).toHaveText("1 recording");
  const hit = page.locator(".searchHits button");
  await expect(hit.locator("mark")).toHaveText("Undo to restore.");
  const expected = await hit.locator("time").innerText();
  expect(expected).toMatch(/^00:05\./);
  await hit.click();
  await expect(button(page, "Play")).toBeEnabled();
  const transport = page.locator(".transport time");
  await expect(transport).toContainText(expected);
  await button(page, "Back to library").click();
  await expect(search).toHaveValue("Undo to restore.");
  await expect(search).toBeFocused();
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await page.keyboard.press("Control+k");
  const find = page.getByLabel("Find action");
  await find.fill("unmatched");
  await find.press("ArrowDown");
  await find.press("Enter");
  await expect(page.getByText("No actions match your search.")).toBeVisible();
  await find.fill("split the clip");
  await expect(page.locator(".commandResult mark")).toHaveText(
    "split the clip",
  );
  await find.press("Enter");
  await expect(button(page, "Play")).toBeEnabled();
  await expect(transport).toHaveText(/^00:02\./);
});

test("search narrowing cannot move hidden projects and mobile controls stay within the viewport", async ({
  page,
}) => {
  await page.goto("/");
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles(["tests/native-fixture.mp4", "tests/server-colours.webm"]);
  await expect(page.locator("article")).toHaveCount(2);
  await button(page, "Select recordings").click();
  await button(page, "Select all").click();
  await page.getByLabel("Search recordings").fill("native");
  await expect(page.locator("article")).toHaveCount(1);
  await expect(button(page, "Archive selected")).toBeDisabled();
  await button(page, "Select all").click();
  await button(page, "Archive selected").click();
  await expect(page.locator("article")).toHaveCount(0);
  await button(page, "Clear search").click();
  await expect(page.locator("article h3")).toHaveText("server-colours");
  await button(page, "List view").click();
  const mode = page.getByLabel("Recording mode");
  if (await mode.isVisible()) await mode.selectOption("Screen + camera");
  else await expect(page.locator(".captureUnavailable")).toBeVisible();
  for (const width of [320, 375, 648, 860]) {
    await page.setViewportSize({ width, height: 780 });
    const bounds = await page.evaluate(() => {
      const nav = document.querySelector("nav[aria-label=Workspace]");
      return {
        document: document.documentElement.scrollWidth,
        overflow: nav.scrollWidth - nav.clientWidth,
        search: document.querySelector("input[aria-label='Search recordings']")
          .clientWidth,
      };
    });
    expect(bounds.document).toBeLessThanOrEqual(width);
    expect(bounds.overflow).toBeLessThanOrEqual(0);
    expect(bounds.search).toBeGreaterThanOrEqual(170);
  }
});
