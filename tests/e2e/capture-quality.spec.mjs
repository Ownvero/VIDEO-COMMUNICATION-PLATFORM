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
      const stream = canvas.captureStream(
        typeof CanvasCaptureMediaStreamTrack === "undefined" ? fps : 0,
      );
      const [track] = stream.getVideoTracks();
      let frame = 0;
      const timer = setInterval(() => {
        if (track.readyState === "ended") return clearInterval(timer);
        ctx.fillStyle = "#302050";
        ctx.fillRect(0, 0, 480, 270);
        ctx.fillStyle = "#fafafa";
        ctx.fillRect((frame++ * 10) % 440, 35, 30, 200);
        track.requestFrame?.();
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
  expect(projects[0].sources[0].mime).toBe("video/webm;codecs=vp8");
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

test("Quality test encodes real canvas frames without permissions or library writes and applies a lighter profile only on request", async ({
  page,
}) => {
  await page.goto("/");
  await page.evaluate(() => {
    window.grants = 0;
    navigator.mediaDevices.getUserMedia =
      navigator.mediaDevices.getDisplayMedia = async () => {
        window.grants++;
        throw Error("No device access permitted");
      };
    const capture = HTMLCanvasElement.prototype.captureStream;
    HTMLCanvasElement.prototype.captureStream = function (...args) {
      // Firefox exposes only browser-paced capture. Request a slow
      // source there instead of calling a missing requestFrame method.
      if (args[0] > 0) args[0] = 12;
      const stream = capture.apply(this, args);
      const [track] = stream.getVideoTracks();
      window.probeTrack = track;
      // Deliberately undersupply this test source. MediaRecorder, the
      // generated picture, parser, measurements and recommendations are real.
      if (!track.requestFrame) return stream;
      let n = 0;
      const request = track.requestFrame.bind(track);
      track.requestFrame = () => {
        if (n++ % 3 === 0) request();
      };
      return stream;
    };
  });
  await button(page, "Recording settings").click();
  await page.getByLabel("Resolution").selectOption("720");
  await page.getByLabel("Frame rate").selectOption("60");
  await button(page, "Test recording quality").click();
  await expect(page.locator(".profileCheck canvas")).toHaveAttribute(
    "width",
    "1280",
  );
  await expect(page.locator(".profileCheck [role=status]")).toContainText(
    "fps encoded",
    { timeout: 16000 },
  );
  await expect(page.getByLabel("Frame rate")).toHaveValue("60");
  await expect(button(page, "Use 720p at 24 fps")).toBeVisible();
  expect(
    await page.evaluate(() => [window.grants, window.probeTrack.readyState]),
  ).toEqual([0, "ended"]);
  expect(await state(page)).toEqual({ projects: [], pending: [] });
  await page.screenshot({ path: "output/playwright/quality-check.png" });
  await button(page, "Use 720p at 24 fps").click();
  await expect(page.getByLabel("Frame rate")).toHaveValue("24");
  await expect(page.getByText(/fps encoded/)).toHaveCount(0);
  await button(page, "Done").click();
  await expect(page.getByText("720p · 24 fps")).toBeVisible();
});

test("Cancelling, changing profile and closing settings release calibration tracks", async ({
  page,
}) => {
  await page.goto("/");
  await page.evaluate(() => {
    window.probes = [];
    const capture = HTMLCanvasElement.prototype.captureStream;
    HTMLCanvasElement.prototype.captureStream = function (...args) {
      const stream = capture.apply(this, args);
      window.probes.push(stream.getVideoTracks()[0]);
      return stream;
    };
  });
  await button(page, "Recording settings").click();
  await button(page, "Test recording quality").click();
  await button(page, "Cancel quality test").click();
  await button(page, "Test recording quality").click();
  await page.getByLabel("Resolution").selectOption("720");
  await button(page, "Test recording quality").click();
  await button(page, "Done").click();
  await expect
    .poll(() => page.evaluate(() => window.probes.map((t) => t.readyState)))
    .toEqual(["ended", "ended", "ended"]);
  expect(await state(page)).toEqual({ projects: [], pending: [] });
});

test("A same-size damaged fragment blocks finalisation and retains the complete journal", async ({
  page,
}) => {
  await generated(page);
  await button(page, "Start recording").click();
  await expect
    .poll(async () => (await state(page)).pending[0]?.source.chunks ?? 0)
    .toBeGreaterThan(1);
  const id = (await state(page)).pending[0].source.id;
  await page.evaluate(async (source) => {
    const db = await new Promise((resolve) => {
      const r = indexedDB.open("ownvero");
      r.onsuccess = () => resolve(r.result);
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction("chunks", "readwrite");
      const store = tx.objectStore("chunks"),
        key = [source, 1],
        r = store.get(key);
      r.onsuccess = () =>
        store.put(new Blob([new Uint8Array(r.result.size)]), key);
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    db.close();
  }, id);
  await page.keyboard.press("Alt+s");
  await expect(
    page.getByText(/Fragment 2 is missing or damaged/).first(),
  ).toBeVisible();
  const rows = await state(page);
  expect(rows.projects).toHaveLength(0);
  expect(rows.pending[0].source.chunks).toBeGreaterThanOrEqual(2);
  expect(rows.pending[0].integrity).toEqual("sha256");
});

test("A missing stop event releases the device and leaves the take recoverable", async ({
  page,
}) => {
  await generated(page);
  await page.evaluate(() => {
    window.MediaRecorder = class extends MediaRecorder {
      stop() {
        this.onstop = null;
        window.stalled = this;
        super.stop();
      }
    };
  });
  await button(page, "Start recording").click();
  await expect.poll(async () => (await state(page)).pending.length).toBe(1);
  await page.keyboard.press("Alt+s");
  await expect(page.getByText(/encoder did not finish/)).toBeVisible({
    timeout: 23000,
  });
  expect(
    await page.evaluate(() =>
      window.stalled.stream.getTracks().every((t) => t.readyState === "ended"),
    ),
  ).toBe(true);
  const rows = await state(page);
  expect(rows.projects).toHaveLength(0);
  expect(rows.pending).toHaveLength(1);
});

test("Normal stop with a partial final WebM packet keeps raw data available and recovers a playable prefix", async ({
  page,
}) => {
  await generated(page);
  await page.evaluate(() => {
    window.MediaRecorder = class extends MediaRecorder {
      constructor(...args) {
        super(...args);
        this.addEventListener("dataavailable", (e) => {
          if (this.state !== "inactive") return;
          const bytes = new Blob([e.data, Uint8Array.of(0xa3, 0x89, 0x81, 0)], {
            type: e.data.type,
          });
          Object.defineProperty(e, "data", { value: bytes });
        });
      }
    };
  });
  await button(page, "Start recording").click();
  await expect
    .poll(async () => (await state(page)).pending[0]?.source.chunks ?? 0)
    .toBeGreaterThan(1);
  await page.keyboard.press("Alt+s");
  await expect(page.getByText(/ended mid-packet/)).toBeVisible();
  const before = await state(page);
  expect(before.projects).toHaveLength(0);
  await button(page, "Recover").click();
  await button(page, "Play").click();
  await expect(button(page, "Pause")).toBeVisible();
  const { projects, pending } = await state(page);
  expect(pending).toHaveLength(0);
  const source = projects[0].sources[0];
  expect(source.storedBytes).toBe(before.pending[0].source.bytes);
  expect(source.bytes).toBe(source.storedBytes - 4);
});
