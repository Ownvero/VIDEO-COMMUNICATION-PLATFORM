import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  mkdtemp,
  readFile,
  writeFile,
  mkdir,
  symlink,
  rm,
  readdir,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile, spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { start } from "../server/index.mjs";
import { config } from "../server/auth.mjs";
import { Ownvero } from "../tools/sdk.mjs";
import { S3Storage, objectKey } from "../tools/s3.mjs";
import { backup, restore, DirectoryStorage } from "../tools/snapshot.mjs";

const key = () => randomBytes(32).toString("hex");
const fixture = await readFile(new URL("server-colours.webm", import.meta.url));
async function directory(t) {
  const path = await mkdtemp(join(tmpdir(), "ownvero-storage-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}
async function serve(root, action) {
  const server = await start(config({ DATA_DIR: root, PORT: "0" }));
  try {
    return await action(
      new Ownvero("http://127.0.0.1:" + server.address().port),
    );
  } finally {
    const end = once(server, "close");
    server.close();
    await end;
    await server.closedDatabase;
  }
}
async function source(root) {
  return serve(root, async (api) => {
    const { id } = await api.stage(
      new Blob([fixture], { type: "video/webm" }),
      { duration: 0.3, title: "Private demo", download: true },
    );
    return (await api.complete(id)).token;
  });
}
async function roundTrip(storage, base) {
  const secret = key(),
    root = join(base, "live"),
    dest = join(base, "recovered");
  const token = await source(root);
  const { id } = await backup(storage, secret, root);
  await assert.rejects(restore(storage, key(), id), /authentication failed/);
  assert.equal((await restore(storage, secret, id)).verified, true);
  assert.equal((await restore(storage, secret, id, dest)).files, 2);
  await assert.rejects(restore(storage, secret, id, dest), { code: "EEXIST" });
  await serve(dest, async (api) => {
    assert.equal((await api.get(token)).title, "Private demo");
    assert.deepEqual(
      Buffer.from(await (await api.download(token)).arrayBuffer()),
      fixture,
    );
  });
  return { id, secret };
}

test("Snapshot verifies and restores a real SQLite catalogue and media, rejects modified objects", async (t) => {
  const base = await directory(t);
  const local = new DirectoryStorage(join(base, "vault"));
  const { id, secret } = await roundTrip(local, base);
  const path = local.file("ownvero/v1/" + id + "/0/0");
  const bytes = await readFile(path);
  assert.equal(bytes.includes(fixture), false);
  bytes[18] ^= 1;
  await writeFile(path, bytes);
  await assert.rejects(restore(local, secret, id), /authentication failed/);
});

test("Snapshot streams a file across multiple encrypted chunks and excludes unrelated files", async (t) => {
  const base = await directory(t);
  const secret = key(),
    local = new DirectoryStorage(join(base, "vault"));
  const root = join(base, "source"),
    dest = join(base, "copy");
  await source(root);
  const file = "media/" + "a".repeat(32) + ".bin";
  const bytes = randomBytes(16 * 1024 * 1024 + 127);
  await writeFile(join(root, file), bytes);
  await writeFile(join(root, "private.env"), "ignored");
  const { id } = await backup(local, secret, root);
  await restore(local, secret, id, dest);
  assert.ok(bytes.equals(await readFile(join(dest, file))));
  assert.deepEqual((await readdir(dest)).sort(), ["catalog.sqlite", "media"]);
});

test("Live SQLite sidecars and linked media files block backup", async (t) => {
  const base = await directory(t);
  const local = new DirectoryStorage(join(base, "vault")),
    root = join(base, "live");
  await serve(root, () =>
    assert.rejects(backup(local, key(), root), /sidecars/),
  );
  await symlink(
    join(root, "catalog.sqlite"),
    join(root, "media", "a".repeat(32) + ".bin"),
  );
  await assert.rejects(backup(local, key(), root), /regular files/);
});

test("S3 origin and key boundaries, missing upload consent", async () => {
  const cfg = { accessKey: "operator", secretKey: key(), bucket: "backups" };
  for (const endpoint of [
    "http://example.test",
    "https://example.test/path",
    "https://a@b.test",
    "file:///tmp",
    "http://127.0.0.1:8000?test",
  ])
    assert.throws(() => new S3Storage({ ...cfg, endpoint }));
  for (const name of ["../etc", "bucket//item", "bucket/%2e", "object?query"])
    assert.throws(() => objectKey(name));
  await assert.rejects(
    promisify(execFile)(
      process.execPath,
      ["tools/snapshot.mjs", "backup", "data", "--s3"],
      { env: {} },
    ),
    /confirm-upload/,
  );
});

// Optional protocol integration with an actual local S3-compatible service.
// No cloud endpoint or user configuration is read by this test.
if (process.env.TEST_RCLONE)
  test("Signed S3 backup restores exact media through the real server", async (t) => {
    const base = await directory(t);
    const objects = join(base, "objects");
    const bucket = "ownvero-test",
      accessKey = "operator",
      secretKey = key();
    await mkdir(join(objects, bucket), { recursive: true });
    const socket = createServer().listen(0, "127.0.0.1");
    await once(socket, "listening");
    const address = "127.0.0.1:" + socket.address().port;
    socket.close();
    await once(socket, "close");
    const endpoint = "http://" + address;
    const instance = spawn(
      process.env.TEST_RCLONE,
      [
        "serve",
        "s3",
        "--config=/dev/null",
        "--addr",
        address,
        "--auth-key",
        accessKey + "," + secretKey,
        objects,
      ],
      { env: { HOME: base }, stdio: "ignore" },
    );
    const closed = once(instance, "close");
    t.after(async () => {
      instance.kill();
      await closed;
    });
    for (let i = 0; i < 80; i++) {
      try {
        const response = await fetch(endpoint, { method: "HEAD" });
        if (response.status) break;
      } catch {
        await delay(50);
      }
    }
    const options = { endpoint, bucket, accessKey, secretKey };
    const { id } = await roundTrip(new S3Storage(options), base);
    await assert.rejects(
      new S3Storage({ ...options, secretKey: key() }).get(
        "ownvero/v1/" + id + "/manifest",
      ),
      /403/,
    );
  });
