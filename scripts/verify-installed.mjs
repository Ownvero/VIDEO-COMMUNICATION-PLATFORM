// From a trusted source checkout after npm ci, playwright install chromium
// and npm run package. Linux, unzip, ffprobe, ffmpeg, free port 4173.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { createRequire } from "node:module";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

const require = createRequire(resolve("package.json"));
const { chromium, expect } = require("@playwright/test");
const zip = "Ownvero-self-hosted.zip",
  archive = resolve("artifacts", zip);
const digest = createHash("sha256")
  .update(await readFile(archive))
  .digest("hex");
assert.ok(
  (await readFile("artifacts/SHA256SUMS", "utf8"))
    .split("\n")
    .includes(digest + "  " + zip),
);
console.log(process.version, process.platform, process.arch, zip, digest);
const temp = await mkdtemp(join(tmpdir(), "ownvero-installed-"));
const home = join(temp, "test home"),
  unpacked = join(temp, "test zip");
const env = {
  HOME: home,
  USERPROFILE: home,
  PATH: process.env.PATH,
  LANG: "C.UTF-8",
  TMPDIR: temp,
};
const origin = "http://127.0.0.1:4173";
const launch = (dir, cmd) =>
  execFileSync("sh", ["Install Ownvero.sh", cmd], {
    cwd: dir,
    env,
    encoding: "utf8",
  });
let server, closed, context;
async function start(dir) {
  server = spawn("sh", ["Install Ownvero.sh", "--no-browser"], {
    env,
    cwd: dir,
    stdio: ["ignore", "pipe", "pipe"],
  });
  closed = once(server, "close");
  let output = "";
  server.stdout.on("data", (chunk) => (output += chunk));
  server.stderr.on("data", (chunk) => (output += chunk));
  await expect
    .poll(
      () =>
        server.exitCode !== null ||
        output.includes("Studio is running at " + origin),
      { timeout: 30000 },
    )
    .toBe(true);
  assert.equal(server.exitCode, null, output);
  const status = await fetch(origin + "/healthz");
  assert.deepEqual(await status.json(), { ok: true });
  return output;
}
async function stop() {
  if (!server) return;
  server.kill("SIGTERM");
  const [code] = await closed;
  server = null;
  assert.equal(code, 0);
}
let external = 0;
const errors = [];
async function openProfile() {
  context = await chromium.launchPersistentContext(join(temp, "profile"), {
    executablePath: process.env.OWNVERO_CHROMIUM || chromium.executablePath(),
    headless: true,
    env,
    acceptDownloads: true,
    viewport: { width: 1380, height: 880 },
    args: [
      "--no-proxy-server",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    ],
  });
  context.on("request", (req) => {
    const u = new URL(req.url());
    if (/^(?:https?|wss?):$/.test(u.protocol) && u.origin !== origin)
      external++;
  });
  const page = context.pages()[0];
  page.on("pageerror", (err) => errors.push(err.message));
  page.setDefaultTimeout(30000);
  await page.goto(origin);
  await expect(
    page.getByRole("heading", { name: "Library", exact: true }),
  ).toBeVisible({ timeout: 30000 });
  return page;
}
const button = (p, name) => p.getByRole("button", { name, exact: true });
const check = async (page) => {
  await expect(page.locator(".chapterTrack button")).toHaveCount(4);
  await expect(page.locator(".clips .clip")).toHaveCount(3);
  await expect(page.getByText("Saved locally", { exact: true })).toBeVisible({
    timeout: 10000,
  });
};
try {
  await mkdir(home, { mode: 0o700 });
  execFileSync("unzip", ["-q", archive, "-d", unpacked], { env });
  console.log(launch(unpacked, "--verify").trim());
  const version = JSON.parse(
    await readFile(join(unpacked, "package.json"), "utf8"),
  ).version;
  const installed = join(home, ".ownvero", "studio", "releases", version);
  launch(unpacked, "--install-only");
  launch(unpacked, "--install-only");
  await start(unpacked);
  console.log(
    "Linux shell installer twice, --no-browser and local health passed",
  );
  let page = await openProfile();
  console.log("Chromium", context.browser().version());
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await context.setOffline(true);
  await stop();
  const response = await page.reload();
  assert.equal(response.fromServiceWorker(), true);
  await button(page, "Try Smart edit").click();
  await expect(button(page, "Apply edits")).toBeEnabled({ timeout: 60000 });
  const slider = page.getByLabel("Comparison position");
  const after = Number(await slider.getAttribute("max"));
  await button(page, "Original").click();
  const before = Number(await slider.getAttribute("max"));
  assert.ok(before > after + 1);
  await button(page, "Edited").click();
  await button(page, "Apply edits").click();
  await check(page);
  console.log(
    "Server stopped and browser offline. Cached reload, Smart edit and save passed",
    JSON.stringify({ before, after, clips: 3, chapters: 4 }),
  );
  await button(page, "Export").click();
  const dl = page.waitForEvent("download", { timeout: 120000 });
  await button(page, "Precise MP4").click();
  const movie = join(temp, "render.mp4");
  await (await dl).saveAs(movie);
  await expect(page.getByText("Checks passed")).toBeVisible({ timeout: 10000 });
  const probe = JSON.parse(
    execFileSync(
      "ffprobe",
      [
        "-v",
        "error",
        "-count_frames",
        "-show_entries",
        "stream=codec_type,codec_name,nb_read_frames,width,height,duration:format=duration,size",
        "-of",
        "json",
        movie,
      ],
      { encoding: "utf8", env },
    ),
  );
  const video = probe.streams.find((s) => s.codec_type === "video");
  assert.equal(video.codec_name, "h264");
  assert.ok(Number(video.nb_read_frames) > 100);
  assert.ok(
    probe.streams.some(
      (s) => s.codec_type === "audio" && Number(s.nb_read_frames) > 100,
    ),
  );
  assert.ok(Math.abs(Number(probe.format.duration) - after) < 0.1);
  execFileSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-xerror",
      "-i",
      movie,
      "-map",
      "0:v",
      "-map",
      "0:a",
      "-f",
      "null",
      "-",
    ],
    { env },
  );
  console.log(
    "Offline precise export and complete FFmpeg decode passed",
    JSON.stringify(probe),
  );
  await context.close();
  context = null;
  const recordBefore = await readFile(
    join(home, ".ownvero", "studio", "active.json"),
  );
  await start(installed);
  assert.deepEqual(
    await readFile(join(home, ".ownvero", "studio", "active.json")),
    recordBefore,
  );
  page = await openProfile();
  await page.locator("article .open").click();
  await check(page);
  await button(page, "Undo").click();
  await expect(page.locator(".clips .clip")).toHaveCount(1);
  await button(page, "Redo").click();
  await check(page);
  await context.close();
  context = null;
  await stop();
  console.log(
    "Full browser and service restart from installed copy, reopened cut and undo/redo passed",
  );
  assert.equal(external, 0);
  assert.deepEqual(errors, []);
  console.log(
    "No external HTTP(S) requests observed by Playwright, no page errors.",
  );
} finally {
  await context?.close();
  await stop();
  await rm(temp, { force: true, recursive: true });
}
