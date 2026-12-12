import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
const shot = (page, name) =>
  page.screenshot({
    path: "output/playwright/" + name + ".png",
    fullPage: true,
  });
const button = (page, name) => page.getByRole("button", { name, exact: true });
const click = (page, name) => button(page, name).click();
const open = async (page) => {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Library", exact: true }),
  ).toBeVisible();
};
const imported = async (page) => {
  await open(page);
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles("tests/native-fixture.mp4");
  await expect(button(page, "Play")).toBeEnabled();
};
const save = async (page, format) => {
  await click(page, "Export");
  const file = page.waitForEvent("download", { timeout: 14000 });
  await click(page, format);
  return (await file).path();
};
const errors = new WeakMap();
test.beforeEach(async ({ page }) => {
  const issues = [];
  errors.set(page, issues);
  page.on("pageerror", (e) => {
    issues.push(e.message);
    console.log(e.message);
  });
  page.on("console", (m) => {
    if (m.type() === "error") console.log(m.text());
  });
});
test.afterEach(async ({ page }) => {
  expect(errors.get(page)).toEqual([]);
});
test("Mac MP4 → edit → private archive → rendered WebM → review → revoke", async ({
  page,
  browser,
}) => {
  const start = Date.now();
  await imported(page);
  console.log(
    "Initial load through native MP4 import",
    Date.now() - start,
    "ms",
  );
  await shot(page, "studio");
  await click(page, "Play");
  await expect(button(page, "Pause")).toBeVisible();
  await click(page, "Pause");
  await page.getByLabel("Playhead", { exact: true }).fill("1");
  await click(page, "Split");
  await expect(button(page, "Clip 2")).toBeVisible();
  await click(page, "Delete clip");
  await click(page, "Undo");
  await expect(button(page, "Clip 2")).toBeVisible();
  await click(page, "Redo");
  await expect(button(page, "Clip 2")).toHaveCount(0);
  await click(page, "Add privacy mask");
  await click(page, "Go to start");
  await expect
    .poll(() =>
      page
        .locator("canvas")
        .evaluate((c) => [
          ...c.getContext("2d").getImageData(64, 35, 1, 1).data,
        ]),
    )
    .toEqual([0, 0, 0, 255]);
  await click(page, "Captions");
  await page.locator('input[accept=".srt,.vtt"]').setInputFiles({
    name: "review.vtt",
    mimeType: "text/vtt",
    buffer: Buffer.from(
      "WEBVTT\n\n00:00:00.000 --> 00:00:00.800\nOne red frame",
    ),
  });
  await expect(page.getByLabel("Caption text")).toHaveValue("One red frame");
  await click(page, "Notes");
  await click(page, "Append draft");
  await expect(page.getByLabel("Private notes")).toHaveValue(/One red frame/);
  const backup = await save(page, "Editable project");
  await click(page, "Back to library");
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles({
      name: "copy.ownvero",
      mimeType: "application/octet-stream",
      buffer: await readFile(backup),
    });
  await expect(button(page, "Play")).toBeEnabled();
  const t = Date.now();
  const webm = await save(page, "WebM");
  console.log("One second edited WebM rendered in", Date.now() - t, "ms");
  await shot(page, "after");
  const pixels = await page.evaluate(
    async (base64) => {
      const v = document.createElement("video");
      const ready = new Promise((res, rej) => {
        v.onloadeddata = res;
        v.onerror = () => rej(Error("Cannot decode rendered media"));
      });
      v.src = URL.createObjectURL(
        new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], {
          type: "video/webm",
        }),
      );
      await ready;
      const c = document.createElement("canvas");
      c.width = v.videoWidth;
      c.height = v.videoHeight;
      const ctx = c.getContext("2d", { willReadFrequently: true }),
        samples = [];
      const sample = () => {
        ctx.drawImage(v, 0, 0);
        samples.push([
          [...ctx.getImageData(64, 35, 1, 1).data],
          [...ctx.getImageData(200, 120, 1, 1).data],
        ]);
        if (!v.ended) v.requestVideoFrameCallback(sample);
      };
      v.requestVideoFrameCallback(sample);
      v.muted = true;
      const done = new Promise((res) => {
        v.onended = res;
      });
      await v.play();
      await done;
      return samples;
    },
    (await readFile(webm)).toString("base64"),
  );
  expect(pixels.length).toBeGreaterThan(5);
  for (const [masked, visible] of pixels) {
    expect(Math.max(...masked.slice(0, 3))).toBeLessThan(15);
    expect(masked[3]).toBe(255);
    expect(visible[0]).toBeGreaterThan(150);
  }
  await click(page, "Share");
  await page.getByLabel("Password (optional)").fill("test-only-123");
  await page.getByLabel("Include searchable transcript").check();
  await shot(page, "publish");
  await click(page, "Publish link");
  const link = await page.getByLabel("Share URL").inputValue({ timeout: 8000 });
  const viewer = await browser.newPage();
  await viewer.goto(link);
  await viewer.getByLabel("Password").fill("test-only-123");
  await click(viewer, "Unlock video");
  await expect(viewer.locator("video")).toBeVisible();
  await viewer.locator("video").evaluate((v) => v.play());
  await viewer.getByLabel("Display name").fill("Guest reviewer");
  await viewer
    .getByLabel("Comment", { exact: true })
    .fill("Please check this cut.");
  await click(viewer, "Comment");
  await expect(
    viewer.locator(".comment").getByText("Please check this cut."),
  ).toBeVisible();
  await shot(viewer, "viewer");
  await viewer.setViewportSize({ width: 390, height: 844 });
  await click(viewer, "Transcript");
  await expect(viewer.getByText(/One red frame/)).toBeVisible();
  await shot(viewer, "viewer-mobile");
  await viewer.close();
  await click(page, "Close");
  await click(page, "Back to library");
  await shot(page, "library");
  await click(page, "Shared links");
  page.once("dialog", (d) => d.accept());
  await click(page, "Revoke link");
  await expect(button(page, "Revoke link")).toHaveCount(0);
  expect(
    (
      await page.request.get(link.replace("/s/", "/api/shares/") + "/media")
    ).status(),
  ).toBe(404);
});
test("visible synthetic camera and microphone, pause, resume, local save and re-open", async ({
  page,
}) => {
  await open(page);
  await page.getByLabel("Recording mode").selectOption("Camera");
  await click(page, "Microphone");
  const start = Date.now();
  await click(page, "Start recording");
  await expect(
    page.getByRole("heading", { name: "Recording", exact: true }),
  ).toBeVisible();
  console.log("Synthetic camera start", Date.now() - start, "ms");
  await page.waitForTimeout(1250);
  await shot(page, "recording");
  await page.getByRole("button", { name: /Pause/ }).click();
  await expect(page.getByRole("heading", { name: "Paused" })).toBeVisible();
  await page.getByRole("button", { name: /Resume/ }).click();
  await page.waitForTimeout(1100);
  await page.getByRole("button", { name: /Stop/ }).click();
  await expect(button(page, "Play")).toBeEnabled({ timeout: 16000 });
  await click(page, "Play");
  await expect(button(page, "Pause")).toBeVisible();
  await click(page, "Pause");
  const wav = await save(page, "WAV");
  expect((await readFile(wav)).toString("ascii", 0, 4)).toBe("RIFF");
  await page.reload();
  await expect(page.locator("article")).toHaveCount(1);
  await click(page, "Star");
  await click(page, "Starred");
  await expect(page.locator("article")).toHaveCount(1);
  await click(page, "Move to bin");
  await click(page, "Bin");
  await click(page, "Restore");
  await expect(page.locator("article")).toHaveCount(0);
});
test("keyboard, permission refusal, mobile layout and offline shell", async ({
  page,
  context,
}) => {
  await open(page);
  await shot(page, "library-empty");
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await click(page, "Dark theme");
  await click(page, "Recording settings");
  await shot(page, "settings");
  await click(page, "Done");
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, "library-mobile");
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await page.evaluate(() => {
    navigator.mediaDevices.getDisplayMedia = async () => {
      throw new DOMException("Denied", "NotAllowedError");
    };
  });
  await click(page, "Start recording");
  await expect(page.getByRole("alert")).toContainText(
    "Permission was declined",
  );
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await context.setOffline(true);
  await page.reload();
  await expect(button(page, "Start recording")).toBeVisible();
});
test("reopen persisted fragments after tab loss", async ({ page, context }) => {
  await open(page);
  await page.getByLabel("Recording mode").selectOption("Camera");
  await click(page, "Start recording");
  await expect(page.locator(".activeCapture")).toBeVisible();
  await page.waitForTimeout(2600);
  await page.close();
  const fresh = await context.newPage();

  await open(fresh);
  await click(fresh, "Recover");
  await expect(button(fresh, "Play")).toBeEnabled({ timeout: 16000 });
  await click(fresh, "Play");
  await expect(button(fresh, "Pause")).toBeVisible();
});
test("separate screen, webcam, speech and shared audio survive round trip and mixdown", async ({
  page,
}) => {
  await open(page);
  // Exercise actual encoders without presenting a picker for personal content.
  await page.evaluate(() => {
    navigator.mediaDevices.getDisplayMedia = async () => {
      const c = document.createElement("canvas");
      c.width = 640;
      c.height = 360;
      const g = c.getContext("2d");
      setInterval(() => {
        g.fillStyle = "blue";
        g.fillRect(0, 0, c.width, c.height);
        g.fillStyle = "white";
        g.fillText(String(performance.now()), 20, 20);
      }, 30);
      const ctx = new AudioContext(),
        osc = ctx.createOscillator(),
        dest = ctx.createMediaStreamDestination();
      osc.connect(dest);
      osc.start();
      const screen = c.captureStream(30);
      screen.addTrack(dest.stream.getAudioTracks()[0]);
      return screen;
    };
  });
  await page.getByLabel("Recording mode").selectOption("Screen + camera");
  await click(page, "Microphone");
  await click(page, "Recording settings");
  await page.getByLabel("Request shared audio").check();
  await page.getByLabel("Record separate tracks").check();
  await click(page, "Done");
  await click(page, "Start recording");
  await expect(page.locator(".activeCapture")).toBeVisible();
  await page.waitForTimeout(2200);
  await page.getByRole("button", { name: /Stop/ }).click();
  await expect(button(page, "Play")).toBeEnabled({ timeout: 16000 });
  await expect(page.locator(".asset")).toHaveCount(4);
  const channel = async (x, y, k) =>
    page
      .locator("canvas")
      .evaluate(
        (c, [x, y, k]) => c.getContext("2d").getImageData(x, y, 1, 1).data[k],
        [x, y, k],
      );
  await expect.poll(() => channel(570, 300, 1)).toBeGreaterThan(60);
  await page.getByRole("slider", { name: /Camera size/ }).fill("0");
  await expect.poll(() => channel(570, 300, 2)).toBeGreaterThan(170);
  await page.getByRole("slider", { name: /Microphone level/ }).fill("0");
  await page.getByRole("slider", { name: /Shared audio level/ }).fill("0");
  const silent = await readFile(await save(page, "WAV"));
  expect(silent.length).toBeGreaterThan(100000);
  expect(silent.subarray(44).some((b) => b !== 0)).toBe(false);
  await page.getByRole("slider", { name: /Shared audio level/ }).fill("55");
  const archive = await readFile(await save(page, "Editable project"));
  await click(page, "Back to library");
  await page.locator("input[type=file]").first().setInputFiles({
    name: "linked.ownvero",
    buffer: archive,
    mimeType: "application/octet-stream",
  });
  await expect(button(page, "Play")).toBeEnabled({ timeout: 15000 });
  await expect(
    page.getByRole("slider", { name: /Shared audio level/ }),
  ).toHaveValue("55");
  await click(page, "Play");
  await expect(button(page, "Pause")).toBeVisible();
  await click(page, "Pause");
  const result = await readFile(await save(page, "WebM"));
  const peak = await page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const a = await new OfflineAudioContext(2, 1, 44100).decodeAudioData(
      bytes.buffer,
    );
    return a
      .getChannelData(0)
      .reduce((best, s) => Math.max(best, Math.abs(s)), 0);
  }, result.toString("base64"));
  expect(peak).toBeGreaterThan(0.1);
  expect(peak).toBeLessThan(0.85);
});
test("GIF and edited MP4 decode independently", async ({ page }) => {
  await imported(page);
  await page.getByLabel("Text overlay").fill("Test title");
  const gif = await readFile(await save(page, "GIF"));
  expect(gif.toString("ascii", 0, 6)).toBe("GIF89a");
  await click(page, "Export");
  const available = await button(page, "MP4").isVisible();
  await click(page, "Close");
  if (!available) {
    test.info().annotations.push({
      type: "capability",
      description: "MP4 encoder unavailable",
    });
    return;
  }
  const mp4 = await readFile(await save(page, "MP4"));
  expect(mp4.toString("ascii", 4, 8)).toBe("ftyp");
  await click(page, "Back to library");
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles({ name: "result.mp4", buffer: mp4, mimeType: "video/mp4" });
  await expect(button(page, "Play")).toBeEnabled();
});
test("zoom and masks follow source pixels and inspector controls have names", async ({
  page,
}) => {
  await imported(page);
  await page.getByText("Zoom keyframes").click();
  await page.getByRole("slider", { name: "Magnification" }).fill("2");
  await page.getByRole("slider", { name: "Focus across" }).fill("0");
  await page.getByRole("slider", { name: "Focus down" }).fill("0");
  await click(page, "Add privacy mask");
  await expect
    .poll(() =>
      page
        .locator("canvas")
        .evaluate((c) => [
          ...c.getContext("2d").getImageData(150, 75, 1, 1).data,
        ]),
    )
    .toEqual([0, 0, 0, 255]);
  await expect
    .poll(() =>
      page
        .locator("canvas")
        .evaluate(
          (c) => c.getContext("2d").getImageData(280, 130, 1, 1).data[0],
        ),
    )
    .toBeGreaterThan(150);
  for (const role of [
    "slider",
    "button",
    "textbox",
    "combobox",
    "spinbutton",
  ]) {
    for (const field of await page.getByRole(role).all())
      await expect(field).toHaveAccessibleName(/.+/);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, "studio-mobile");
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
});
test("low storage refuses capture and releases every opened synthetic track", async ({
  page,
}) => {
  await open(page);
  await page.evaluate(() => {
    navigator.storage.estimate = async () => ({ usage: 10, quota: 100 });
    const actual = navigator.mediaDevices.getUserMedia.bind(
      navigator.mediaDevices,
    );
    navigator.mediaDevices.getUserMedia = async (options) => {
      const stream = await actual(options);
      window.tracks = stream.getTracks();
      return stream;
    };
  });
  await page.getByLabel("Recording mode").selectOption("Camera");
  await click(page, "Start recording");
  await expect(page.getByRole("alert")).toContainText("16 MB");
  expect(
    await page.evaluate(() =>
      window.tracks.every((t) => t.readyState === "ended"),
    ),
  ).toBe(true);
});
