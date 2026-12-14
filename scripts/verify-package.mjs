// Smoke-test our own build in a fresh directory, outside the source module tree.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, mkdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { once } from "node:events";
import { promisify } from "node:util";

const assets = resolve("artifacts");
const checksums = await readFile(join(assets, "SHA256SUMS"), "utf8");
const expected = [
  "Ownvero-self-hosted.zip",
  "Ownvero-Chromium.zip",
  "Ownvero-runtime.cdx.json",
];
const seen = new Set();
for (const line of checksums.trim().split("\n")) {
  const [digest, file] = line.split("  ");
  assert.match(file, /^[a-zA-Z0-9._-]+$/);
  const actual = createHash("sha256")
    .update(await readFile(join(assets, file)))
    .digest("hex");
  assert.equal(actual, digest, file);
  seen.add(file);
}
for (const file of expected)
  assert.ok(seen.has(file), "Missing checksum for " + file);
const temp = await mkdtemp(join(tmpdir(), "ownvero-release-"));
async function extract(file, name) {
  const root = join(temp, name);
  await mkdir(root);
  const zip = join(assets, file);
  if (process.platform === "win32")
    execFileSync("tar.exe", ["-xf", zip, "-C", root]);
  else execFileSync("unzip", ["-q", zip, "-d", root]);
  return root;
}
try {
  const web = await extract(expected[0], "web");
  const extension = await extract(expected[1], "extension");
  // The package is usable offline. Validate relative documentation links
  // against the files in the zip, without consulting the source checkout.
  const guides = join(web, "docs");
  let checkedLinks = 0;
  for (const name of await readdir(guides)) {
    if (!name.endsWith(".md")) continue;
    const guide = await readFile(join(guides, name), "utf8");
    for (const [, target] of guide.matchAll(/\]\(([^)]+)\)/g)) {
      if (target.includes(":") || target.startsWith("#")) continue;
      const file = resolve(guides, target.split("#")[0]);
      assert.ok(file.startsWith(web + sep), "External file in " + name);
      assert.ok((await stat(file)).isFile(), name + " → " + target);
      checkedLinks++;
    }
  }
  console.log("Verified", checkedLinks, "relative guide links offline.");
  const verify = () =>
    execFileSync(process.execPath, ["tools/install.mjs", "--verify"], {
      cwd: web,
      encoding: "utf8",
    });
  console.log(verify().trim());
  // Check idempotent installation from a real extracted package into an
  // isolated profile, never the operator's home.
  const home = join(temp, "home");
  await mkdir(home);
  for (let i = 0; i < 2; i++)
    execFileSync(process.execPath, ["tools/install.mjs", "--install-only"], {
      cwd: web,
      env: {
        HOME: home,
        USERPROFILE: home,
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
      },
      encoding: "utf8",
    });
  assert.deepEqual(
    await readFile(
      join(
        home,
        ".ownvero",
        "studio",
        "releases",
        JSON.parse(await readFile(join(web, "package.json"), "utf8")).version,
        "dist",
        "app.js",
      ),
    ),
    await readFile(join(web, "dist", "app.js")),
  );
  assert.deepEqual(
    await readFile(join(assets, expected[2])),
    await readFile(join(web, expected[2])),
  );
  assert.equal(
    JSON.parse(await readFile(join(extension, "manifest.json")))
      .manifest_version,
    3,
  );
  assert.ok(!(await readdir(extension)).includes("sw.js"));
  for (const file of [
    "index.html",
    "app.js",
    "audio-worklet.js",
    "app.css",
    "icon.svg",
    "lens.webp",
    "lesson-0.webp",
    "lesson-0.webm",
    "lesson-1.webp",
    "lesson-1.webm",
    "lesson-2.webp",
    "lesson-2.webm",
    "walkthrough.webm",
    "walkthrough.mp4",
    "manifest.webmanifest",
  ]) {
    assert.deepEqual(
      await readFile(join(extension, file)),
      await readFile(join(web, "dist", file)),
    );
  }
  const module = (path) => import(pathToFileURL(join(web, path)).href);
  await module("node_modules/postgres/src/index.js");
  const { start } = await module("server/index.mjs");
  const { config } = await module("server/auth.mjs");
  const server = await start(
    config({
      PORT: "0",
      DATA_DIR: join(temp, "data"),
      OWNVERO_DOWNLOAD_DIR: assets,
    }),
  );
  try {
    const origin = "http://127.0.0.1:" + server.address().port;
    for (const file of ["healthz", ...(await readdir(join(web, "dist")))]) {
      const response = await fetch(origin + "/" + file);
      assert.equal(response.status, 200, file);
      assert.ok((await response.arrayBuffer()).byteLength > 0);
    }
    for (const file of [...seen, "SHA256SUMS"]) {
      const url = origin + "/downloads/" + file;
      const head = await fetch(url, { method: "HEAD" });
      assert.equal(head.status, 200);
      assert.equal(
        head.headers.get("Content-Disposition"),
        'attachment; filename="' + file + '"',
      );
      const response = await fetch(url);
      assert.equal(response.status, 200);
      const data = Buffer.from(await response.arrayBuffer());
      assert.equal(Number(head.headers.get("Content-Length")), data.length);
      assert.deepEqual(data, await readFile(join(assets, file)));
      console.log("Verified HTTP download", file, data.length, "bytes");
    }
    assert.equal(
      (await fetch(origin + "/downloads/extension/app.js")).status,
      404,
    );
    const fixture = resolve("tests/server-colours.mp4");
    const client = async (...args) =>
      (
        await promisify(execFile)(
          process.execPath,
          ["tools/ownvero.mjs", ...args],
          {
            cwd: web,
            env: { OWNVERO_URL: origin },
            timeout: 15000,
          },
        )
      ).stdout;
    const { url } = JSON.parse(
      await client(
        "publish",
        fixture,
        "--duration",
        "0.3",
        "--confirm-publish",
        "--download",
      ),
    );
    const token = url.split("/").at(-1);
    assert.equal((await fetch(url)).status, 200);
    const target = join(temp, "restored.mp4");
    await client("download", token, target);
    assert.deepEqual(await readFile(target), await readFile(fixture));
    await client("revoke", token, "--confirm-revoke");
    assert.equal(
      (await fetch(origin + "/api/shares/" + token + "/media")).status,
      404,
    );
  } finally {
    const closed = once(server, "close");
    server.close();
    await closed;
    await server.closedDatabase;
  }
  console.log(
    "Verified checksums, extension contents, extracted server, app assets, CLI publication, download and revocation.",
  );
} finally {
  await rm(temp, { recursive: true, force: true });
}
