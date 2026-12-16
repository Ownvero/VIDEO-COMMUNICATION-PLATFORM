import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFile, readdir, mkdtemp, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";

let tools = true;
try {
  execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
  execFileSync("python3", ["--version"], { stdio: "ignore" });
} catch {
  tools = false;
}
const sha = (b) => createHash("sha256").update(b).digest("hex");

// Python's zipfile checks every CRC and extracts into a fresh folder.
function extract(zip, dir) {
  return JSON.parse(
    execFileSync(
      "python3",
      [
        "-I",
        "-c",
        `import json, sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
bad = z.testzip()
z.extractall(sys.argv[2])
print(json.dumps({"bad": bad, "names": z.namelist()}))`,
        zip,
        dir,
      ],
      { encoding: "utf8" },
    ),
  );
}
// Decoded RGB pixels of one picture: a PNG, or frame `n` of a movie.
function rgb(path, n) {
  return execFileSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-i",
      path,
      ...(n === undefined
        ? []
        : ["-vf", `select=eq(n\\,${n})`, "-fps_mode", "passthrough"]),
      "-frames:v",
      "1",
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgb24",
      "-",
    ],
    { maxBuffer: 64 * 1024 ** 2 },
  );
}
const meanDiff = (a, b) => {
  expect(a.length).toBe(b.length);
  let d = 0;
  for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]);
  return d / a.length;
};

test("still images match the precise movie, and the bundle carries the exact movie and captions", async ({
  page,
}) => {
  test.skip(!tools, "FFmpeg and Python are needed to check the archives");
  test.setTimeout(90000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const dir = await mkdtemp(join(tmpdir(), "ownvero-stills-"));
  try {
    await page.goto("/");
    await page
      .locator("input[type=file]")
      .first()
      .setInputFiles("tests/native-fixture.mp4");
    await expect(button("Play")).toBeEnabled();
    await click("Export");
    await expect(page.locator(".precise .plan")).not.toContainText("Checking");
    test.skip(
      await button("Precise MP4").isDisabled(),
      await page.locator(".precise .plan").innerText(),
    );
    await page.keyboard.press("Escape");
    await click("Add privacy mask");
    await click("Captions");
    const srt = "1\n00:00:00,200 --> 00:00:01,500\nCafé · first line\n";
    await page.locator('input[accept=".srt,.vtt"]').setInputFiles({
      name: "captions.srt",
      mimeType: "text/plain",
      buffer: Buffer.from(srt),
    });
    await expect(page.getByLabel("Search transcript")).toBeVisible();

    // Precise movie (30 fps), then the bundle from its card.
    await click("Export");
    await page.getByLabel("Movie format").selectOption("mp4");
    await page.getByLabel("Frame rate").selectOption("30");
    const movieDownload = page.waitForEvent("download", { timeout: 60000 });
    await click("Precise MP4");
    const moviePath = await (await movieDownload).path();
    const movie = await readFile(moviePath);
    const card = page.getByRole("group", { name: /^Export / });
    await expect(card).toContainText("Verified");
    // Later edits must not leak into sidecars for the finished file.
    await page.getByLabel("Caption text").fill("Different draft");
    const bundleDownload = page.waitForEvent("download");
    await card
      .getByRole("button", { name: "Save with captions (ZIP)" })
      .click();
    const bundle = await bundleDownload;
    expect(bundle.suggestedFilename()).toMatch(/\.zip$/);
    const bundled = extract(await bundle.path(), join(dir, "bundle"));
    expect(bundled.bad).toBeNull();
    const stem = bundle.suggestedFilename().slice(0, -4);
    expect(bundled.names).toEqual([
      stem + ".mp4",
      stem + ".srt",
      stem + ".vtt",
    ]);
    expect(sha(await readFile(join(dir, "bundle", stem + ".mp4")))).toBe(
      sha(movie),
    );
    const vtt = await readFile(join(dir, "bundle", stem + ".vtt"), "utf8");
    expect(vtt).toContain("WEBVTT");
    expect(vtt).toContain("Café · first line");
    expect(vtt).not.toContain("Different draft");
    await page.getByLabel("Caption text").fill("Café · first line");
    expect(
      await readFile(join(dir, "bundle", stem + ".srt"), "utf8"),
    ).toContain("00:00:00,200 --> 00:00:01,500");

    // One PNG per second from the same renderer.
    await click("Export");
    await page.getByLabel("Image interval").selectOption("1");
    await page.getByLabel("Image format").selectOption("png");
    await expect(
      page.getByRole("option", { name: "One per chapter" }),
    ).toBeDisabled();
    const stillsDownload = page.waitForEvent("download", { timeout: 60000 });
    await page.getByRole("button", { name: /images \(ZIP\)/ }).click();
    const stills = await stillsDownload;
    await expect(page.locator(".stills").getByRole("status")).toContainText(
      "First and last images decode",
    );
    const listed = extract(await stills.path(), join(dir, "stills"));
    expect(listed.bad).toBeNull();
    expect(listed.names).toHaveLength(2);
    expect(listed.names[0]).toMatch(/^001 .* 00-00-00\.000\.png$/);
    expect(listed.names[1]).toMatch(/^002 .* 00-00-01\.000\.png$/);
    const files = (await readdir(join(dir, "stills"))).sort();
    const at1 = rgb(join(dir, "stills", files[1]));
    const at0 = rgb(join(dir, "stills", files[0]));
    // Frame 30 of the 30 fps movie is the timeline at 1.0 s.
    const same = meanDiff(at1, rgb(moviePath, 30));
    const other = meanDiff(at0, rgb(moviePath, 30));
    console.log(
      "Still vs movie mean RGB difference",
      JSON.stringify({ same, other }),
    );
    // Only H.264 compression separates the still from the movie frame.
    expect(same).toBeLessThan(4);
    expect(other).toBeGreaterThan(50);
    expect(errors).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a second tab leaves a running export alone and keeps its file", async ({
  page,
  context,
}) => {
  test.setTimeout(120000);
  const button = (name) => page.getByRole("button", { name, exact: true });
  // Hold the actual file lock until the other tab has completed its first
  // recovery. A fast hardware encoder must not end the overlap early.
  await page.addInitScript(() => {
    const locks = navigator.locks;
    if (!locks) return;
    const request = locks.request.bind(locks);
    locks.request = (name, ...args) => {
      if (name.startsWith("ownvero.file.") && !window.resumeWriter) {
        const activate = args.pop();
        args.push(async (lock) => {
          await new Promise((resolve) => (window.resumeWriter = resolve));
          return activate(lock);
        });
      }
      return request(name, ...args);
    };
  });
  await page.goto("/");
  test.skip(
    !(await page.evaluate(
      async () =>
        !!navigator.locks &&
        !!(await navigator.storage?.getDirectory?.().catch(() => undefined)),
    )),
    "Shared file protection needs Web Locks and origin-private storage.",
  );
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles("tests/native-fixture.mp4");
  await expect(button("Play")).toBeEnabled();
  await button("Export").click();
  await page.getByLabel("Movie size").selectOption("1440");
  await page.getByLabel("Frame rate").selectOption("60");
  await page.getByLabel("Quality").selectOption("high");
  await expect(page.locator(".precise .plan")).not.toContainText("Checking");
  test.skip(
    await button("Precise MP4").isDisabled(),
    await page.locator(".precise .plan").innerText(),
  );
  const download = page.waitForEvent("download", { timeout: 100000 });
  await button("Precise MP4").click();
  await expect(page.getByLabel("Export progress")).toBeVisible();
  await page.waitForFunction(() => !!window.resumeWriter);

  // Another tab of the same origin starts and runs its recovery.
  const other = await context.newPage();
  await other.goto("/");
  await expect(other.locator("article .open")).toHaveCount(1);
  const heldNames = () =>
    other.evaluate(async () =>
      (await navigator.locks.query()).held.map((lock) => lock.name),
    );
  const active = await heldNames();
  const job = active.find((name) => name.startsWith("ownvero.job."));
  expect(job).toBeTruthy();
  const fileLock = job.replace("ownvero.job.", "ownvero.file.");
  await expect.poll(heldNames).toContain(fileLock);
  await expect(page.getByLabel("Export progress")).toBeVisible();
  await expect(other.getByText("Studio closed during export")).toHaveCount(0);

  // Delay the next recovery probe between its journal read and its real
  // Web Locks request. The first tab finishes while this tab is suspended.
  await other.addInitScript(() => {
    const locks = navigator.locks;
    const request = locks.request.bind(locks);
    locks.request = async (name, ...args) => {
      if (name.startsWith("ownvero.job.")) {
        await new Promise((resolve) => (window.resumeRecovery = resolve));
      }
      const value = await request(name, ...args);
      if (name.startsWith("ownvero.file.")) window.cleanupRan = true;
      return value;
    };
  });
  await other.reload();
  await other.waitForFunction(() => !!window.resumeRecovery);
  await page.evaluate(() => window.resumeWriter());

  const file = await (await download).path();
  const movie = await readFile(file);
  expect(movie.length).toBeGreaterThan(1000);
  await expect(page.getByRole("group", { name: /^Export / })).toContainText(
    "Verified",
  );
  // A released job lock alone cannot prove an interruption. Its journal row
  // was deleted by the successful export. The file is still downloadable.
  await other.evaluate(() => window.resumeRecovery());
  await other.waitForFunction(() => window.cleanupRan);
  await expect(other.locator("article .open")).toHaveCount(1);
  await expect(other.getByRole("button", { name: "Export again" })).toHaveCount(
    0,
  );
  await expect.poll(heldNames).toContain(fileLock);
  const second = page.waitForEvent("download");
  await button("Save again").click();
  expect(sha(await readFile(await (await second).path()))).toEqual(sha(movie));
  await button("Dismiss").click();
  await expect.poll(heldNames).not.toContain(fileLock);
  await other.close();
});

test("chapter JPEGs skip hidden pictures and bundles omit private guide text", async ({
  page,
}) => {
  test.skip(!tools, "FFmpeg and Python are needed to check the archives");
  test.setTimeout(90000);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const dir = await mkdtemp(join(tmpdir(), "ownvero-chapters-"));
  try {
    await page.goto("/");
    await page
      .locator("input[type=file]")
      .first()
      .setInputFiles("tests/native-fixture.mp4");
    await expect(button("Play")).toBeEnabled();
    await click("Guide");
    await page.getByLabel("Step title").fill("review@example.org");
    await page.getByLabel("Instructions").fill("Private notes for the author");
    await click("Add step");
    await page.getByLabel("Step title").fill("Account / setup");
    await page.getByLabel("Picture position").fill("1.6");
    await click("Export guide");
    await page.getByLabel("Include picture 1").uncheck();
    await expect(page.getByLabel("Include picture 2")).toBeChecked();
    await click("Back to guide");
    await click("Save guide");
    await click("Export");
    await page.getByLabel("Image interval").selectOption("0");
    await page.getByLabel("Image format").selectOption("jpeg");
    const stills = page.waitForEvent("download");
    await click("1 image (ZIP)");
    const archive = extract(await (await stills).path(), dir);
    expect(archive).toEqual({ bad: null, names: ["001 Account - setup.jpg"] });
    const frame = rgb(join(dir, archive.names[0]));
    expect(frame.length).toBe(320 * 180 * 3);
    const centre = (90 * 320 + 160) * 3;
    // The fixture switches from red to blue at 1 second.
    expect(frame[centre + 2]).toBeGreaterThan(frame[centre] + 100);
    await expect(page.locator(".stills [role=status]")).toContainText(
      "All image checksums match",
    );
    await expect(page.locator(".precise .plan")).not.toContainText("Checking");
    if (await button("Precise MP4").isDisabled()) {
      test.info().annotations.push({
        type: "capability",
        description:
          "Only chapter JPEGs ran. " +
          (await page.locator(".precise .plan").innerText()),
      });
      return;
    }
    const movie = page.waitForEvent("download");
    await click("Precise MP4");
    await movie;
    // An email in a chapter title triggers review before the ZIP leaves Studio.
    const warnings = [];
    page.once("dialog", async (dialog) => {
      warnings.push(dialog.message());
      await dialog.dismiss();
    });
    await click("Save with chapters (ZIP)");
    expect(warnings[0]).toContain("private details");
    const bundle = page.waitForEvent("download");
    page.once("dialog", (dialog) => dialog.accept());
    await click("Save with chapters (ZIP)");
    const zip = extract(await (await bundle).path(), dir);
    expect(zip.bad).toBeNull();
    expect(zip.names).toHaveLength(2);
    expect(zip.names[0]).toMatch(/\.mp4$/);
    expect(zip.names[1]).toMatch(/ chapters\.txt$/);
    const text = await readFile(join(dir, zip.names[1]), "utf8");
    expect(text).toBe(
      "00:00:00.000 review@example.org\n00:00:01.000 Account / setup\n",
    );
    expect(text).not.toContain("Private notes");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("cancelling an image sequence discards the staged archive before a retry", async ({
  page,
}) => {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const downloads = [];
  page.on("download", (d) => downloads.push(d));
  await page.goto("/");
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles("tests/native-fixture.mp4");
  await expect(button("Play")).toBeEnabled();
  await button("Export").click();
  await page.getByLabel("Image interval").selectOption("1");
  await page.getByLabel("Image size").selectOption("2160");
  await button("2 images (ZIP)").click();
  await button("Cancel images").click();
  await expect(page.locator(".stills [role=status]")).toContainText(
    "Cancelled. Nothing was saved.",
  );
  const staged = await page.evaluate(async () => {
    // Private WebKit contexts can expose getDirectory while rejecting it.
    // Studio then uses the bounded memory sink and has no OPFS file to check.
    const root = await navigator.storage
      ?.getDirectory?.()
      .catch(() => undefined);
    if (!root) return null;
    const folder = await root.getDirectoryHandle("exports").catch((error) => {
      if (error.name !== "NotFoundError") throw error;
    });
    const names = [];
    if (folder) for await (const name of folder.keys()) names.push(name);
    return names.filter((name) => name.startsWith("stills-"));
  });
  if (staged === null) {
    test
      .info()
      .annotations.push({
        type: "capability",
        description:
          "OPFS unavailable. Checked cancellation and re-download on the memory path only.",
      });
  } else expect(staged).toEqual([]);
  expect(downloads).toHaveLength(0);
  await page.getByLabel("Image size").selectOption("0");
  const download = page.waitForEvent("download");
  await button("2 images (ZIP)").click();
  expect((await download).suggestedFilename()).toMatch(/ images\.zip$/);
  await expect(page.locator(".stills [role=status]")).toContainText(
    "All image checksums match",
  );
  expect(downloads).toHaveLength(1);
});

test("a reduced storage allowance after rendering discards the ZIP and releases its lock", async ({
  page,
  context,
  browserName,
}) => {
  test.skip(
    browserName !== "chromium",
    "Uses Chromium's per-origin test quota",
  );
  await page.goto("/");
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles("tests/native-fixture.mp4");
  await expect(button("Play")).toBeEnabled();
  await button("Export").click();
  await page.getByLabel("Image interval").selectOption("1");
  const downloads = [];
  page.on("download", (d) => downloads.push(d));
  const dev = await context.newCDPSession(page);
  const origin = new URL(page.url()).origin;
  try {
    // Chromium can report a fixed 10 GiB estimate even with a smaller actual
    // quota. Test both a precise estimate and the browser's normal estimate
    // with real quota changes between preflight and the first OPFS write.
    await page.exposeFunction("originUsage", () =>
      dev.send("Storage.getUsageAndQuota", { origin }),
    );
    await page.exposeFunction("reduceQuota", (quotaSize) =>
      dev.send("Storage.overrideQuotaForOrigin", { origin, quotaSize }),
    );
    for (const precise of [true, false]) {
      await dev.send("Storage.overrideQuotaForOrigin", { origin });
      await page.evaluate((precise) => {
        const original = HTMLCanvasElement.prototype.toBlob;
        HTMLCanvasElement.prototype.toBlob = function (fn, ...args) {
          HTMLCanvasElement.prototype.toBlob = original;
          return original.call(
            this,
            async (image) => {
              await window.reduceQuota(precise ? 128 * 1024 ** 2 : 1);
              if (precise) {
                navigator.storage.estimate = async () => {
                  delete navigator.storage.estimate;
                  return window.originUsage();
                };
              }
              fn(image);
            },
            ...args,
          );
        };
      }, precise);
      await button("2 images (ZIP)").click();
      await expect(page.locator(".stills [role=status]")).toContainText(
        precise
          ? "Not enough browser storage"
          : /ran out of space|Not enough browser storage/,
      );
      expect(downloads).toHaveLength(0);
      const state = await page.evaluate(async () => {
        const root = await navigator.storage.getDirectory();
        const folder = await root.getDirectoryHandle("exports");
        const names = [];
        for await (const name of folder.keys()) names.push(name);
        const locks = (await navigator.locks.query()).held.map(
          (lock) => lock.name,
        );
        return [...names, ...locks].filter((name) => name.includes("stills-"));
      });
      expect(state).toEqual([]);
    }
  } finally {
    await dev.send("Storage.overrideQuotaForOrigin", { origin });
    await dev.detach();
  }
});
