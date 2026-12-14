import { spawnSync, execFileSync } from "node:child_process";
import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

const button = (page, name) => page.getByRole("button", { name, exact: true });
const click = (page, name) => button(page, name).click();
const upload = (page, file) =>
  page.locator("input[type=file]").first().setInputFiles(file);
const confirm = (page) => page.once("dialog", (d) => d.accept());
const saved = (page) =>
  expect(page.locator("header .saved")).toHaveText("Saved locally");

async function open(page) {
  await page.goto("/");
  await upload(page, "tests/native-fixture.mp4");
  await expect(button(page, "Play")).toBeEnabled();
}

async function download(page, name) {
  await click(page, "Export");
  const file = page.waitForEvent("download");
  await click(page, name);
  return readFile(await (await file).path());
}

test("name, reopen, restore, undo, rename and delete independent Studio versions", async ({
  page,
}) => {
  await open(page);
  const name = page.getByLabel("Version name");
  const overlay = page.getByLabel("Text overlay");
  await click(page, "Edit history");
  await name.fill("  First cut ");
  await click(page, "Save version");
  await name.fill("FIRST CUT");
  await click(page, "Save version");
  await expect(page.getByRole("alert")).toContainText("already exists");
  await click(page, "Close");
  await overlay.fill("Confidential");
  await click(page, "Add privacy mask");
  await click(page, "Duplicate clip");
  await click(page, "Edit history");
  await name.fill("Review");
  await click(page, "Save version");
  await click(page, "Rename Review");
  await name.fill("Client cut");
  await click(page, "Save name");
  await click(page, "Close");
  await saved(page);
  await page.reload();
  await page.locator("article .open").click();
  await click(page, "Edit history");
  await expect(button(page, "Restore Client cut")).toBeVisible();
  confirm(page);
  await click(page, "Restore First cut");
  await expect(overlay).toHaveValue("");
  await expect(button(page, "Clip 2")).toHaveCount(0);
  await expect(button(page, "Remove mask")).toHaveCount(0);
  await click(page, "Undo");
  await expect(overlay).toHaveValue("Confidential");
  await expect(button(page, "Clip 2")).toBeVisible();
  await expect(button(page, "Remove mask")).toBeVisible();
  await click(page, "Redo");
  await expect(overlay).toHaveValue("");
  await click(page, "Edit history");
  confirm(page);
  await click(page, "Delete First cut");
  await expect(button(page, "Restore First cut")).toHaveCount(0);
  await click(page, "Close");
  await saved(page);
  const archive = await download(page, "Editable project");
  await click(page, "Back to library");
  await upload(page, {
    name: "versions.ownvero",
    buffer: archive,
    mimeType: "application/octet-stream",
  });
  await expect(button(page, "Play")).toBeEnabled();
  await click(page, "Edit history");
  await expect(button(page, "Restore First cut")).toHaveCount(0);
  confirm(page);
  await click(page, "Restore Client cut");
  await expect(overlay).toHaveValue("Confidential");
  await expect(button(page, "Clip 2")).toBeVisible();
  await expect(button(page, "Remove mask")).toBeVisible();
  await click(page, "Play");
  await expect(button(page, "Pause")).toBeVisible();
});

test("a malicious clip reference in a saved version fails archive import atomically", async ({
  page,
}) => {
  await open(page);
  await click(page, "Edit history");
  await page.getByLabel("Version name").fill("Draft");
  await click(page, "Save version");
  await click(page, "Close");
  await saved(page);
  const archive = await download(page, "Editable project");
  const n = archive.readUInt32BE(4);
  const body = JSON.parse(archive.subarray(8, 8 + n).toString());
  body.versions[0].edit.clips[0].source = "unrelated";
  const header = Buffer.from(JSON.stringify(body));
  archive.writeUInt32BE(header.length, 4);
  await click(page, "Back to library");
  await upload(page, {
    name: "bad.ownvero",
    buffer: Buffer.concat([
      archive.subarray(0, 8),
      header,
      archive.subarray(8 + n),
    ]),
    mimeType: "application/octet-stream",
  });
  await expect(page.getByRole("alert")).toContainText("Invalid clip");
  await page.reload();
  await expect(page.locator("article")).toHaveCount(1);
  await expect(button(page, "Recover")).toHaveCount(0);
});

function verifyPulses(file, targets) {
  if (
    spawnSync("ffmpeg", ["-version"]).status !== 0 ||
    spawnSync("ffprobe", ["-version"]).status !== 0
  ) {
    test.info().annotations.push({
      type: "capability",
      description: "FFmpeg and FFprobe unavailable for independent pulse check",
    });
    return;
  }
  const codecs = JSON.parse(
    execFileSync("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "stream=codec_name,codec_type",
      "-of",
      "json",
      file,
    ]),
  ).streams;
  expect(codecs.map((s) => s.codec_type).sort()).toEqual(["audio", "video"]);
  const pcm = execFileSync("ffmpeg", [
    "-v",
    "error",
    "-i",
    file,
    "-vn",
    "-ac",
    "1",
    "-ar",
    "48000",
    "-f",
    "f32le",
    "-",
  ]);
  const measured = [];
  for (const target of targets) {
    let peak = 0,
      at = 0;
    const center = Math.round(target * 48000);
    for (let i = center - 4800; i < center + 4800; i++) {
      const v = Math.abs(pcm.readFloatLE(i * 4));
      if (v > peak) {
        peak = v;
        at = i / 48000;
      }
    }
    expect(peak).toBeGreaterThan(0.05);
    expect(Math.abs(at - target)).toBeLessThanOrEqual(0.0025);
    measured.push(at);
  }
  console.log(
    "FFmpeg pulse positions (s)",
    codecs.map((s) => s.codec_name),
    measured,
  );
}

function pulse(at) {
  const rate = 44100;
  const b = Buffer.alloc(44 + rate * 4);
  b.write("RIFF");
  b.writeUInt32LE(b.length - 8, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(b.length - 44, 40);
  b.writeInt16LE(20000, 44 + 2 * Math.round(at * rate));
  return b;
}

async function linkedArchive() {
  const video = await readFile("tests/native-fixture.mp4");
  const mic = pulse(0.25),
    system = pulse(1.5);
  const sources = [video, video, mic, system].map((b, i) => ({
    id: String(i + 1),
    name: ["Screen", "Camera", "Microphone", "Shared"][i],
    mime: i < 2 ? "video/mp4" : "audio/wav",
    bytes: b.length,
  }));
  sources[0].tracks = { camera: "2", mic: "3", system: "4" };
  const body = Buffer.from(
    JSON.stringify({
      version: 1,
      title: "Offset reference",
      tags: [],
      notes: "",
      sources,
      edit: {
        clips: [{ source: "1", start: 0, end: 2 }],
        cues: [],
        layout: {
          padding: 0,
          background: "#21212a",
          radius: 0,
          ratio: 0,
          gain: 1,
          masks: [],
          title: "",
          captions: false,
        },
      },
    }),
  );
  const head = Buffer.alloc(8);
  head.write("OVR1");
  head.writeUInt32BE(body.length, 4);
  return {
    name: "linked.ownvero",
    mimeType: "application/octet-stream",
    buffer: Buffer.concat([head, body, video, video, mic, system]),
  };
}

test("independent microphone, system and camera shifts survive autosave and render on the source clock", async ({
  page,
}) => {
  await page.goto("/");
  await upload(page, await linkedArchive());
  await expect(button(page, "Play")).toBeEnabled();
  await page.getByText("Track timing", { exact: true }).click();
  const offset = (name) => page.getByLabel(name + " offset (ms)");
  for (const [name, ms] of [
    ["Camera", 500],
    ["Microphone", 300],
    ["Shared audio", -250],
  ]) {
    await offset(name).fill(String(ms));
    await offset(name).press("Enter");
  }
  await saved(page);
  await page.reload();
  await page.locator("article .open").click();
  await expect(button(page, "Play")).toBeEnabled();
  await page.getByText("Track timing", { exact: true }).click();
  await expect(offset("Shared audio")).toHaveValue("-250");
  await page.getByLabel("Playhead", { exact: true }).fill("1.2");
  const pixel = (x, y, c) =>
    page
      .getByLabel("Video preview")
      .evaluate(
        (canvas, [x, y, c]) =>
          canvas.getContext("2d").getImageData(x, y, 1, 1).data[c],
        [x, y, c],
      );
  // At 1.2 s the underlying blue screen has changed while the delayed camera is red.
  await expect.poll(() => pixel(150, 75, 2)).toBeGreaterThan(140);
  await expect.poll(() => pixel(286, 153, 0)).toBeGreaterThan(140);
  const wav = await download(page, "WAV");
  const peaks = [];
  for (let i = 44; i < wav.length; i += 4) {
    if (Math.abs(wav.readInt16LE(i)) > 10000) peaks.push((i - 44) / 4);
  }
  expect(peaks).toEqual([Math.round(0.55 * 44100), Math.round(1.25 * 44100)]);
  await click(page, "Export");
  await expect(page.locator(".precise .plan")).not.toContainText("Checking");
  if (await button(page, "Precise MP4").isEnabled()) {
    const file = page.waitForEvent("download");
    await click(page, "Precise MP4");
    const path = await (await file).path();
    verifyPulses(path, [0.55, 1.25]);
    const result = await readFile(path);
    const colours = await page.evaluate(async (data) => {
      const v = document.createElement("video");
      v.src = URL.createObjectURL(
        new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], {
          type: "video/mp4",
        }),
      );
      v.currentTime = 1.2;
      await new Promise((resolve, reject) => {
        v.onseeked = resolve;
        v.onerror = () => reject(Error("Cannot decode exported movie"));
      });
      const canvas = document.createElement("canvas");
      canvas.width = 320;
      canvas.height = 180;
      const g = canvas.getContext("2d");
      g.drawImage(v, 0, 0);
      URL.revokeObjectURL(v.src);
      return [
        g.getImageData(150, 75, 1, 1).data[2],
        g.getImageData(286, 153, 1, 1).data[0],
      ];
    }, result.toString("base64"));
    expect(Math.min(...colours)).toBeGreaterThan(140);
  } else {
    test.info().annotations.push({
      type: "capability",
      description: await page.locator(".precise .plan").innerText(),
    });
  }
});

test("relink checks duration, replaces a linked microphone, and preserves original audio in saved versions", async ({
  page,
}) => {
  await page.goto("/");
  await upload(page, await linkedArchive());
  await expect(button(page, "Play")).toBeEnabled();
  await click(page, "Edit history");
  await page.getByLabel("Version name").fill("Original sound");
  await click(page, "Save version");
  await click(page, "Close");
  await saved(page);
  const assets = page.locator(".asset");
  await click(assets.first(), "Relink source");
  await page
    .getByLabel("Replacement file")
    .setInputFiles("tests/server-colours.mp4");
  await click(page, "Update current cut");
  await expect(page.getByRole("alert")).toContainText("shorter");
  await click(page, "Close");
  await expect(assets).toHaveCount(4);
  await click(assets.nth(2), "Relink source");
  await page.getByLabel("Replacement file").setInputFiles({
    name: "dub.wav",
    mimeType: "audio/wav",
    buffer: pulse(0.75),
  });
  await click(page, "Update current cut");
  await expect(assets).toHaveCount(5);
  await expect(button(page, "Play")).toBeEnabled();
  const checkMix = async (at) => {
    const wav = await download(page, "WAV");
    const peaks = [];
    for (let i = 44; i < wav.length; i += 4)
      if (Math.abs(wav.readInt16LE(i)) > 10000) peaks.push((i - 44) / 4);
    expect(peaks).toEqual([Math.round(44100 * at), 44100 * 1.5]);
  };
  await checkMix(0.75);
  await click(page, "Undo");
  await checkMix(0.25);
  await click(page, "Redo");
  await saved(page);
  const archive = await download(page, "Editable project");
  await click(page, "Back to library");
  await upload(page, {
    name: "relinked.ownvero",
    buffer: archive,
    mimeType: "application/octet-stream",
  });
  await expect(button(page, "Play")).toBeEnabled();
  await checkMix(0.75);
  await click(page, "Edit history");
  confirm(page);
  await click(page, "Restore Original sound");
  await checkMix(0.25);
});

test("reconnecting missing source fragments repairs saved versions and undo history", async ({
  page,
}) => {
  await open(page);
  await click(page, "Edit history");
  await page.getByLabel("Version name").fill("Clean");
  await click(page, "Save version");
  await click(page, "Close");
  await page.getByLabel("Text overlay").fill("Draft");
  await saved(page);
  await click(page, "Back to library");
  // Remove the sole imported fragment in this isolated browser context.
  await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open("ownvero");
        req.onsuccess = () => {
          const tx = req.result.transaction("chunks", "readwrite");
          tx.objectStore("chunks").clear();
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(tx.error);
        };
      }),
  );
  await page.locator("article .open").click();
  await expect(page.getByRole("alert")).toContainText(
    "Missing media fragments",
  );
  await click(page, "Relink source");
  await page
    .getByLabel("Replacement file")
    .setInputFiles("tests/native-fixture.mp4");
  await click(page, "Reconnect all versions");
  await expect(button(page, "Play")).toBeEnabled();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await click(page, "Undo");
  await expect(page.getByLabel("Text overlay")).toHaveValue("");
  await saved(page);
  await page.reload();
  await page.locator("article .open").click();
  await click(page, "Edit history");
  confirm(page);
  await click(page, "Restore Clean");
  await click(page, "Play");
  await expect(button(page, "Pause")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("retrying an older interrupted job exports the relinked microphone without exposing prior speech", async ({
  page,
}) => {
  await page.goto("/");
  await upload(page, await linkedArchive());
  await expect(button(page, "Play")).toBeEnabled();
  await click(page.locator(".asset").nth(2), "Relink source");
  await page.getByLabel("Replacement file").setInputFiles({
    name: "dub.wav",
    mimeType: "audio/wav",
    buffer: pulse(0.75),
  });
  await click(page, "Update current cut");
  await expect(page.locator(".asset")).toHaveCount(5);
  await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open("ownvero");
        request.onsuccess = () => {
          const projects = request.result
            .transaction("projects")
            .objectStore("projects")
            .getAll();
          projects.onsuccess = () => {
            const [p] = projects.result;
            localStorage.setItem(
              "ownvero.exports",
              JSON.stringify([
                {
                  id: "prior",
                  title: p.title,
                  projectId: p.id,
                  started: Date.now(),
                  name: "retry.webm",
                  preset: {
                    container: "webm",
                    height: 0,
                    fps: 30,
                    quality: "balanced",
                  },
                },
              ]),
            );
            resolve();
          };
          projects.onerror = () => reject(projects.error);
        };
      }),
  );
  await page.reload();
  await expect(page.locator(".exportJob")).toContainText(
    "latest saved timeline",
  );
  const file = page.waitForEvent("download", { timeout: 18000 });
  await click(page, "Export again");
  const path = await (await file).path();
  verifyPulses(path, [0.75, 1.5]);
  const result = await readFile(path);
  await expect(page.getByText("Checks passed")).toBeVisible();
  const seen = await page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const audio = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(
      bytes.buffer,
    );
    const pcm = audio.getChannelData(0);
    return [0.25, 0.75, 1.5].map((at) => {
      let peak = 0,
        time = 0;
      const center = at * 48000;
      for (let i = center - 4800; i < center + 4800; i++) {
        const v = Math.abs(pcm[i]);
        if (v > peak) {
          peak = v;
          time = i / 48000;
        }
      }
      return { peak, time };
    });
  }, result.toString("base64"));
  expect(seen[0].peak).toBeLessThan(0.001);
  for (const [row, t] of [
    [seen[1], 0.75],
    [seen[2], 1.5],
  ]) {
    expect(row.peak).toBeGreaterThan(0.05);
    expect(Math.abs(row.time - t)).toBeLessThanOrEqual(0.0025);
  }
});

test("a stale Studio tab cannot overwrite a version saved by another editor", async ({
  page,
  context,
}) => {
  await open(page);
  const stale = await context.newPage();
  await stale.goto("/");
  await stale.locator("article .open").click();
  await expect(button(stale, "Play")).toBeEnabled();
  await click(page, "Edit history");
  await page.getByLabel("Version name").fill("Approved");
  await click(page, "Save version");
  await click(page, "Close");
  await saved(page);
  await stale.getByLabel("Text overlay").fill("Independent draft");
  await expect(stale.getByRole("alert")).toContainText("another tab");
  await expect(stale.locator("header .saved")).toHaveText("Save failed");
  const archive = await download(stale, "Editable project");
  const manifest = JSON.parse(
    archive.subarray(8, 8 + archive.readUInt32BE(4)).toString(),
  );
  expect(manifest.edit.layout.title).toBe("Independent draft");
  await page.reload();
  await page.locator("article .open").click();
  await expect(page.getByLabel("Text overlay")).toHaveValue("");
  await click(page, "Edit history");
  await expect(button(page, "Restore Approved")).toBeVisible();
  await stale.close();
});

test("a stale editor cannot recreate a permanently deleted local project", async ({
  page,
  context,
}) => {
  await open(page);
  const library = await context.newPage();
  await library.goto("/");
  await click(library, "Move to bin");
  await click(library, "Bin");
  confirm(library);
  await click(library, "Delete permanently");
  await expect(library.locator("article")).toHaveCount(0);
  await page.getByLabel("Text overlay").fill("Late change");
  await expect(page.getByRole("alert")).toContainText("another tab");
  await library.reload();
  await expect(button(library, "Start recording")).toBeVisible();
  await expect(library.locator("article")).toHaveCount(0);
  await library.close();
});

test("alternate v1 offsets and same-named versions survive archive remapping, preview, audio and history", async ({
  page,
}) => {
  test.setTimeout(90000);
  const file = await linkedArchive();
  const n = file.buffer.readUInt32BE(4);
  const body = JSON.parse(file.buffer.subarray(8, 8 + n).toString());
  body.edit.offsets = { 2: 0.5, 3: 0.3, 4: -0.25 };
  body.versions = [
    { id: "a", name: "Draft", created: 1, edit: body.edit },
    {
      id: "b",
      name: "Draft",
      created: 2,
      edit: { ...body.edit, offsets: { 3: 10, 4: -10 } },
    },
  ];
  const header = Buffer.from(JSON.stringify(body));
  file.buffer.writeUInt32BE(header.length, 4);
  file.buffer = Buffer.concat([
    file.buffer.subarray(0, 8),
    header,
    file.buffer.subarray(8 + n),
  ]);
  await page.goto("/");
  await upload(page, file);
  await expect(button(page, "Play")).toBeEnabled();
  const timing = () => page.getByText("Track timing", { exact: true }).click();
  const files = () => page.getByText(/Individual files/).click();
  const microphone = page.getByLabel(/Microphone \d+ · Microphone/);
  await timing();
  await files();
  await expect(microphone).toHaveValue("300");
  await page.getByLabel("Playhead", { exact: true }).fill("1.2");
  await expect
    .poll(() =>
      page
        .getByLabel("Video preview")
        .evaluate(
          (canvas) =>
            canvas.getContext("2d").getImageData(286, 153, 1, 1).data[0],
        ),
    )
    .toBeGreaterThan(140);
  const expectPeaks = async (expected) => {
    const wav = await download(page, "WAV");
    const peaks = [];
    for (let i = 44; i < wav.length; i += 4)
      if (Math.abs(wav.readInt16LE(i)) > 10000) peaks.push((i - 44) / 4);
    expect(peaks).toEqual(expected.map((t) => Math.round(t * 44100)));
  };
  await expectPeaks([0.55, 1.25]);
  await click(page, "Export");
  await expect(page.locator(".precise .plan")).not.toContainText("Checking");
  if (await button(page, "Precise MP4").isEnabled()) {
    const file = page.waitForEvent("download");
    await click(page, "Precise MP4");
    verifyPulses(await (await file).path(), [0.55, 1.25]);
    await click(page, "Dismiss");
  } else await click(page, "Close");
  await click(page, "Edit history");
  await expect(button(page, "Restore Draft")).toBeVisible();
  confirm(page);
  await click(page, "Restore Draft (2)");
  await expect(microphone).toHaveValue("10000");
  await expectPeaks([]);
  await click(page, "Undo");
  await expect(microphone).toHaveValue("300");
  await microphone.fill("0");
  await microphone.press("Enter");
  await expectPeaks([0.25, 1.25]);
  await saved(page);
  const archive = await download(page, "Editable project");
  const copy = JSON.parse(
    archive.subarray(8, 8 + archive.readUInt32BE(4)).toString(),
  );
  expect(copy.edit.offsets).toBeUndefined();
  expect(
    copy.versions[1].edit.layout.mix.sourceOffsets[copy.sources[2].id],
  ).toBe(10000);
  await click(page, "Back to library");
  await upload(page, { ...file, buffer: archive });
  await expect(button(page, "Play")).toBeEnabled();
  await expectPeaks([0.25, 1.25]);
});

test("existing alternate v1 library and undo rows upgrade without changing source media or blocking edits", async ({
  page,
}) => {
  await page.goto("/");
  await upload(page, await linkedArchive());
  await expect(button(page, "Play")).toBeEnabled();
  await click(page, "Back to library");
  await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open("ownvero");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction(
            ["projects", "history"],
            "readwrite",
          );
          const projects = tx.objectStore("projects");
          const request = projects.getAll();
          request.onsuccess = () => {
            const [p] = request.result;
            const mic = p.sources[0].tracks.mic;
            const before = { ...p.edit, offsets: { [mic]: -0.1 } };
            p.edit.offsets = { [mic]: 0.5 };
            p.versions = [
              { id: "one", name: "Rough", created: 1, edit: before },
              { id: "two", name: "Rough", created: 2, edit: p.edit },
            ];
            projects.put(p, p.id);
            tx.objectStore("history").put([before], p.id);
          };
          tx.onabort = () => reject(tx.error);
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
        };
      }),
  );
  await page.reload();
  await page.locator("article .open").click();
  await expect(button(page, "Play")).toBeEnabled();
  await page.getByText("Track timing", { exact: true }).click();
  await page.getByText(/Individual files/).click();
  const microphone = page.getByLabel(/Microphone \d+ · Microphone/);
  await expect(microphone).toHaveValue("500");
  await click(page, "Undo");
  await expect(microphone).toHaveValue("-100");
  await microphone.fill("");
  await microphone.press("Enter");
  await page.getByLabel("Microphone offset (ms)").fill("250");
  await page.getByLabel("Microphone offset (ms)").press("Enter");
  await saved(page);
  const wav = await download(page, "WAV");
  expect(wav.readInt16LE(44 + 4 * 22050)).toBeGreaterThan(10000);
  await page.reload();
  await page.locator("article .open").click();
  await click(page, "Edit history");
  await expect(button(page, "Restore Rough (2)")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});
