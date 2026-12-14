import { test, expect } from "@playwright/test";
const button = (p, name) => p.getByRole("button", { name, exact: true });
async function generated(page, rate = 30) {
  await page.goto("/");
  await page.evaluate((fps) => {
    navigator.mediaDevices.getDisplayMedia = async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 480;
      canvas.height = 270;
      const ctx = canvas.getContext("2d", { alpha: false });
      const stream = canvas.captureStream(0);
      const [track] = stream.getVideoTracks();
      let frame = 0;
      const timer = setInterval(() => {
        if (track.readyState === "ended") return clearInterval(timer);
        ctx.fillStyle = "#302050";
        ctx.fillRect(0, 0, 480, 270);
        ctx.fillStyle = "#fafafa";
        ctx.fillRect((frame++ * 10) % 440, 35, 30, 200);
        track.requestFrame();
      }, 1000 / fps);
      return stream;
    };
  }, rate);
}
async function state(page) {
  return page.evaluate(async () => {
    const get = (r) =>
      new Promise((resolve, reject) => {
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    const db = await get(indexedDB.open("ownvero"));
    try {
      const tx = db.transaction(["projects", "pending"]);
      const [projects, pending] = await Promise.all(
        ["projects", "pending"].map((name) =>
          get(tx.objectStore(name).getAll()),
        ),
      );
      return { projects, pending };
    } finally {
      db.close();
    }
  });
}

test("Automatic falls back to VP8 when the preferred encoder rejects the track before startup", async ({
  page,
}) => {
  await generated(page);
  await page.evaluate(() => {
    // Inject only a capability and constructor failure. The fallback still
    // has to encode, write, reopen and play real MediaRecorder bytes.
    navigator.mediaCapabilities.encodingInfo = async () => {
      throw Error("No hardware hint");
    };
    window.MediaRecorder = class extends MediaRecorder {
      constructor(stream, options) {
        if (options.mimeType.includes("vp9"))
          throw new DOMException("Unavailable", "NotSupportedError");
        super(stream, options);
      }
    };
  });
  await button(page, "Start recording").click();
  await expect(page.getByText(/Using a fallback encoder/)).toBeVisible();
  await expect(page.locator(".captureQuality")).toContainText("VP8");
  await expect
    .poll(async () => (await state(page)).pending[0]?.source.bytes ?? 0)
    .toBeGreaterThan(100);
  await page.keyboard.press("Alt+s");
  await button(page, "Play").click();
  await expect(button(page, "Pause")).toBeVisible();
  const { projects } = await state(page);
  expect(projects[0].sources[0].mime).toMatch(/vp8/);
});

test("An undersupplied 60 fps take reports saved cadence and opens without discarding media", async ({
  page,
}) => {
  await generated(page, 8);
  await button(page, "Recording settings").click();
  await page.getByLabel("Resolution").selectOption("2160");
  await page.getByLabel("Frame rate").selectOption("60");
  await expect(page.getByLabel("Reduce fps under load")).toBeChecked();
  await button(page, "Done").click();
  await button(page, "Start recording").click();
  await expect(page.locator(".captureQuality")).toContainText("fps saved", {
    timeout: 14000,
  });
  await expect(page.getByText(/Fewer frames than requested/)).toBeVisible();
  await expect
    .poll(async () => (await state(page)).pending[0]?.source.duration ?? 0, {
      timeout: 12000,
    })
    .toBeGreaterThan(5);
  await page.keyboard.press("Alt+s");
  const modal = page.getByRole("dialog", { name: "Check recording quality" });
  await expect(modal).toContainText("fps on average");
  const { projects, pending } = await state(page);
  expect(pending).toHaveLength(0);
  expect(projects[0].sources[0]).toMatchObject({ width: 480, height: 270 });
  await button(page, "Open in Studio").click();
  await expect(button(page, "Play")).toBeEnabled();
});

test("An encoder error still journals the final buffers from its linked audio and video", async ({
  page,
}) => {
  await generated(page);
  await page.evaluate(() => {
    window.MediaRecorder = class extends MediaRecorder {
      constructor(stream, options) {
        super(stream, options);
        if (stream.getVideoTracks().length) window.videoEncoder = this;
      }
    };
  });
  await button(page, "Microphone").click();
  await button(page, "Recording settings").click();
  await page.getByLabel("Record separate tracks").check();
  await button(page, "Done").click();
  await button(page, "Start recording").click();
  await expect.poll(async () => (await state(page)).pending.length).toBe(2);
  const before = await state(page);
  await page.waitForTimeout(500);
  await page.evaluate(() =>
    window.videoEncoder.dispatchEvent(new Event("error")),
  );
  await expect(
    page.getByText(/Recording failed. Check the library/),
  ).toBeVisible();
  const { projects, pending } = await state(page);
  expect(projects).toHaveLength(0);
  expect(pending).toHaveLength(2);
  for (const { source } of pending) {
    const earlier = before.pending.find((row) => row.source.id === source.id);
    expect(source.bytes).toBeGreaterThan(earlier.source.bytes);
  }
  await page.reload();
  await button(page, "Recover").click();
  await expect(button(page, "Play")).toBeEnabled();
});
