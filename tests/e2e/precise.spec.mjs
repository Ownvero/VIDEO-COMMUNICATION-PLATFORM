import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

test("frame-by-frame MP4 keeps trimmed frame order, sound, time and masks after cancellation", async ({
  page,
}) => {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles("tests/native-fixture.mp4");
  await expect(button("Play")).toBeEnabled();
  const supported = await page.evaluate(async () => {
    if (
      !globalThis.AudioEncoder ||
      !globalThis.VideoEncoder ||
      !globalThis.AudioDecoder
    )
      return false;
    const ac = {
      codec: "mp4a.40.2",
      numberOfChannels: 2,
      sampleRate: 44100,
      bitrate: 160000,
    };
    return (
      (await AudioEncoder.isConfigSupported(ac)).supported &&
      (await AudioDecoder.isConfigSupported(ac)).supported &&
      (
        await VideoEncoder.isConfigSupported({
          codec: "avc1.420028",
          width: 320,
          height: 180,
          bitrate: 8000000,
          framerate: 30,
          latencyMode: "realtime",
          avc: { format: "avc" },
        })
      ).supported
    );
  });
  if (!supported) {
    await click("Export");
    await expect(button("Precise MP4")).toHaveCount(0);
    test.info().annotations.push({
      type: "capability",
      description: "WebCodecs AVC or AAC unavailable. Checked fallback.",
    });
    return;
  }
  await page.getByLabel("Trim start", { exact: true }).fill("0.12");
  await page.getByLabel("Playhead", { exact: true }).fill("0.88");
  await click("Split");
  await button("Clip 2").dragTo(button("Clip 1"));
  await click("Add privacy mask");
  await click("Export");
  await click("Precise MP4");
  await click("Cancel export");
  await click("Export");
  const file = page.waitForEvent("download", { timeout: 20000 });
  await click("Precise MP4");
  const result = await Promise.race([
    file,
    page
      .getByRole("alert")
      .first()
      .waitFor({ timeout: 21000 })
      .then(async () => {
        throw Error(await page.getByRole("alert").first().innerText());
      }),
  ]);
  const mp4 = await readFile(await result.path());
  expect(mp4.toString("ascii", 4, 8)).toEqual("ftyp");
  expect(mp4.indexOf(Buffer.from("moov"))).toBeLessThan(
    mp4.indexOf(Buffer.from("mdat")),
  );
  const info = await page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (s) => s.charCodeAt(0));
    const v = document.createElement("video");
    const url = URL.createObjectURL(new Blob([bytes], { type: "video/mp4" }));
    v.src = url;
    await new Promise((ok, no) => {
      v.onloadeddata = ok;
      v.onerror = () => no(Error("Invalid MP4"));
    });
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 180;
    const g = canvas.getContext("2d");
    const frames = [];
    for (const at of [0.2, 0.97, 1.05, 1.72]) {
      await new Promise((ok) => {
        v.onseeked = ok;
        v.currentTime = at;
      });
      g.drawImage(v, 0, 0);
      const pixel = (x, y) => [...g.getImageData(x, y, 1, 1).data].slice(0, 3);
      frames.push([pixel(60, 33), pixel(172, 138)]);
    }
    const audio = await new OfflineAudioContext(2, 1, 44100).decodeAudioData(
      bytes.buffer,
    );
    const pcm = audio.getChannelData(0);
    const freq = (t) => {
      let count = 0;
      for (
        let i = Math.round(t * 44100);
        i < Math.round((t + 0.25) * 44100);
        i++
      )
        if (pcm[i] < 0 && pcm[i + 1] >= 0) count++;
      return 4 * count;
    };
    URL.revokeObjectURL(url);
    return { duration: v.duration, frames, tones: [freq(0.2), freq(1.25)] };
  }, mp4.toString("base64"));
  console.log("Decoded precise MP4", JSON.stringify(info));
  expect(info.duration).toBeCloseTo(1.88, 3);
  for (const [i, [mask, colour]] of info.frames.entries()) {
    expect(Math.max(...mask)).toBeLessThan(20);
    expect(colour[i < 2 ? 2 : 0]).toBeGreaterThan(140);
    expect(colour[i < 2 ? 0 : 2]).toBeLessThan(100);
  }
  expect(Math.abs(info.tones[0] - 440)).toBeLessThan(12);
  expect(Math.abs(info.tones[1] - 220)).toBeLessThan(12);
  expect(errors).toEqual([]);
});

test("silent camera export requires explicit consent before dropping the audio track", async ({
  page,
}) => {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  await page.goto("/");
  if (
    !(await page.evaluate(
      async () =>
        globalThis.AudioEncoder &&
        globalThis.AudioDecoder &&
        globalThis.VideoEncoder &&
        (
          await AudioEncoder.isConfigSupported({
            codec: "mp4a.40.2",
            numberOfChannels: 2,
            sampleRate: 44100,
            bitrate: 160000,
          })
        ).supported &&
        (
          await VideoEncoder.isConfigSupported({
            codec: "avc1.420028",
            width: 1920,
            height: 1080,
            bitrate: 8000000,
            framerate: 30,
            latencyMode: "realtime",
            avc: { format: "avc" },
          })
        ).supported,
    ))
  ) {
    test
      .info()
      .annotations.push({
        type: "capability",
        description: "H.264/AAC unavailable",
      });
    return;
  }
  await page.getByLabel("Recording mode").selectOption("Camera");
  await click("Start recording");
  await expect(button("Mark chapter")).toBeEnabled({ timeout: 15000 });
  await page.waitForTimeout(1200);
  await page.getByRole("button", { name: /^Stop/ }).click();
  await expect(button("Play")).toBeEnabled({ timeout: 15000 });
  await click("Export");
  let message = "";
  page.once("dialog", async (d) => {
    message = d.message();
    await d.accept();
  });
  const pending = page.waitForEvent("download", { timeout: 18000 });
  await click("Precise MP4");
  const movie = await readFile(await (await pending).path());
  expect(message).toContain("without audio");
  expect(movie.includes(Buffer.from("avc1"))).toBe(true);
  expect(movie.includes(Buffer.from("mp4a"))).toBe(false);
});
