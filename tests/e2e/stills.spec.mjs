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
      ...(n === undefined ? [] : ["-vf", `select=eq(n\\,${n})`, "-vsync", "0"]),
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
    if (await button("Precise MP4").isDisabled()) {
      test.info().annotations.push({
        type: "capability",
        description: await page.locator(".precise .plan").innerText(),
      });
      return;
    }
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
  await page.goto("/");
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
  if (await button("Precise MP4").isDisabled()) {
    test.info().annotations.push({
      type: "capability",
      description: await page.locator(".precise .plan").innerText(),
    });
    return;
  }
  const download = page.waitForEvent("download", { timeout: 100000 });
  await button("Precise MP4").click();
  await expect(page.getByLabel("Export progress")).toBeVisible();

  // Another tab of the same origin starts and runs its recovery.
  const other = await context.newPage();
  await other.goto("/");
  await other.waitForTimeout(1500);
  const overlapped = await page.getByLabel("Export progress").isVisible();
  test.info().annotations.push({
    type: "overlap",
    description: overlapped
      ? "The second tab loaded while the export was running."
      : "The export finished before the second tab loaded; the check is weak.",
  });
  expect(overlapped).toBe(true);
  await expect(
    other.getByText("Studio closed during export"),
  ).toHaveCount(0);

  const file = await (await download).path();
  const size = (await readFile(file)).length;
  expect(size).toBeGreaterThan(1000);
  await expect(page.getByRole("group", { name: /^Export / })).toContainText(
    "Verified",
  );
  await other.close();
});
