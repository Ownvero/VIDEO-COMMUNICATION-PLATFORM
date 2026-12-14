import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

const button = (page, name) => page.getByRole("button", { name, exact: true });
const click = (page, name) => button(page, name).click();
const shot = (page, name) =>
  page.screenshot({ path: "output/playwright/" + name + ".png" });
async function open(page, fixture) {
  await page.goto("/");
  await page.locator("input[type=file]").first().setInputFiles(fixture);
  await expect(button(page, "Play")).toBeEnabled();
}
const speech = "/api/transcription";
const {
  TEST_SPEECH,
  OWNVERO_WHISPER_CLI,
  OWNVERO_WHISPER_MODEL,
  OWNVERO_WHISPER_DIR,
} = process.env;

if (
  TEST_SPEECH &&
  OWNVERO_WHISPER_CLI &&
  (OWNVERO_WHISPER_MODEL || OWNVERO_WHISPER_DIR)
) {
  test("Local Whisper recognises generated speech from an edited mix, ready for correction and export", async ({
    page,
  }) => {
    const posts = [];
    page.on("request", (r) => {
      if (r.method() === "POST") posts.push(r);
    });
    await open(page, TEST_SPEECH);
    await page.getByLabel("Playhead", { exact: true }).fill("4.5");
    await click(page, "Split");
    await click(page, "Delete clip");
    await click(page, "Captions");
    await expect(button(page, "Generate captions")).toBeVisible();
    expect(posts).toHaveLength(0);
    const selected = OWNVERO_WHISPER_DIR
      ? await page.getByLabel("Speech model").inputValue()
      : undefined;
    await shot(page, "speech-ready");
    await click(page, "Generate captions");
    await expect(button(page, "Use captions")).toBeVisible({ timeout: 20000 });
    expect(posts).toHaveLength(1);
    const request = posts[0];
    expect(request.url()).toBe(new URL(speech, page.url()).href);
    expect(request.headers()["content-type"]).toBe("audio/wav");
    expect(request.headers()["x-ownvero-model"]).toBe(selected);
    const size = Number(await request.headerValue("content-length"));
    expect(Math.abs((size - 44) / 32000 - 4.5)).toBeLessThan(0.05);
    const preview = page.getByLabel("Caption preview");
    await expect(preview).toContainText(/welcome/i);
    const confidence = preview.getByText(/% confidence/).first();
    await expect(confidence).toBeVisible();
    await confidence.click();
    await expect(preview.getByText(/Whisper estimates/).first()).toBeVisible();
    await expect(preview.locator("bdi").first()).toHaveText(/welcome/i);
    await expect(page.getByLabel("Caption text")).toHaveCount(0);
    await shot(page, "speech-review");
    await click(page, "Use captions");
    const first = page.getByLabel("Caption text").first();
    await expect(first).toHaveValue(/welcome/i);
    await first.fill("A corrected opening.");
    await click(page, "Export");
    const download = page.waitForEvent("download");
    await click(page, "SRT captions");
    const text = await readFile(await (await download).path(), "utf8");
    expect(text).toContain("A corrected opening.");
    expect(text).toContain(" --> ");
    expect(text).not.toContain("confidence");
    for (const match of text.matchAll(/--> (\d+):(\d+):(\d+),(\d+)/g)) {
      const [, h, m, s, ms] = match.map(Number);
      expect(3600 * h + 60 * m + s + ms / 1000).toBeLessThanOrEqual(4.5);
    }
  });
}

// Deterministic browser cases exercise the UI even without external weights.
// These mock only the local service, leaving real timeline rendering enabled.
test("No audio is posted without setup or authentication", async ({ page }) => {
  let locked = true;
  let sent = 0;
  await page.route("**" + speech, async (route) => {
    if (route.request().method() === "POST") sent++;
    return route.fulfill(
      locked
        ? { status: 401, json: { error: "Sign in" } }
        : { json: { available: false } },
    );
  });
  await open(page, "tests/native-fixture.mp4");
  await click(page, "Captions");
  await expect(
    page.getByText(/Sign in with your publishing key/),
  ).toBeVisible();
  locked = false;
  await click(page, "Check again");
  await page.getByText("Set up offline transcription").click();
  await expect(page.getByText("OWNVERO_WHISPER_MODEL")).toBeVisible();
  await expect(button(page, "Generate captions")).toHaveCount(0);
  await expect(button(page, "Import SRT or VTT")).toBeEnabled();
  expect(sent).toBe(0);
});

test("Cancel, discard, replace and undo a draft without applying stale timings", async ({
  page,
}) => {
  const posts = [];
  let unblock;
  const delay = new Promise((resolve) => {
    unblock = resolve;
  });
  await page.route("**" + speech, async (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: { available: true, language: "auto" } });
    posts.push(route.request());
    if (posts.length === 1) await delay;
    await route
      .fulfill({
        json: {
          captions: "1\n00:00:00,050 --> 00:00:03,800\nProposed caption\n",
        },
      })
      .catch(() => {});
  });
  await open(page, "tests/native-fixture.mp4");
  await click(page, "Captions");
  await click(page, "Caption at playhead");
  const text = page.getByLabel("Caption text");
  await text.fill("Manual words");
  await page.getByLabel("Spoken language").selectOption("fr");
  await click(page, "Generate captions");
  await expect.poll(() => posts.length).toBe(1);
  expect(posts[0].headers()["x-ownvero-language"]).toBe("fr");
  await click(page, "Cancel transcription");
  unblock();
  await expect(page.getByText("Generation cancelled.")).toBeVisible();
  await expect(text).toHaveValue("Manual words");
  await click(page, "Generate captions");
  await expect(button(page, "Replace captions")).toBeVisible();
  await click(page, "Discard");
  await expect(text).toHaveValue("Manual words");
  await click(page, "Generate captions");
  await click(page, "Replace captions");
  await expect(text).toHaveValue("Proposed caption");
  await click(page, "Undo");
  await expect(text).toHaveValue("Manual words");
  await click(page, "Generate captions");
  await expect(button(page, "Replace captions")).toBeVisible();
  await page.getByLabel("Playhead", { exact: true }).fill("1");
  await click(page, "Split");
  await expect(button(page, "Replace captions")).toHaveCount(0);
  await expect(button(page, "Generate captions")).toBeVisible();
  await expect(text).toHaveValue("Manual words");
});

test("A muted timeline is rejected before transferring any audio", async ({
  page,
}) => {
  let sent = 0;
  await page.route("**" + speech, async (route) => {
    if (route.request().method() === "POST") sent++;
    return route.fulfill({ json: { available: true, language: "en" } });
  });
  await open(page, "tests/native-fixture.mp4");
  await page.getByLabel("Volume", { exact: true }).fill("0");
  await click(page, "Captions");
  await click(page, "Generate captions");
  await expect(page.getByRole("alert")).toContainText("silent or too quiet");
  expect(sent).toBe(0);
  await expect(button(page, "Import SRT or VTT")).toBeEnabled();
});

test("Selecting a verified model restricts the language without uploading audio", async ({
  page,
}) => {
  let sent = 0;
  await page.route("**" + speech, async (route) => {
    if (route.request().method() === "POST") sent++;
    await route.fulfill({
      json: {
        available: true,
        language: "en",
        models: [
          { id: "tiny.en", language: "en" },
          { id: "tiny", language: "auto" },
        ],
      },
    });
  });
  await open(page, "tests/native-fixture.mp4");
  await click(page, "Captions");
  const model = page.getByLabel("Speech model");
  const language = page.getByLabel("Spoken language");
  await expect(model).toHaveValue("tiny.en");
  await expect(language).toHaveCount(0);
  await model.selectOption("tiny");
  await expect(language).toHaveValue("auto");
  await language.selectOption("fr");
  await model.selectOption("tiny.en");
  await expect(language).toHaveCount(0);
  expect(sent).toBe(0);
});
