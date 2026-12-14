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
async function serve(root, action, env = {}) {
  const server = await start(config({ DATA_DIR: root, PORT: "0", ...env }));
  try {
    const origin = "http://127.0.0.1:" + server.address().port;
    return await action(new Ownvero(origin), origin);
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
async function rclone(t) {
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
  return { base, options: { endpoint, bucket, accessKey, secretKey } };
}

if (process.env.TEST_RCLONE) {
  test("Signed S3 backup restores exact media through the real server", async (t) => {
    const { base, options } = await rclone(t);
    const { id } = await roundTrip(new S3Storage(options), base);
    await assert.rejects(
      new S3Storage({ ...options, secretKey: key() }).get(
        "ownvero/v1/" + id + "/manifest",
      ),
      /403/,
    );
  });

  test("S3 publication retries storage failure, reads signed ranges after restart, and persists revocation", async (t) => {
    const { base, options } = await rclone(t);
    const root = join(base, "data");
    const env = { MEDIA_S3_FILE: join(base, "media.json") };
    const credentials = (opts) =>
      writeFile(env.MEDIA_S3_FILE, JSON.stringify(opts), { mode: 0o600 });
    const local = await source(root);
    const movie = await readFile(
      new URL("./server-colours.mp4", import.meta.url),
    );
    const boundary = 4 * 1024 * 1024;
    const padding = randomBytes(boundary);
    padding.writeUInt32BE(boundary);
    padding.write("free", 4);
    const bytes = Buffer.concat([movie, padding]);
    await credentials({ ...options, secretKey: key() });
    const id = await serve(
      root,
      async (api) => {
        const job = await api.stage(new Blob([bytes], { type: "video/mp4" }), {
          title: "S3 seek",
          duration: 0.3,
          download: true,
        });
        await assert.rejects(api.complete(job.id), { status: 503 });
        assert.deepEqual(
          (await api.list()).map((row) => row.token),
          [local],
        );
        return job.id;
      },
      env,
    );
    await credentials(options);
    const token = await serve(
      root,
      async (api) => {
        const result = await api.complete(id);
        assert.equal((await api.complete(id)).token, result.token);
        return result.token;
      },
      env,
    );
    const object = "ownvero/live/v1/" + id + "/";
    const bucket = new S3Storage(options);
    assert.deepEqual(await bucket.get(object + "1"), bytes.subarray(boundary));
    await assert.rejects(readFile(join(root, "media", id + ".bin")), {
      code: "ENOENT",
    });
    await assert.rejects(
      serve(root, () => {}),
      /MEDIA_S3_FILE/,
    );
    await credentials({ ...options, bucket: "wrong-bucket" });
    await assert.rejects(
      serve(root, () => {}, env),
      /MEDIA_S3_FILE/,
    );
    await credentials(options);
    await serve(
      root,
      async (api, origin) => {
        assert.deepEqual(
          Buffer.from(await (await api.download(local)).arrayBuffer()),
          fixture,
        );
        assert.deepEqual(
          Buffer.from(await (await api.download(token)).arrayBuffer()),
          bytes,
        );
        const url = origin + "/api/shares/" + token + "/media";
        const from = boundary - 21,
          to = boundary + 35;
        const response = await fetch(url, {
          headers: { range: "bytes=" + from + "-" + to },
        });
        assert.equal(response.status, 206);
        assert.equal(
          response.headers.get("content-range"),
          "bytes " + from + "-" + to + "/" + bytes.length,
        );
        assert.deepEqual(
          Buffer.from(await response.arrayBuffer()),
          bytes.subarray(from, to + 1),
        );
        const tail = await fetch(url, { headers: { range: "bytes=-37" } });
        assert.deepEqual(
          Buffer.from(await tail.arrayBuffer()),
          bytes.subarray(-37),
        );
        assert.equal(
          (
            await fetch(url, {
              headers: { range: "bytes=" + bytes.length + "-" },
            })
          ).status,
          416,
        );
      },
      env,
    );
    const vault = new DirectoryStorage(join(base, "portable"));
    const secret = key();
    await assert.rejects(backup(vault, secret, root), /--live-s3-file/);
    const snapshot = await backup(
      vault,
      secret,
      root,
      undefined,
      env.MEDIA_S3_FILE,
    );
    const restored = join(base, "portable-restored");
    await restore(vault, secret, snapshot.id, restored);
    await serve(restored, async (api) => {
      assert.deepEqual(
        Buffer.from(await (await api.download(token)).arrayBuffer()),
        bytes,
      );
      assert.deepEqual(
        Buffer.from(await (await api.download(local)).arrayBuffer()),
        fixture,
      );
    });
    // Storage outage: the token must be revoked even when S3 denies DELETE.
    await credentials({ ...options, secretKey: key() });
    await serve(
      root,
      async (api) => {
        await api.revoke(token);
        await assert.rejects(api.download(token), { status: 404 });
      },
      env,
    );
    assert.deepEqual(await bucket.get(object + "1"), bytes.subarray(boundary));
    await credentials(options);
    await serve(
      root,
      async (api) => {
        await assert.rejects(api.get(token), { status: 404 });
        for (const part of [0, 1])
          await assert.rejects(bucket.get(object + part), /404/);
      },
      env,
    );
  });
}

if (process.env.TEST_RCLONE) {
  test(
    "Queued S3 publication resumes automatically after denied storage access and restart",
    { timeout: 30000 },
    async (t) => {
      const { base, options } = await rclone(t);
      const root = join(base, "queue");
      const env = {
        MEDIA_S3_FILE: join(base, "service.json"),
        PUBLISH_KEY: key(),
      };
      await writeFile(
        env.MEDIA_S3_FILE,
        JSON.stringify({ ...options, secretKey: key() }),
        { mode: 0o600 },
      );
      async function wait(api, id, state) {
        for (let i = 0; i < 200; i++) {
          const info = await api.publication(id);
          if (info.state === state) return info;
          await delay(60);
        }
        assert.fail("Timed out waiting for " + state);
      }
      const id = await serve(
        root,
        async (api) => {
          await api.login(env.PUBLISH_KEY);
          const { id } = await api.stage(
            new Blob([fixture], { type: "video/webm" }),
            { title: "Retry me", duration: 0.3, download: true },
          );
          assert.equal((await api.queuePublication(id)).state, "queued");
          const retry = await wait(api, id, "retrying");
          assert.ok(Number.isSafeInteger(retry.retryAt));
          assert.equal(retry.attempts, 1);
          assert.deepEqual(await api.list(), []);
          return id;
        },
        env,
      );
      await writeFile(env.MEDIA_S3_FILE, JSON.stringify(options));
      await serve(
        root,
        async (api) => {
          await api.login(env.PUBLISH_KEY);
          const { token } = await wait(api, id, "published");
          assert.deepEqual(
            Buffer.from(await (await api.download(token)).arrayBuffer()),
            fixture,
          );
          assert.equal((await api.list()).length, 1);
          assert.equal((await api.complete(id)).token, token);
          await api.revoke(token);
          await assert.rejects(api.publication(id), { status: 404 });
        },
        env,
      );
    },
  );
}

if (process.env.TEST_RCLONE) {
  test("Encrypted S3 authenticates aligned and partial ranges, rejects changed records and restores without bucket keys", async (t) => {
    const { MediaStorage } = await import("../server/storage.mjs");
    const { base, options } = await rclone(t);
    const root = join(base, "data");
    const env = { MEDIA_S3_FILE: join(base, "bucket.json") };
    const keyFile = join(base, "media.key");
    const secret = key();
    await writeFile(keyFile, secret, { mode: 0o600 });
    const setConfig = (extra) =>
      writeFile(env.MEDIA_S3_FILE, JSON.stringify({ ...options, ...extra }), {
        mode: 0o600,
      });
    await setConfig({ encryptionKeyFile: "relative.key" });
    assert.throws(() => new MediaStorage(env.MEDIA_S3_FILE), /encryption key/);
    await setConfig({ encryptionKeyFile: keyFile });
    const movie = await readFile(
      new URL("server-colours.mp4", import.meta.url),
    );
    const boundary = 4 * 1024 * 1024;
    const padding = randomBytes(boundary + 65536);
    padding.writeUInt32BE(padding.length);
    padding.write("free", 4);
    const bytes = Buffer.concat([movie, padding]);
    const { id, token } = await serve(
      root,
      async (api) => {
        const { id } = await api.stage(
          new Blob([bytes], { type: "video/mp4" }),
          { title: "Encrypted", duration: 0.3, download: true },
        );
        return { id, token: (await api.complete(id)).token };
      },
      env,
    );
    const object = "ownvero/live/v1/" + id + "/0";
    const bucket = new S3Storage(options);
    const first = await bucket.get(object);
    assert.equal(first.length, boundary + 64 * 28);
    assert.ok(!first.includes(movie));
    await writeFile(keyFile, key());
    await assert.rejects(
      serve(root, () => {}, env),
      /encryption key/,
    );
    await writeFile(keyFile, secret);
    await setConfig({});
    await assert.rejects(
      serve(root, () => {}, env),
      /encryption key/,
    );
    await setConfig({ encryptionKeyFile: keyFile });
    await serve(
      root,
      async (api, origin) => {
        const url = origin + "/api/shares/" + token + "/media";
        for (const [start, end] of [
          [0, 0],
          [42, 49],
          [0, 65535],
          [65535, 65536],
          [65536, 65540],
          [boundary - 7, boundary + 8],
          [bytes.length - 5, bytes.length - 1],
        ]) {
          const response = await fetch(url, {
            headers: { range: "bytes=" + start + "-" + end },
          });
          assert.equal(response.status, 206);
          assert.deepEqual(
            Buffer.from(await response.arrayBuffer()),
            bytes.subarray(start, end + 1),
          );
        }
        assert.deepEqual(
          Buffer.from(await (await api.download(token)).arrayBuffer()),
          bytes,
        );
      },
      env,
    );
    const vault = new DirectoryStorage(join(base, "encrypted-backup"));
    const backupKey = key();
    const { id: snapshot } = await backup(
      vault,
      backupKey,
      root,
      undefined,
      env.MEDIA_S3_FILE,
    );
    const restored = join(base, "restored");
    await restore(vault, backupKey, snapshot, restored);
    await serve(restored, async (api) => {
      assert.deepEqual(
        Buffer.from(await (await api.download(token)).arrayBuffer()),
        bytes,
      );
    });
    const storage = new MediaStorage(env.MEDIA_S3_FILE);
    const corrupted = Buffer.from(first);
    corrupted[32] ^= 1;
    await bucket.remove(object);
    await bucket.put(object, corrupted);
    // Even a one-byte request authenticates the entire enclosing record.
    const source = storage.read(
      { id, size: bytes.length },
      { start: 0, end: 0 },
    );
    await assert.rejects(source.next(), /authentication failed/);
    await serve(
      root,
      async (_api, origin) => {
        const response = await fetch(
          origin + "/api/shares/" + token + "/media",
          { headers: { Range: "bytes=0-0" } },
        );
        assert.equal(response.status, 503);
        assert.equal(response.headers.has("content-range"), false);
        assert.deepEqual(await response.json(), {
          error: "Media storage unavailable. Retry shortly.",
        });
      },
      env,
    );
    await assert.rejects(
      backup(vault, backupKey, root, undefined, env.MEDIA_S3_FILE),
      /authentication failed/,
    );
    await serve(root, async (api) => api.revoke(token), env);
    await assert.rejects(bucket.get(object), /404/);
  });
}

test("Preview S3 credentials cannot silently select the local backend", () => {
  assert.throws(() => config({ MEDIA_STORAGE: "s3" }), /Import previous media/);
  assert.throws(
    () => config({ MEDIA_S3_SECRET_KEY: "never-print-this" }),
    /Import previous media/,
  );
  assert.throws(
    () => config({ MEDIA_STORAGE: "filesystem", MEDIA_S3_FILE: "media.json" }),
    /Import previous media/,
  );
  assert.equal(config({ MEDIA_STORAGE: "filesystem" }).mediaS3, undefined);
});

if (process.env.TEST_RCLONE)
  test("W4 single-object import preserves tokens, pins each range and rejects unsafe retries", async (t) => {
    const { importMedia } = await import("../tools/import-media.mjs");
    const { DatabaseSync } = await import("node:sqlite");
    const { base, options } = await rclone(t);
    const data = join(base, "offline"),
      credentials = join(base, "legacy.json");
    await writeFile(credentials, JSON.stringify(options), { mode: 0o600 });
    const movie = await readFile(
      new URL("./server-colours.mp4", import.meta.url),
    );
    const padding = randomBytes(16 * 1024 * 1024);
    padding.writeUInt32BE(padding.length);
    padding.write("free", 4);
    const bytes = Buffer.concat([movie, padding]);
    const { id, token } = await serve(data, async (api) => {
      const { id } = await api.stage(new Blob([bytes], { type: "video/mp4" }), {
        title: "Previous release",
        duration: 0.3,
        download: true,
      });
      return { id, token: (await api.complete(id)).token };
    });
    const location = "custom/folder/" + id;
    const media = join(data, "media", id + ".bin");
    const object = join(base, "objects", options.bucket, location);
    await mkdir(join(object, ".."), { recursive: true });
    await writeFile(object, bytes);
    const catalogue = join(data, "catalog.sqlite");
    const db = new DatabaseSync(catalogue);
    db.exec(`CREATE TABLE media_objects(
    upload TEXT PRIMARY KEY, location TEXT NOT NULL, multipart TEXT, parts INTEGER NOT NULL DEFAULT 0,
    flushed INTEGER NOT NULL DEFAULT 0, assembled INTEGER NOT NULL DEFAULT 0)`);
    db.prepare("INSERT INTO media_objects(upload,location) VALUES(?,?)").run(
      id,
      location,
    );
    db.close();
    const input = { data, credentials, env: {} };
    await assert.rejects(
      serve(data, () => {}),
      /Legacy S3 recordings/,
    );
    await assert.rejects(importMedia(input), /Finish pending uploads/);
    const ready = new DatabaseSync(catalogue);
    ready.exec("UPDATE media_objects SET assembled=1");
    ready.close();
    assert.deepEqual(await importMedia(input), {
      recordings: 1,
      bytes: bytes.length,
      imported: 0,
    });
    await assert.rejects(
      serve(data, () => {}),
      /Legacy S3 recordings/,
    );
    const bucket = new S3Storage(options);
    const etag = await bucket.version(location, bytes.length);
    const changed = Buffer.from(bytes);
    changed[changed.length - 1] ^= 1;
    await writeFile(object, changed);
    await assert.rejects(
      bucket.read(location, 0, 1, bytes.length, undefined, etag).next(),
      /HTTP 412|Incorrect S3 byte range/,
    );
    await assert.rejects(
      importMedia({ ...input, apply: true }),
      /Local and source recordings differ/,
    );
    assert.deepEqual(await readFile(media), bytes);
    await writeFile(object, bytes);
    await rm(media);
    assert.deepEqual(await importMedia({ ...input, apply: true }), {
      recordings: 1,
      bytes: bytes.length,
      imported: 1,
    });
    assert.deepEqual(await importMedia({ ...input, apply: true }), {
      recordings: 0,
      bytes: 0,
      imported: 0,
    });
    await serve(data, async (api) => {
      assert.equal((await api.get(token)).title, "Previous release");
      assert.deepEqual(
        Buffer.from(await (await api.download(token)).arrayBuffer()),
        bytes,
      );
      await api.revoke(token);
    });
    await assert.rejects(readFile(media), { code: "ENOENT" });
    assert.deepEqual(await readFile(object), bytes);
  });
