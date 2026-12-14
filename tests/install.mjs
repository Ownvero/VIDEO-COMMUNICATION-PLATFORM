import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { once } from "node:events";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { build } from "esbuild";
import { verifyPackage } from "../tools/install.mjs";
import { DirectoryStorage, restore } from "../tools/snapshot.mjs";
import { Ownvero } from "../tools/sdk.mjs";

async function inventory(root, version) {
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ name: "ownvero", version, type: "module" }),
  );
  const files = {};
  for (const entry of await readdir(root, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile() || entry.name === "inventory.json") continue;
    const path = join(entry.parentPath, entry.name);
    const relative = path.slice(root.length + 1).replaceAll("\\", "/");
    files[relative] = createHash("sha256")
      .update(await readFile(path))
      .digest("hex");
  }
  await writeFile(
    join(root, "inventory.json"),
    JSON.stringify({ version, files }),
  );
  return files;
}
async function setup(t) {
  const home = await mkdtemp(join(tmpdir(), "ownvero installer "));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, "package");
  for (const path of [
    "server",
    "src/model.ts",
    "tools/install.mjs",
    "tools/snapshot.mjs",
    "tools/s3.mjs",
  ])
    await cp(path, join(root, path), { recursive: true });
  await cp("public/index.html", join(root, "dist/index.html"));
  await cp("scripts/Install Ownvero.sh", join(root, "Install Ownvero.sh"));
  await build({
    entryPoints: ["src/app.tsx"],
    bundle: true,
    define: { __OWNVERO_MAC__: "false" },
    outfile: join(root, "dist/app.js"),
    format: "esm",
    target: "es2022",
    jsx: "automatic",
    external: ["/lens.webp"],
  });
  const version = "0.4.0-rc.1";
  const files = await inventory(root, version);
  const studio = join(home, ".ownvero", "studio");
  const run = async (flag = "--install-only", extra = {}) =>
    (
      await promisify(execFile)(process.execPath, ["tools/install.mjs", flag], {
        cwd: root,
        env: {
          HOME: home,
          USERPROFILE: home,
          SystemRoot: process.env.SystemRoot,
          ...extra,
        },
      })
    ).stdout;
  return { root, studio, run, files, version, data: join(studio, "data") };
}

test("An extracted installer checks byte integrity, traversal, undeclared files and directory links before installation", async (t) => {
  const { root, studio, files, run, version } = await setup(t);
  assert.match(await run("--verify"), /Verified/);
  await assert.rejects(readdir(studio), { code: "ENOENT" });
  const manifest = join(root, "inventory.json");
  const original = await readFile(manifest);
  for (const path of [
    "../other",
    "C:/other",
    "sub\\other",
    "sub/../other",
    "con.txt",
    "/other",
    "docs/file.",
    "PACKAGE.json",
    "data/catalog.sqlite",
  ]) {
    await writeFile(
      manifest,
      JSON.stringify({ version, files: { ...files, [path]: "0".repeat(64) } }),
    );
    await assert.rejects(
      verifyPackage(root),
      /Unsafe package path|Invalid package inventory/,
    );
  }
  await writeFile(manifest, original);
  const extra = join(root, "server", "package.json");
  await writeFile(extra, "{}");
  await assert.rejects(verifyPackage(root), /Unexpected/);
  await rm(extra);
  await writeFile(join(root, "dist", "app.js"), "changed");
  await assert.rejects(run(), /Checksum mismatch/);
  const target = join(root, "dist");
  await symlink(target, join(root, "linked"), "junction");
  await assert.rejects(verifyPackage(root), /Unexpected/);
  await assert.rejects(readdir(studio), { code: "ENOENT" });
});

test("Per-user setup refuses deployment credentials, foreign data and same-version replacements", async (t) => {
  const { root, studio, data, run, version } = await setup(t);
  await assert.rejects(
    run("--install-only", { WORKSPACES_FILE: "private" }),
    /operator guide/,
  );
  await mkdir(data, { recursive: true });
  await assert.rejects(run(), /Cannot adopt/);
  await rm(data, { recursive: true });
  assert.match(await run(), /Installed/);
  assert.match(await run(), /Installed/);
  await writeFile(join(root, "README.txt"), "new content");
  await inventory(root, version);
  await assert.rejects(run(), /different inventory/);
  const active = JSON.parse(await readFile(join(studio, "active.json")));
  assert.equal(active.version, version);
  await writeFile(join(data, ".studio-local"), "unrelated");
  await inventory(root, "0.4.0-rc.2");
  await assert.rejects(run(), /Unrecognised data/);
});

test("Upgrades lock out live writers, snapshot published media, retain the original and refuse downgrade", async (t) => {
  const { root, studio, data, run, version } = await setup(t);
  await run();
  const release = join(studio, "releases", version);
  const { start } = await import(
    pathToFileURL(join(release, "server/index.mjs")).href
  );
  const { config } = await import(
    pathToFileURL(join(release, "server/auth.mjs")).href
  );
  const server = await start(config({ PORT: "0", DATA_DIR: data }));
  const media = await readFile("tests/server-colours.mp4");
  let token;
  try {
    const api = new Ownvero("http://127.0.0.1:" + server.address().port);
    const upload = await api.stage(new Blob([media], { type: "video/mp4" }), {
      title: "Before upgrade",
      duration: 0.3,
      cues: [],
      download: true,
    });
    token = (await api.complete(upload.id)).token;
    await inventory(root, "0.4.0-rc.2");
    await assert.rejects(run(), /Stop the running/);
  } finally {
    const stopped = once(server, "close");
    server.close();
    await stopped;
    await server.closedDatabase;
  }
  const active = async () =>
    JSON.parse(await readFile(join(studio, "active.json")));
  assert.equal((await active()).version, version);
  const { DatabaseSync } = await import("node:sqlite");
  const addAudit = (workspace) => {
    const db = new DatabaseSync(join(data, "catalog.sqlite"));
    try {
      db.prepare(
        "INSERT INTO audit(workspace,actor,event,created) VALUES(?, 'system', 'retention.deleted', ?)",
      ).run(workspace, Date.now());
    } finally {
      db.close();
    }
  };
  addAudit("local");
  const saved = await run();
  const id = saved.match(/Verified encrypted backup ([a-f0-9]{32})/)?.[1];
  assert.ok(id, saved);
  assert.equal((await active()).version, "0.4.0-rc.2");
  assert.equal((await verifyPackage(release)).version, version);
  const key = await readFile(join(studio, "backup.key"), "utf8");
  const recovered = join(studio, "recovered");
  const report = await restore(
    new DirectoryStorage(join(studio, "backups")),
    key,
    id,
    recovered,
  );
  assert.equal(report.verified, true);
  const restored = await start(config({ PORT: "0", DATA_DIR: recovered }));
  try {
    const response = await fetch(
      "http://127.0.0.1:" +
        restored.address().port +
        "/api/shares/" +
        token +
        "/media",
    );
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), media);
  } finally {
    const stopped = once(restored, "close");
    restored.close();
    await stopped;
    await restored.closedDatabase;
  }
  await inventory(root, version);
  await assert.rejects(run(), /Older package/);
  await rm(join(studio, "backup.key"));
  await inventory(root, "0.4.0");
  await assert.rejects(run(), /Missing backup.key/);
  addAudit("another-workspace");
  await assert.rejects(run(), /Workspace data detected/);
  assert.equal((await active()).version, "0.4.0-rc.2");
});

test("An installed private recording survives restart, upgrade and encrypted restore", async (t) => {
  const { root, studio, data, run, version } = await setup(t);
  await run();
  const release = join(studio, "releases", version);
  const { start } = await import(
    pathToFileURL(join(release, "server/index.mjs")).href
  );
  const { config } = await import(
    pathToFileURL(join(release, "server/auth.mjs")).href
  );
  const bytes = await readFile("tests/server-colours.webm");
  async function withServer(directory, action) {
    const server = await start(config({ PORT: "0", DATA_DIR: directory }));
    try {
      return await action(async (tail, method, body, offset) => {
        const response = await fetch(
          "http://127.0.0.1:" + server.address().port + "/api/staging" + tail,
          {
            method,
            headers: {
              "X-Ownvero": "1",
              "Staging-Owner": "local/local",
              "Content-Type": Buffer.isBuffer(body)
                ? "application/octet-stream"
                : "application/json",
              ...(offset === undefined
                ? {}
                : { "Upload-Offset": String(offset) }),
            },
            body,
          },
        );
        const result = await response.json();
        assert.ok(response.ok, JSON.stringify(result));
        return result;
      });
    } finally {
      const stopped = once(server, "close");
      server.close();
      await stopped;
      await server.closedDatabase;
    }
  }
  const stage = await withServer(data, async (call) => {
    const { id } = await call(
      "",
      "POST",
      JSON.stringify({ mime: "video/webm" }),
    );
    const result = await call("/" + id, "PATCH", bytes.subarray(0, 300), 0);
    assert.equal(result.offset, 300);
    return id;
  });
  const journal = join("media", stage + ".staging");
  assert.match(await run(), /Installed/);
  assert.deepEqual(await readFile(join(data, journal)), bytes.subarray(0, 300));
  await inventory(root, "0.4.0-rc.2");
  const saved = await run();
  const id = saved.match(/Verified encrypted backup ([a-f0-9]{32})/)?.[1];
  assert.ok(id, saved);
  const recovered = join(studio, "restored");
  await restore(
    new DirectoryStorage(join(studio, "backups")),
    await readFile(join(studio, "backup.key"), "utf8"),
    id,
    recovered,
  );
  for (const directory of [data, recovered]) {
    await withServer(directory, async (call) => {
      const status = await call("/" + stage, "GET");
      assert.equal(status.offset, 300);
      const updated = await call(
        "/" + stage,
        "PATCH",
        bytes.subarray(300),
        300,
      );
      assert.equal(updated.offset, bytes.length);
    });
    assert.deepEqual(await readFile(join(directory, journal)), bytes);
  }
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(data, "catalog.sqlite"));
  try {
    db.prepare("UPDATE staging SET actor='another' WHERE id=?").run(stage);
  } finally {
    db.close();
  }
  await assert.rejects(run(), /Workspace data detected/);
});

test("Installer preserves the default model directory and interrupted downloads while rejecting unknown files and links", async (t) => {
  const { root, data, run } = await setup(t);
  await run();
  const dir = join(data, "models");
  await mkdir(dir);
  const part = join(
    dir,
    ".ggml-tiny.8419c8bc-35ba-452d-a4c2-ab6139e54642.part",
  );
  await writeFile(part, "partial");
  const staged = await mkdtemp(join(dir, ".install-"));
  await writeFile(join(staged, "model"), "incomplete");
  const { installModel, verifiedModel } =
    await import("../server/whisperModels.mjs");
  const real = process.env.TEST_MODEL?.endsWith("ggml-tiny.en.bin");
  if (real) await installModel(dir, "tiny.en", process.env.TEST_MODEL);
  assert.match(await run(), /Installed/);
  await inventory(root, "0.4.0-rc.2");
  assert.match(await run(), /Installed/);
  if (real)
    assert.equal(
      await verifiedModel(dir, "tiny.en"),
      join(dir, "ggml-tiny.en.bin"),
    );
  assert.equal(await readFile(part, "utf8"), "partial");
  assert.equal(await readFile(join(staged, "model"), "utf8"), "incomplete");
  for (const path of [join(dir, "ggml-other.bin"), join(staged, "extra")]) {
    await writeFile(path, "foreign");
    await assert.rejects(run(), /Unexpected/);
    await rm(path);
  }
  const alias = join(dir, "ggml-base.bin");
  await symlink(staged, alias, "junction");
  await assert.rejects(run(), /unlinked regular file/);
  await rm(alias);
  const media = join(data, "media");
  await mkdir(media);
  await symlink(staged, join(media, "x".repeat(32) + ".staging"), "junction");
  await assert.rejects(run(), /unlinked regular file/);
});
