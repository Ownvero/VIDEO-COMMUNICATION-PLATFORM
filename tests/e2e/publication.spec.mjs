import { test, expect } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
const button = (p, name) => p.getByRole("button", { name, exact: true });
const headers = { "X-Ownvero": "1" };

test("background publication survives closing Studio, checks part hashes and returns the original link after later edits", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles("tests/native-fixture.mp4");
  await button(page, "Share").click();
  const opt = page.getByLabel(
    "Let the server finish publishing in the background",
  );
  await expect(opt).not.toBeChecked();
  await opt.check();
  const patch = page.waitForRequest(
    (req) => req.method() === "PATCH" && req.url().includes("/api/uploads/"),
  );
  const done = page.waitForResponse((res) => res.url().endsWith("/complete"));
  await button(page, "Publish link").click();
  const upload = await patch;
  const video = await readFile("tests/native-fixture.mp4");
  expect(upload.headers()["upload-checksum"]).toBe(
    "sha256 " + createHash("sha256").update(video).digest("base64"),
  );
  const response = await done;
  expect(response.status()).toBe(202);
  const { id } = await response.json();
  const fresh = await context.newPage();
  await page.close();
  let result;
  try {
    await expect
      .poll(async () => {
        const status = await fresh.request.get(
          "/api/uploads/" + id + "/publication",
          { headers },
        );
        expect(status.ok()).toBe(true);
        result = await status.json();
        return result.state;
      })
      .toBe("published");
    const media = await fresh.request.get(
      "/api/shares/" + result.token + "/media",
    );
    expect((await media.body()).equals(video)).toBe(true);
    await fresh.goto("/");
    await fresh.locator("article .open").click();
    await fresh.getByLabel("Text overlay").fill("Later edit");
    await expect(fresh.locator("header .saved")).toHaveText("Saved locally");
    await button(fresh, "Share").click();
    await expect(button(fresh, "Resume upload")).toHaveCount(0);
    await button(fresh, "Check publication").click();
    await expect(fresh.getByLabel("Share URL")).toHaveValue(
      new RegExp("/s/" + result.token + "$"),
    );
  } finally {
    if (result?.token)
      await fresh.request.delete("/api/shares/" + result.token, { headers });
  }
});
