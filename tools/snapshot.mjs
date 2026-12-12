#!/usr/bin/env node
// Encrypted, offline backup of a stopped Ownvero publishing service.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { openAsBlob } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  link,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { S3Storage, objectKey } from "./s3.mjs";

const block = 16 * 1024 * 1024;
const mediaName = /^[A-Za-z0-9_-]{32}\.bin$/;
const snapshotName = /^[a-f0-9]{32}$/;

export class DirectoryStorage {
  constructor(path) {
    this.path = path;
  }
  file(key) {
    return join(this.path, encodeURIComponent(objectKey(key)));
  }
  async put(key, data) {
    await mkdir(this.path, { recursive: true, mode: 0o700 });
    await writeFile(this.file(key), data, { flag: "wx", mode: 0o600 });
  }
  async get(key) {
    const path = this.file(key);
    const s = await lstat(path);
    if (!s.isFile() || s.size > block + 28)
      throw Error("Invalid local snapshot object.");
    return readFile(path);
  }
}

function encrypted(storage, master, id) {
  if (typeof id !== "string" || !snapshotName.test(id))
    throw Error("Invalid snapshot ID.");
  if (typeof master !== "string" || !/^[\da-f]{64}$/i.test(master))
    throw Error(
      "OWNVERO_BACKUP_KEY must contain a randomly generated 32-byte key as hexadecimal.",
    );
  // Separate the object-encryption key of every snapshot.
  const key = hkdfSync(
    "sha256",
    Buffer.from(master, "hex"),
    Buffer.from(id, "hex"),
    "ownvero/v1",
    32,
  );
  const base = "ownvero/v1/" + id + "/";
  return {
    async put(name, data) {
      const path = base + name;
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(Buffer.from(path));
      const bytes = Buffer.concat([
        iv,
        cipher.update(data),
        cipher.final(),
        cipher.getAuthTag(),
      ]);
      await storage.put(path, bytes);
    },
    async get(name) {
      const path = base + name;
      const data = await storage.get(path);
      if (data.length < 28 || data.length > block + 28)
        throw Error("Invalid encrypted object size.");
      const decipher = createDecipheriv(
        "aes-256-gcm",
        key,
        data.subarray(0, 12),
      );
      decipher.setAuthTag(data.subarray(-16));
      decipher.setAAD(Buffer.from(path));
      try {
        return Buffer.concat([
          decipher.update(data.subarray(12, -16)),
          decipher.final(),
        ]);
      } catch {
        throw Error(
          "Object authentication failed. Check the backup key and integrity of stored objects.",
        );
      }
    },
  };
}

async function inventory(root, pgDump) {
  const media = join(root, "media");
  if (!(await lstat(root)).isDirectory() || !(await lstat(media)).isDirectory())
    throw Error("Expected a data directory with a media folder.");
  const entries = (await readdir(media)).sort();
  if (entries.some((name) => !mediaName.test(name)))
    throw Error("Unexpected file in media directory.");
  const paths = entries.map((name) => ({
    name: "media/" + name,
    path: join(media, name),
  }));
  if (pgDump) paths.push({ name: "catalog.dump", path: pgDump });
  else {
    if (
      (await readdir(root)).some((name) =>
        /^catalog\.sqlite-(wal|shm|journal)$/.test(name),
      )
    )
      throw Error(
        "Database sidecars found. Stop the service cleanly before backup.",
      );
    paths.push({ name: "catalog.sqlite", path: join(root, "catalog.sqlite") });
  }
  for (const item of paths) {
    const s = await lstat(item.path);
    if (!s.isFile() || s.nlink !== 1 || !Number.isSafeInteger(s.size))
      throw Error("Expected regular files without links.");
    item.size = s.size;
    item.mtime = s.mtimeMs;
  }
  const expected = pgDump ? "PGDMP" : "SQLite format 3\0";
  const magic = await (
    await openAsBlob(paths.at(-1).path)
  )
    .slice(0, expected.length)
    .text();
  if (magic !== expected)
    throw Error("Expected catalog.sqlite or a custom-format pg_dump archive.");
  return paths;
}

export async function backup(storage, master, root, pgDump) {
  const id = randomBytes(16).toString("hex");
  const vault = encrypted(storage, master, id);
  const paths = await inventory(root, pgDump);
  const files = [];
  for (const [index, { path, name, size }] of paths.entries()) {
    const source = await openAsBlob(path);
    const hash = createHash("sha256");
    for (let offset = 0; offset < size; offset += block) {
      const bytes = Buffer.from(
        await source.slice(offset, offset + block).arrayBuffer(),
      );
      if (bytes.length !== Math.min(block, size - offset))
        throw Error("Unexpected file size during backup.");
      hash.update(bytes);
      await vault.put(index + "/" + offset, bytes);
    }
    files.push({ name, size, sha256: hash.digest("hex") });
  }
  if (JSON.stringify(paths) !== JSON.stringify(await inventory(root, pgDump)))
    throw Error("Source changed during backup.");
  // A snapshot becomes visible only after its last object has been saved.
  const manifest = Buffer.from(
    JSON.stringify({ version: 1, id, created: Date.now(), files }),
  );
  if (manifest.length > block) throw Error("Snapshot index exceeds 16 MiB.");
  await vault.put("manifest", manifest);
  return { id, files: files.length };
}

function validate(manifest, id) {
  const { version, files } = manifest;
  if (
    version !== 1 ||
    manifest.id !== id ||
    !Array.isArray(files) ||
    !files.length ||
    new Set(files.map((f) => f.name)).size !== files.length
  )
    throw Error("Invalid snapshot manifest.");
  for (const [i, file] of files.entries()) {
    const { name, size, sha256 } = file;
    const database = i === files.length - 1;
    const allowed = database
      ? ["catalog.sqlite", "catalog.dump"].includes(name)
      : typeof name === "string" &&
        name.startsWith("media/") &&
        mediaName.test(name.slice(6));
    if (
      !allowed ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      (database && !size) ||
      typeof sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(sha256)
    )
      throw Error("Invalid snapshot file descriptor.");
  }
  return files;
}

export async function restore(storage, master, id, destination) {
  const vault = encrypted(storage, master, id);
  const files = validate(JSON.parse(await vault.get("manifest")), id);
  // Omit destination for a full read and integrity check with no local writes.
  if (destination) {
    await mkdir(destination, { mode: 0o700 });
    await mkdir(join(destination, "media"), { mode: 0o700 });
  }
  for (const [index, { name, size, sha256 }] of files.entries()) {
    const hash = createHash("sha256");
    const file = destination
      ? await open(join(destination, name + ".partial"), "wx", 0o600)
      : null;
    try {
      for (let offset = 0; offset < size; offset += block) {
        const bytes = await vault.get(index + "/" + offset);
        if (bytes.length !== Math.min(block, size - offset))
          throw Error("Incorrect snapshot object length.");
        hash.update(bytes);
        if (file) await file.writeFile(bytes);
      }
      if (hash.digest("hex") !== sha256) throw Error("File checksum mismatch.");
      await file?.sync();
    } finally {
      await file?.close();
    }
    if (file) {
      // A case-insensitive destination must never replace an earlier file.
      const temporary = join(destination, name + ".partial");
      await link(temporary, join(destination, name));
      await unlink(temporary);
    }
  }
  return {
    id,
    files: files.length,
    catalogue: files.at(-1).name,
    verified: true,
  };
}

const usage = `node tools/snapshot.mjs backup STOPPED_DATA_DIR [--pg-dump ARCHIVE] --vault FOLDER
node tools/snapshot.mjs verify SNAPSHOT_ID --vault FOLDER
node tools/snapshot.mjs restore SNAPSHOT_ID NEW_FOLDER --vault FOLDER

For S3 replace --vault FOLDER with --s3 and add --confirm-upload when backing up.
All modes require OWNVERO_BACKUP_KEY. See docs/object-storage.md before use.`;

async function main(env) {
  const {
    values: v,
    positionals: [action, item, dest, ...rest],
  } = parseArgs({
    allowPositionals: true,
    options: {
      "pg-dump": { type: "string" },
      vault: { type: "string" },
      s3: { type: "boolean" },
      "confirm-upload": { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  if (v.help) return usage;
  if (
    !["backup", "restore", "verify"].includes(action) ||
    !item ||
    rest.length ||
    (action === "restore" ? !dest : dest !== undefined) ||
    !!v.s3 === !!v.vault ||
    (v["pg-dump"] !== undefined && (action !== "backup" || !v["pg-dump"]))
  )
    throw Error(usage);
  if (action === "backup" && v.s3 && !v["confirm-upload"])
    throw Error(
      "Specify --confirm-upload to authorise sending this backup to S3.",
    );
  const store = v.s3
    ? new S3Storage({
        endpoint: env.OWNVERO_S3_ENDPOINT,
        bucket: env.OWNVERO_S3_BUCKET,
        region: env.OWNVERO_S3_REGION,
        accessKey: env.OWNVERO_S3_ACCESS_KEY,
        secretKey: env.OWNVERO_S3_SECRET_KEY,
        sessionToken: env.OWNVERO_S3_SESSION_TOKEN,
      })
    : new DirectoryStorage(v.vault);
  const key = env.OWNVERO_BACKUP_KEY;
  return action === "backup"
    ? backup(store, key, item, v["pg-dump"])
    : restore(store, key, item, dest);
}

if (import.meta.main) {
  try {
    const result = await main(process.env);
    console.log(typeof result === "string" ? result : JSON.stringify(result));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
