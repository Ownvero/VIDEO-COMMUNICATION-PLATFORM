import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
const button = (page, name) => page.getByRole("button", { name, exact: true });
const click = (page, name) => button(page, name).click();
const shot = (page, name) =>
  page.screenshot({ path: "output/playwright/" + name + ".png" });

async function setup(page) {
  await page.goto("/");
  await page.evaluate(() => {
    // The only display input here is this generated, moving test pattern.
    navigator.mediaDevices.getDisplayMedia = async (options) => {
      const c = document.createElement("canvas");
      c.width = 640;
      c.height = 360;
      const g = c.getContext("2d");
      function paint() {
        g.fillStyle = "#174459";
        g.fillRect(0, 0, 640, 360);
        g.fillStyle = "#73e1c2";
        g.fillRect(84, 70, 470, 220);
        g.fillStyle = "#ed2020";
        g.fillRect(280, 145, 80, 70);
        g.fillStyle = "#fff";
        g.fillRect(120, 100, 90 + ((performance.now() / 40) % 210), 12);
      }
      paint();
      const timer = setInterval(paint, 33);
      const stream = c.captureStream(30);
      if (options.audio) {
        const audio = new AudioContext();
        const osc = audio.createOscillator(),
          dest = audio.createMediaStreamDestination();
        osc.connect(dest);
        osc.start();
        stream.addTrack(dest.stream.getAudioTracks()[0]);
      }
      window.generated = stream;
      stream.getVideoTracks()[0].onended = () => clearInterval(timer);
      return stream;
    };
  });
}
async function drag(page, locator, x, y, right, bottom) {
  const r = await locator.boundingBox();
  await page.mouse.move(r.x + r.width * x, r.y + r.height * y);
  await page.mouse.down();
  await page.mouse.move(r.x + r.width * right, r.y + r.height * bottom, {
    steps: 12,
  });
  await page.mouse.up();
}
const colour = async (page, x, y) =>
  page.locator(".activeCapture video").evaluate(
    (v, [x, y]) => {
      if (v.readyState < 2 || !v.videoWidth) return [128, 128, 128, 0];
      const c = document.createElement("canvas");
      c.width = v.videoWidth;
      c.height = v.videoHeight;
      const g = c.getContext("2d");
      g.drawImage(v, 0, 0);
      return Array.from(
        g.getImageData(Math.floor(x * c.width), Math.floor(y * c.height), 1, 1)
          .data,
      );
    },
    [x, y],
  );

test("Frame, mask and annotate a synthetic screen with independent sound and camera", async ({
  page,
}) => {
  await setup(page);
  await page.getByLabel("Recording mode").selectOption("Screen + camera");
  await click(page, "Microphone");
  await click(page, "Recording settings");
  await page.getByLabel("Frame, mask and draw").check();
  await page.getByLabel("Request shared audio").check();
  await page.getByLabel("Record separate tracks").check();
  await click(page, "Done");
  await click(page, "Start recording");
  const surface = page.getByLabel("Frame selection");
  await expect(surface).toBeVisible();
  await drag(page, surface, 0.1, 0.1, 0.9, 0.9);
  await click(page, "Privacy mask");
  await drag(page, surface, 0.39, 0.35, 0.61, 0.65);
  await expect(page.getByText(/1 mask$/)).toBeVisible();
  await shot(page, "frame-preview");
  await click(page, "Confirm and record");
  const ink = page.getByLabel("Live recording canvas");
  await expect(ink).toBeVisible();
  await expect
    .poll(async () => Math.max(...(await colour(page, 0.5, 0.5)).slice(0, 3)))
    .toBeLessThan(15);
  await click(page, "Mute shared audio");
  expect(
    await page.evaluate(() => window.generated.getAudioTracks()[0].enabled),
  ).toBe(false);
  await click(page, "Unmute shared audio");
  await page.keyboard.press("Alt+m");
  await expect(button(page, "Unmute microphone")).toBeVisible();
  await click(page, "Unmute microphone");
  await click(page, "Move camera");
  await drag(page, ink, 0.9, 0.9, 0.18, 0.15);
  await click(page, "Highlighter");
  await click(page, "Sun");
  await drag(page, ink, 0.25, 0.25, 0.7, 0.25);
  await click(page, "Arrow");
  await click(page, "Coral");
  await drag(page, ink, 0.22, 0.8, 0.4, 0.6);
  await click(page, "Spotlight");
  await drag(page, ink, 0.2, 0.24, 0.5, 0.5);
  await click(page, "Undo drawing");
  await shot(page, "markup-active");
  await click(page, "Clear drawings");
  await expect(button(page, "Undo drawing")).toBeDisabled();
  await click(page, "Pen");
  await page.getByLabel("Width", { exact: true }).fill("14");
  await drag(page, ink, 0.2, 0.75, 0.8, 0.75);
  await expect
    .poll(async () => (await colour(page, 0.5, 0.75))[0])
    .toBeGreaterThan(195);
  await page.waitForTimeout(900);
  await page.getByRole("button", { name: /^Stop/ }).click();
  // A long drawing session can trigger the low-cadence review under load.
  // Retain the measured warning and still check all four tracks and raw
  // mask pixels. Never dismiss the independent early-stop dialog here.
  const review = page.getByRole("dialog", { name: "Check recording quality" });
  await expect(button(page, "Play").or(review)).toBeVisible({ timeout: 16000 });
  if (await review.isVisible()) {
    await expect(review).toContainText("fps on average");
    const description = await review.innerText();
    test.info().annotations.push({ type: "quality", description });
    console.log("Combined annotation take", description);
    await click(page, "Open in Studio");
  }
  await expect(button(page, "Play")).toBeEnabled({ timeout: 16000 });
  await click(page, "Export");
  const download = page.waitForEvent("download");
  await click(page, "Editable project");
  const bytes = await readFile(await (await download).path());
  const start = 8 + bytes.readUInt32BE(4);
  const project = JSON.parse(bytes.subarray(8, start));
  expect(project.sources).toHaveLength(4);
  expect(project.edit.layout.mix.x).toBeLessThan(25);
  const source = project.sources[0];
  expect(source.width).toBeGreaterThan(500);
  expect(source.width).toBeLessThan(524);
  // Inspect the first decoded raw main-track frame, before Studio masks,
  // preview, or export could obscure an accidental recording of raw pixels.
  const frame = await page.evaluate(
    async ({ data, mime }) => {
      const v = document.createElement("video");
      const b = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      v.src = URL.createObjectURL(new Blob([b], { type: mime }));
      await new Promise((done, fail) => {
        v.onloadeddata = done;
        v.onerror = fail;
      });
      const c = document.createElement("canvas");
      c.width = v.videoWidth;
      c.height = v.videoHeight;
      const g = c.getContext("2d");
      // loadeddata can precede availability of the decoded picture for
      // canvas reads. Seek explicitly, including at zero, and check alpha.
      const samples = [];
      for (const time of [0, 0.06, 0.4, 1]) {
        await new Promise((resolve, reject) => {
          v.onseeked = resolve;
          v.onerror = reject;
          v.currentTime = time;
        });
        g.drawImage(v, 0, 0);
        samples.push({
          centre: Array.from(
            g.getImageData(c.width / 2, c.height / 2, 1, 1).data,
          ),
          outside: Array.from(
            g.getImageData(c.width / 4, c.height / 2, 1, 1).data,
          ),
        });
      }
      URL.revokeObjectURL(v.src);
      return samples;
    },
    {
      data: bytes.subarray(start, start + source.bytes).toString("base64"),
      mime: source.mime,
    },
  );
  for (const sample of frame) {
    expect(sample.centre[3]).toBe(255);
    expect(Math.max(...sample.centre.slice(0, 3))).toBeLessThan(18);
    expect(sample.outside[1]).toBeGreaterThan(170);
  }
});
test("Preview cancellation and a late permission grant both release the generated stream", async ({
  page,
}) => {
  await setup(page);
  await click(page, "Recording settings");
  await page.getByLabel("Frame, mask and draw").check();
  await click(page, "Done");
  await click(page, "Start recording");
  await page.getByLabel("Frame selection").focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(button(page, "Full frame")).toBeEnabled();
  await click(page, "Cancel");
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.generated.getTracks().every((t) => t.readyState === "ended"),
      ),
    )
    .toBe(true);
  await page.evaluate(() => {
    const original = navigator.mediaDevices.getDisplayMedia;
    navigator.mediaDevices.getDisplayMedia = (options) =>
      new Promise((resolve) => {
        window.settle = () => resolve(original(options));
      });
  });
  await click(page, "Start recording");
  await click(page, "Cancel recording");
  await page.evaluate(() => window.settle());
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.generated.getTracks().every((t) => t.readyState === "ended"),
      ),
    )
    .toBe(true);
  await expect(page.locator(".activeCapture")).toHaveCount(0);
});
test("Audio-only controls mute, pause and save with scrolling notes", async ({
  page,
}) => {
  await setup(page);
  await page.getByLabel("Recording mode").selectOption("Audio");
  await click(page, "Recording settings");
  await page
    .getByLabel("Speaker notes")
    .fill("An example script for the speaker.\n".repeat(20));
  await click(page, "Done");
  await click(page, "Start recording");
  await click(page, "Scroll script");
  await page.getByLabel("Script speed").selectOption("40");
  await click(page, "Mute microphone");
  await expect
    .poll(() => page.locator(".notes").evaluate((el) => el.scrollTop))
    .toBeGreaterThan(0);
  await click(page, "Unmute microphone");
  await page.keyboard.press("Alt+p");
  await expect(page.getByRole("heading", { name: "Paused" })).toBeVisible();
  await page.keyboard.press("Alt+p");
  await page.waitForTimeout(1500);
  await shot(page, "recording-audio");
  await page.keyboard.press("Alt+s");
  await expect(button(page, "Play")).toBeEnabled({ timeout: 16000 });
});

// Read the durable journal instead of guessing when the recorder has emitted
// a fragment. Checks also cover reopening the project after the recorder tab dies.
async function persisted(page) {
  return page.evaluate(async () => {
    const read = (request) =>
      new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    const db = await read(indexedDB.open("ownvero"));
    try {
      const t = db.transaction(["pending", "projects", "chunks"]);
      const [pending, projects, chunks] = await Promise.all([
        read(t.objectStore("pending").getAll()),
        read(t.objectStore("projects").getAll()),
        read(t.objectStore("chunks").count()),
      ]);
      return { pending, projects, chunks };
    } finally {
      db.close();
    }
  });
}

test("Interrupted screen, camera, mic and shared audio recover together and resist stale discard", async ({
  page,
  context,
}) => {
  await setup(page);
  await page.getByLabel("Recording mode").selectOption("Screen + camera");
  await click(page, "Microphone");
  await click(page, "Recording settings");
  await page.getByLabel("Request shared audio").check();
  await page.getByLabel("Record separate tracks").check();
  await page.getByLabel("Camera position").selectOption("Top left");
  await click(page, "Done");
  await click(page, "Start recording");
  await click(page, "Mark chapter");
  await expect
    .poll(
      async () =>
        (await persisted(page)).pending.filter(
          (row) => row.source.chunks >= 2 && row.take.markers.length === 1,
        ).length,
      { timeout: 16000 },
    )
    .toBe(4);
  await page.keyboard.press("Alt+p");
  await expect(page.getByRole("heading", { name: "Paused" })).toBeVisible();
  const other = await context.newPage();
  await other.goto("/");
  await expect(button(other, "Start recording")).toBeVisible();
  await expect(button(other, "Recover")).toHaveCount(0);
  await page.close();
  await other.reload();
  await expect(other.getByText(/4 of 4 tracks available/)).toBeVisible();
  await expect(button(other, "Recover")).toHaveCount(1);

  const recovery = await context.newPage();
  await recovery.goto("/");
  await expect(
    recovery.getByText(/An interruption can leave gaps/),
  ).toBeVisible();
  const before = await persisted(recovery);
  expect(before.projects).toHaveLength(0);
  await click(recovery, "Recover");
  await expect(button(recovery, "Play")).toBeEnabled({ timeout: 16000 });
  const state = await persisted(recovery);
  expect(state.pending).toHaveLength(0);
  expect(state.projects).toHaveLength(1);
  const [project] = state.projects;
  expect(project.sources).toHaveLength(4);
  expect(project.edit.chapters).toHaveLength(1);
  expect(project.edit.layout.mix).toMatchObject({ x: 5, y: 5 });
  const [main, ...companions] = project.sources;
  expect(main.id).toBe(project.edit.clips[0].source);
  expect(Object.keys(main.tracks).sort()).toEqual(["camera", "mic", "system"]);
  expect(Object.values(main.tracks).sort()).toEqual(
    companions.map((s) => s.id).sort(),
  );

  // A stale library must never be able to remove a recovered project's bytes.
  other.once("dialog", (d) => d.accept());
  await button(other, "Discard fragments").evaluate((button) => button.click());
  await expect(
    other.getByText(/fragments changed in another tab/),
  ).toBeVisible();
  expect((await persisted(recovery)).chunks).toBe(before.chunks);
  await recovery.reload();
  await recovery.locator("article .open").click();
  await click(recovery, "Play");
  await expect
    .poll(async () =>
      Number(
        await recovery
          .getByRole("slider", { name: "Playhead", exact: true })
          .inputValue(),
      ),
    )
    .toBeGreaterThan(0.1);
});

test("Recording settings reflect hot-plug and preserve an unavailable selection until explicitly changed", async ({
  page,
}) => {
  await setup(page);
  await page.evaluate(() => {
    navigator.mediaDevices.enumerateDevices = async () => [
      { deviceId: "test-mic", kind: "audioinput", label: "Test headset" },
    ];
  });
  await page.getByLabel("Recording mode").selectOption("Audio");
  await click(page, "Recording settings");
  const input = page.getByLabel("Microphone device");
  await input.selectOption("test-mic");
  await page.evaluate(() => {
    navigator.mediaDevices.enumerateDevices = async () => [
      { deviceId: "test-dock", kind: "audioinput", label: "Test dock" },
    ];
    navigator.mediaDevices.dispatchEvent(new Event("devicechange"));
  });
  await expect(input.locator("option:checked")).toHaveText(
    "Selected device unavailable",
  );
  await expect(input).toHaveValue("test-mic");
  await input.selectOption("test-dock");
  await expect(input).toHaveValue("test-dock");
  await input.selectOption("");
  await expect(input.locator("option:checked")).toHaveText("System default");
});

test("An independently ended screen stops the linked microphone and explains the saved take", async ({
  page,
}) => {
  await setup(page);
  await click(page, "Microphone");
  await click(page, "Recording settings");
  await page.getByLabel("Record separate tracks").check();
  await click(page, "Done");
  await page.evaluate(() => {
    const media = navigator.mediaDevices;
    const get = media.getUserMedia.bind(media);
    media.getUserMedia = async (options) => {
      window.inputs = await get(options);
      return window.inputs;
    };
  });
  await click(page, "Start recording");
  await expect.poll(async () => (await persisted(page)).pending.length).toBe(2);
  // stop() on this synthetic source fires MediaRecorder.onstop, without
  // dispatching a MediaStreamTrack 'ended' event to the application's listener.
  await page.evaluate(() => window.generated.getVideoTracks()[0].stop());
  await expect(
    page.getByRole("heading", { name: "Recording saved early" }),
  ).toBeVisible({ timeout: 16000 });
  expect(
    await page.evaluate(() => window.inputs.getAudioTracks()[0].readyState),
  ).toBe("ended");
  const saved = await persisted(page);
  expect(saved.pending).toHaveLength(0);
  expect(saved.projects[0].sources).toHaveLength(2);
  await click(page, "Open in Studio");
  await expect(button(page, "Play")).toBeEnabled({ timeout: 16000 });
});

test("Low storage after startup stops safely and leaves a playable local project", async ({
  page,
}) => {
  await setup(page);
  await click(page, "Start recording");
  await expect(
    page.getByRole("heading", { name: "Recording", exact: true }),
  ).toBeVisible();
  await page.evaluate(() => {
    navigator.storage.estimate = async () => ({
      quota: 20000000,
      usage: 19000000,
    });
  });
  await expect(
    page
      .getByRole("dialog", { name: "Recording saved early" })
      .getByText(/Browser storage is almost full/),
  ).toBeVisible({
    timeout: 16000,
  });
  expect((await persisted(page)).pending).toHaveLength(0);
  await click(page, "Open in Studio");
  await expect(button(page, "Play")).toBeEnabled({ timeout: 16000 });
});

test("VP9 is an explicit recording choice and works with separate video and audio", async ({
  page,
}) => {
  await setup(page);
  await click(page, "Microphone");
  await click(page, "Recording settings");
  const supported = await page.evaluate(() =>
    MediaRecorder.isTypeSupported("video/webm;codecs=vp9,opus"),
  );
  const codec = page.getByLabel("Video codec");
  if (!supported) {
    await expect(codec).toHaveCount(0);
    test
      .info()
      .annotations.push({
        type: "capability",
        description: "VP9/Opus recording unavailable",
      });
    return;
  }
  await expect(codec).toHaveValue("auto");
  await codec.selectOption("vp9");
  await page.getByLabel("Record separate tracks").check();
  await click(page, "Done");
  await click(page, "Start recording");
  await expect.poll(async () => (await persisted(page)).pending.length).toBe(2);
  await page.keyboard.press("Alt+s");
  await expect(button(page, "Play")).toBeEnabled({ timeout: 16000 });
  const { projects } = await persisted(page);
  expect(projects).toHaveLength(1);
  const [video, mic] = projects[0].sources;
  expect(video.mime).toMatch(/^video\/webm;codecs=vp9/);
  expect(mic.mime).toMatch(/^audio\//);
  expect(video.tracks.mic).toBe(mic.id);
  await click(page, "Play");
  await expect
    .poll(async () =>
      Number(
        await page
          .getByRole("slider", { name: "Playhead", exact: true })
          .inputValue(),
      ),
    )
    .toBeGreaterThan(0.1);
});
