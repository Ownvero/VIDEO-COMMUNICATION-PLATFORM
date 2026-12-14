#!/usr/bin/env node
// Bootstrap exclusively from Node built-ins until the package has been checked.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createReadStream } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const origin = "http://127.0.0.1:4173/";
const hex = /^[a-f0-9]{64}$/;
const local = "ownvero-local-sqlite-v1";
const usage =
  "node tools/install.mjs [--verify | --install-only | --no-browser]";
const moduleAt = (root, name) => import(pathToFileURL(join(root, name)).href);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

function version(value) {
  const parts =
    typeof value === "string" &&
    /^(\d{1,8})\.(\d{1,8})\.(\d{1,8})(?:-rc\.(\d{1,8}))?$/.exec(value);
  if (!parts || parts.slice(1).some((v) => v && /^0\d/.test(v)))
    throw Error("Invalid Ownvero release version.");
  return parts.slice(1).map((v) => (v === undefined ? Infinity : Number(v)));
}
function older(a, b) {
  const x = version(a),
    y = version(b);
  const i = x.findIndex((n, i) => n !== y[i]);
  return i >= 0 && x[i] < y[i];
}

async function info(path) {
  try {
    return await lstat(path);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
}
async function directory(path, create = false) {
  if (create) await mkdir(path, { recursive: true, mode: 0o700 });
  if (!(await lstat(path)).isDirectory())
    throw Error("Expected a real directory at " + path);
}
async function file(path) {
  const s = await lstat(path);
  if (!s.isFile() || s.nlink !== 1)
    throw Error("Expected an unlinked regular file at " + path);
  return s;
}
async function small(path) {
  if ((await file(path)).size > 1024 * 1024)
    throw Error("Unexpected metadata size.");
  return readFile(path, "utf8");
}
function pathParts(path) {
  const segments = path.split("/");
  if (
    !segments.every(
      (s) =>
        /^[a-zA-Z0-9_-][a-zA-Z0-9_ .-]*$/.test(s) &&
        !/[. ]$/.test(s) &&
        !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(s),
    )
  )
    throw Error("Unsafe package path.");
  return segments;
}

// Check both the extracted source and the staged files. Ignore only OS metadata.
// Reject undeclared files so an extra package.json cannot change module loading.
export async function verifyPackage(root, expected) {
  await directory(root);
  const manifest = await small(join(root, "inventory.json"));
  const hash = digest(manifest);
  if (expected && hash !== expected)
    throw Error("Installed inventory changed.");
  const { version: release, files } = JSON.parse(manifest);
  version(release);
  if (!files || typeof files !== "object" || Array.isArray(files))
    throw Error("Missing package inventory.");
  const entries = Object.keys(files);
  const names = new Set(["inventory.json"]);
  const folders = new Set();
  for (const path of entries) {
    const parts = pathParts(path);
    if (
      names.has(path.toLowerCase()) ||
      typeof files[path] !== "string" ||
      !hex.test(files[path]) ||
      parts[0].toLowerCase() === "data"
    )
      throw Error("Invalid package inventory entry.");
    names.add(path.toLowerCase());
    for (let i = 1; i < parts.length; i++)
      folders.add(parts.slice(0, i).join("/"));
  }
  for (const key of [
    "package.json",
    "dist/index.html",
    "dist/app.js",
    "tools/install.mjs",
    "tools/snapshot.mjs",
    "server/index.mjs",
    "server/auth.mjs",
  ])
    if (!Object.hasOwn(files, key)) throw Error("Missing package file " + key);
  async function visit(base = "") {
    for (const entry of await readdir(join(root, base), {
      withFileTypes: true,
    })) {
      const path = base ? base + "/" + entry.name : entry.name;
      if (entry.isDirectory() && folders.has(path)) await visit(path);
      else if (
        !entry.isFile() ||
        !(
          Object.hasOwn(files, path) ||
          path === "inventory.json" ||
          [".DS_Store", "desktop.ini"].includes(entry.name)
        )
      )
        throw Error(
          "Unexpected package entry " +
            path +
            ". Extract into a new private directory.",
        );
    }
  }
  await visit();
  for (const path of entries) {
    const source = join(root, path);
    await file(source);
    const sum = createHash("sha256");
    for await (const bytes of createReadStream(source)) sum.update(bytes);
    if (sum.digest("hex") !== files[path])
      throw Error("Checksum mismatch for " + path);
  }
  const pkg = JSON.parse(await small(join(root, "package.json")));
  if (pkg.name !== "ownvero" || pkg.version !== release)
    throw Error("Package version mismatch.");
  return { version: release, hash, entries };
}

async function stage(source, releases, build) {
  const destination = join(releases, build.version);
  if (!(await info(destination))) {
    const temp = await mkdtemp(join(releases, ".install-"));
    try {
      for (const name of [...build.entries, "inventory.json"]) {
        const target = join(temp, name);
        await mkdir(dirname(target), { recursive: true, mode: 0o700 });
        await copyFile(join(source, name), target);
      }
      await verifyPackage(temp, build.hash);
      await rename(temp, destination);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  } else await verifyPackage(destination, build.hash);
  return destination;
}

// Use the service's own volume guard for cold backups. SQLite releases both
// this lock and the installer lock even if a process is killed.
async function lock(path) {
  if (await info(path)) await file(path);
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(path);
  try {
    db.exec("BEGIN EXCLUSIVE");
    return db;
  } catch (e) {
    db.close();
    if (e.errcode === 5 || e.errcode === 6)
      throw Error("Stop the running Ownvero service or installer and retry.");
    throw e;
  }
}

// An explicit download places weights beside the catalogue by default.
// Preserve complete files and interrupted transfers. Startup checks the file
// layout only. The speech service still verifies each model before use.
async function inspectModels(release, path) {
  await directory(path);
  const { catalog } = await moduleAt(release, "server/whisperModels.mjs");
  for (const name of await readdir(path)) {
    const entry = join(path, name);
    if (/^\.install-[A-Za-z0-9]{6}$/.test(name)) {
      await directory(entry);
      for (const child of await readdir(entry)) {
        if (child !== "model") throw Error("Unexpected file in model staging.");
        await file(join(entry, child));
      }
      continue;
    }
    const model =
      /^ggml-([a-z.]+)\.bin$/.exec(name) ??
      /^\.ggml-([a-z.]+)\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.part$/.exec(
        name,
      );
    if (!model || !Object.hasOwn(catalog, model[1]))
      throw Error("Unexpected file in the model directory.");
    await file(entry);
  }
}

async function inspectData(release, data, token, upgrading) {
  await directory(data);
  if ((await small(join(data, ".studio-local"))) !== token)
    throw Error("Unrecognised data directory.");
  const catalog = join(data, "catalog.sqlite");
  for (const name of await readdir(data)) {
    if (upgrading && /^catalog\.sqlite-(?:wal|shm|journal)$/.test(name))
      throw Error("Stop the previous release cleanly before upgrading.");
    const path = join(data, name);
    if (name === "models") await inspectModels(release, path);
    else if (name === "media") {
      await directory(path);
      for (const object of await readdir(path)) {
        if (!/^[\w-]{32}\.(?:bin|staging)$/.test(object))
          throw Error(
            "Unexpected media or external storage. Use the operator guide.",
          );
        await file(join(path, object));
      }
    } else if (
      /^(?:\.studio-local|(?:\.writer|catalog)\.sqlite(?:-(?:wal|shm|journal))?)$/.test(
        name,
      )
    )
      await file(path);
    else throw Error("Unexpected data files. Use the operator guide.");
  }
  if (!(await info(catalog))) {
    if (await info(join(data, "media")))
      throw Error("Missing local catalogue. Restore the matching backup.");
    return false;
  }
  await directory(join(data, "media"));
  const { DatabaseSync } = await import("node:sqlite");
  // A read-only SQLite handle leaves its own WAL sidecars behind. Open a
  // normal connection in query-only mode so SQLite cleans up on close.
  const db = new DatabaseSync(catalog);
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON");
    // Older catalogues predate private uploads.
    const hasStaging = db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='staging'",
      )
      .get();
    if (
      (hasStaging &&
        db
          .prepare(
            "SELECT 1 FROM staging WHERE workspace!='local' OR actor!='local' LIMIT 1",
          )
          .get()) ||
      db
        .prepare(
          "SELECT 1 FROM uploads WHERE workspace!='local' OR actor!='local' LIMIT 1",
        )
        .get() ||
      db
        .prepare(
          `SELECT 1 FROM audit WHERE workspace!='local' OR
        (actor!='local' AND NOT (actor='system' AND event IN ('retention.deleted','publication.failed'))) LIMIT 1`,
        )
        .get()
    )
      throw Error("Workspace data detected. Use the operator guide.");
  } finally {
    db.close();
  }
  return true;
}

async function snapshot(root, release, data, prior) {
  const { backup, restore, DirectoryStorage } = await moduleAt(
    release,
    "tools/snapshot.mjs",
  );
  const vault = join(root, "backups");
  const keyFile = join(root, "backup.key");
  if (!(await info(keyFile))) {
    if (await info(vault))
      throw Error("Missing backup.key. Recover it before upgrading.");
    await writeFile(keyFile, randomBytes(32).toString("hex"), {
      mode: 0o600,
      flag: "wx",
      flush: true,
    });
  }
  const key = await small(keyFile);
  await directory(vault, true);
  const store = new DirectoryStorage(vault);
  const { id } = await backup(store, key, data);
  await restore(store, key, id);
  await writeFile(
    join(vault, id + ".json"),
    JSON.stringify({
      id,
      version: prior.version,
      created: new Date().toISOString(),
    }),
    { flag: "wx", mode: 0o600, flush: true },
  );
  console.log("Verified encrypted backup", id, "for", prior.version);
}

function openBrowser() {
  const [command, ...args] =
    process.platform === "win32"
      ? [
          join(
            process.env.SystemRoot || "C:\\Windows",
            "System32",
            "rundll32.exe",
          ),
          "url.dll,FileProtocolHandler",
          origin,
        ]
      : [process.platform === "darwin" ? "/usr/bin/open" : "xdg-open", origin];
  const child = spawn(command, args, {
    stdio: "ignore",
    detached: true,
    windowsHide: true,
  });
  const manual = () => console.warn("Open " + origin + " in your browser.");
  child.on("error", manual);
  child.on("exit", (code) => {
    if (code) manual();
  });
  child.unref();
}

async function launch(release, data, browser) {
  const { config } = await moduleAt(release, "server/auth.mjs");
  const { start } = await moduleAt(release, "server/index.mjs");
  const server = await start(
    config({ HOST: "127.0.0.1", PORT: "4173", DATA_DIR: data }),
  );
  const closed = once(server, "close");
  const stop = () => server.close();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  console.log("Studio is running at " + origin + " Press Ctrl+C to stop.");
  if (browser) openBrowser();
  await closed;
  await server.closedDatabase;
}

async function main() {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 22))
    throw Error("Install Node.js 22.22 or newer.");
  const { values } = parseArgs({
    options: {
      verify: { type: "boolean" },
      "install-only": { type: "boolean" },
      "no-browser": { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  if (values.help) return console.log(usage);
  if (Object.keys(values).length > 1) throw Error(usage);
  const source = resolve(import.meta.dirname, "..");
  const build = await verifyPackage(source);
  if (values.verify)
    return console.log(
      "Verified",
      build.version,
      build.entries.length,
      "files",
    );
  for (const key of [
    "PUBLIC_ORIGIN",
    "WORKSPACES_FILE",
    "PUBLISH_KEY",
    "POSTGRES_URL",
    "POSTGRES_URL_FILE",
    "MEDIA_S3_FILE",
    "DATA_DIR",
  ])
    if (process.env[key])
      throw Error(
        key +
          " is configured. Use the operator guide for managed installations.",
      );
  process.umask(0o077);
  const base = join(homedir(), ".ownvero");
  const root = join(base, "studio");
  const releases = join(root, "releases");
  const data = join(root, "data");
  const active = join(root, "active.json");
  await directory(base, true);
  await directory(root, true);
  const guard = await lock(join(root, ".install.sqlite"));
  try {
    await directory(releases, true);
    const prior = (await info(active))
      ? JSON.parse(await small(active))
      : undefined;
    if (prior !== undefined) {
      if (
        prior?.mode !== local ||
        !hex.test(prior.token) ||
        !hex.test(prior.hash)
      )
        throw Error("Invalid local installation record.");
      if (older(build.version, prior.version))
        throw Error(
          "Older package. Use the current release or restore its matching backup.",
        );
      if (prior.version === build.version && prior.hash !== build.hash)
        throw Error(
          "This version is already installed with a different inventory.",
        );
    } else if (await info(data))
      throw Error(
        "Cannot adopt an existing data directory. Use the operator guide.",
      );
    const release = await stage(source, releases, build);
    const token = prior?.token ?? randomBytes(32).toString("hex");
    if (!prior) {
      await mkdir(data, { mode: 0o700 });
      await writeFile(join(data, ".studio-local"), token, {
        mode: 0o600,
        flag: "wx",
        flush: true,
      });
    }
    await directory(data);
    const writer = await lock(join(data, ".writer.sqlite"));
    try {
      const hasCatalog = await inspectData(
        release,
        data,
        token,
        !!prior && prior.version !== build.version,
      );
      if (prior?.version !== build.version) {
        if (prior && hasCatalog) await snapshot(root, release, data, prior);
        const temp = join(root, ".active-" + randomBytes(12).toString("hex"));
        await writeFile(
          temp,
          JSON.stringify({
            mode: local,
            version: build.version,
            hash: build.hash,
            token,
          }),
          { flag: "wx", mode: 0o600, flush: true },
        );
        await rename(temp, active);
      }
    } finally {
      writer.close();
    }
    console.log("Installed Ownvero", build.version, "in", release);
    if (!values["install-only"])
      await launch(release, data, !values["no-browser"]);
  } finally {
    guard.close();
  }
}
if (import.meta.main) {
  try {
    await main();
  } catch (e) {
    console.error(
      e.code === "EADDRINUSE"
        ? "Port 4173 is in use. Stop the other service and retry."
        : e.message,
    );
    process.exitCode = 1;
  }
}
