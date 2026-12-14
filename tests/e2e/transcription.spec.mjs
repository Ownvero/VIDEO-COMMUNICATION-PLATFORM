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
  TEST_SPEECH_EXPECT = "welcome",
  TEST_SPEECH_DETECT = "en",
  TEST_SPEECH_MODEL,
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
    if (TEST_SPEECH_MODEL)
      await page.getByLabel("Speech model").selectOption(TEST_SPEECH_MODEL);
    const selected = (await page.getByLabel("Speech model").count())
      ? await page.getByLabel("Speech model").inputValue()
      : undefined;
    if (OWNVERO_WHISPER_DIR) {
      await page.getByText("Speech models", { exact: true }).click();
      await expect(page.getByText(/^Installed:/)).toContainText(selected);
      await page.getByText("Speech models", { exact: true }).click();
      expect(posts).toHaveLength(0);
    }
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
    const expected = new RegExp(TEST_SPEECH_EXPECT, "iu");
    await expect(preview).toContainText(expected);
    const confidence = preview.getByText(/% confidence/).first();
    await expect(confidence).toBeVisible();
    await confidence.click();
    await expect(preview.getByText(/Whisper estimates/).first()).toBeVisible();
    await expect(
      preview.locator("bdi").filter({ hasText: expected }).first(),
    ).toBeVisible();
    await expect(page.getByLabel("Caption text")).toHaveCount(0);
    await expect(
      preview.locator(".speechConfidence time").first(),
    ).toBeVisible();
    await expect(
      page.getByText(
        new RegExp(
          "(?:Detected|Recognition) language · " +
            new Intl.DisplayNames(["en"], { type: "language" }).of(
              TEST_SPEECH_DETECT,
            ),
        ),
      ),
    ).toBeVisible();
    await shot(page, "speech-review");
    await click(page, "Use captions");
    const first = page.getByLabel("Caption text").first();
    await expect(first).toHaveValue(expected);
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

test("Low-confidence cues are marked for correction before captions are applied", async ({
  page,
}) => {
  await page.route("**" + speech, async (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({
        json: {
          available: true,
          language: "auto",

          models: [
            { id: "tiny", language: "auto" },
            { id: "tiny.en", language: "en" },
          ],
        },
      });
    expect(route.request().headers()["x-ownvero-model"]).toBe("tiny");
    return route.fulfill({
      json: {
        captions:
          "1\n00:00:00,000 --> 00:00:00,900\nHallo Welt\n\n2\n00:00:00,900 --> 00:00:01,800\nEin familiärer Editor\n\n3\n00:00:01,800 --> 00:00:09,000\nEnde\n",
        language: "de",
        confidence: [
          {
            score: 0.92,
            words: [
              { word: "Hallo", score: 0.95 },
              { word: "Welt", score: 0.89 },
            ],
          },
          {
            score: 0.31,
            words: [
              { start: 0.9, end: 1.1, word: "Ein", score: 0.6 },
              { start: 1.1, end: 1.5, word: "familiärer", score: 0.05 },
              { start: 1.5, end: 1.8, word: "Editor", score: 0.28 },
            ],
          },
          { score: 0.5, words: [{ word: "Ende", score: 0.5 }] },
        ],
      },
    });
  });
  await open(page, "tests/native-fixture.mp4");
  await click(page, "Captions");
  // English-only weights hide the language menu and always send English.
  await page.getByLabel("Speech model").selectOption("tiny.en");
  await expect(page.getByLabel("Spoken language")).toHaveCount(0);
  await page.getByLabel("Speech model").selectOption("tiny");
  await page.getByLabel("Spoken language").selectOption("auto");
  await click(page, "Generate captions");
  await expect(page.getByText("Detected language · German")).toBeVisible();
  const preview = page.getByLabel("Caption preview");
  await page.getByLabel("Show only captions to check").check();
  await expect(preview.locator("li")).toHaveCount(2);
  await preview.getByText(/Check · 31%/).click();
  await expect(
    preview.locator(".uncertain bdi").filter({ hasText: "familiärer" }),
  ).toBeVisible();
  await expect(preview.getByText("00:01.1–00:01.5")).toBeVisible();
  await shot(page, "speech-confidence");
  await expect(preview.locator("mark")).toHaveText(["familiärer", "Editor"]);
  await preview.locator(".speechCorrection summary").first().click();
  const correction = page.getByLabel("Correct caption at 00:00.9");
  await correction.fill(" ");
  await expect(button(page, "Use captions")).toBeDisabled();
  await correction.fill("Ein neuer Editor");
  await expect(preview.getByText("Edited")).toBeVisible();
  await expect(preview.getByText(/31%/)).toHaveCount(0);
  await click(page, "Use captions");
  const text = page.getByLabel("Caption text");
  await expect(text).toHaveCount(3);
  await expect(text.nth(1)).toHaveValue("Ein neuer Editor");
  await expect(text.nth(2)).toHaveValue("Ende");
});

test("A verified model download is explicit, shows progress and can be cancelled", async ({
  page,
}) => {
  const models = [
    { name: "tiny", bytes: 77691713, multilingual: true, installed: false },
    { name: "tiny.en", bytes: 77704715, multilingual: false, installed: true },
  ];
  let job = null;
  const posted = [];
  let available = false;
  await page.route("**" + speech, (route) =>
    route.fulfill({
      json: available
        ? {
            available: true,
            language: "auto",

            models: [
              { id: "tiny.en", language: "en" },
              { id: "tiny", language: "auto" },
            ],
          }
        : { available: false },
    }),
  );
  let outage = 0;
  await page.route("**" + speech + "/models", async (route) => {
    const method = route.request().method();
    if (method === "GET" && outage > 0) {
      outage--;
      return route.abort("connectionrefused");
    }
    if (method === "POST") {
      posted.push(route.request().postDataJSON());
      job = {
        name: "tiny",
        state: "downloading",
        received: 0,
        total: 77691713,
      };
    } else if (method === "DELETE") {
      job = { ...job, state: "cancelled" };
    } else if (job?.state === "downloading") {
      job = { ...job, received: Math.min(job.total, job.received + 20000000) };
    }
    return route.fulfill({
      status: method === "POST" ? 202 : 200,
      json: { models, job },
    });
  });
  await open(page, "tests/native-fixture.mp4");
  await click(page, "Captions");
  await page.getByText("Set up offline transcription").click();
  await page.getByText("Speech models").click();
  await expect(page.getByText("Installed: tiny.en.")).toBeVisible();
  expect(posted).toHaveLength(0);
  await expect(page.getByLabel("Model to download")).toHaveValue("tiny");
  await click(page, "Download model");
  await expect.poll(() => posted).toEqual([{ name: "tiny" }]);
  const bar = page.getByLabel("Model download");
  await expect(bar).toBeVisible();
  await expect
    .poll(async () => Number(await bar.getAttribute("value")))
    .toBeGreaterThan(0);
  await shot(page, "speech-model-download");
  // Two dropped polls: the panel warns, keeps following and recovers.
  const before = Number(await bar.getAttribute("value"));
  outage = 2;
  await expect(
    page.getByText("Cannot reach the local model service."),
  ).toBeVisible();
  await expect(
    page.getByText("Cannot reach the local model service."),
  ).toHaveCount(0, { timeout: 10000 });
  await expect
    .poll(async () => Number(await bar.getAttribute("value")))
    .toBeGreaterThan(before);
  await click(page, "Cancel download");
  await expect(
    page.getByText("Download cancelled. Nothing was installed."),
  ).toBeVisible();
  // A completed install re-checks availability without another download.
  await click(page, "Download model");
  await expect.poll(() => posted.length).toBe(2);
  job = { ...job, state: "installed", received: job.total };
  models[0].installed = true;
  available = true;
  await expect(button(page, "Generate captions")).toBeVisible();
  await expect(page.getByLabel("Speech model")).toHaveValue("tiny");
  expect(posted).toHaveLength(2);
});
