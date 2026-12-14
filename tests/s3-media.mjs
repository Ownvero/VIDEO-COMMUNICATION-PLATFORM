import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { config, randomId } from "../server/auth.mjs";
import { pgOptions } from "../server/database.mjs";
import { BlockDigest, CHUNK } from "../server/media.mjs";
import { S3Storage } from "../tools/s3.mjs";

const entry = fileURLToPath(new URL("../server/index.mjs", import.meta.url));
const sha = (b) => createHash("sha256").update(b).digest("hex");
const s3env = {
  MEDIA_STORAGE: "s3",
  MEDIA_S3_ENDPOINT: "http://127.0.0.1:9000",
  MEDIA_S3_BUCKET: "media",
  MEDIA_S3_ACCESS_KEY: "operator",
  MEDIA_S3_SECRET_KEY: "x".repeat(40),
};

test("Media storage configuration is explicit and keeps secrets private", () => {
  assert.equal(config({}).objectStore, null);
  const bad = [
    { MEDIA_STORAGE: "bucket" },
    { MEDIA_S3_BUCKET: "media" },
    { ...s3env, MEDIA_S3_ENDPOINT: "http://storage.example" },
    { ...s3env, MEDIA_S3_ENDPOINT: "https://storage.example/path" },
    { ...s3env, MEDIA_S3_PREFIX: "../media" },
    { ...s3env, MEDIA_S3_SECRET_KEY_FILE: "/nonexistent" },
    { ...s3env, MEDIA_S3_BUCKET: "No_Such" },
  ];
  for (const env of bad)
    assert.throws(
      () => config(env),
      (e) => !e.message.includes("x".repeat(40)),
    );
  const options = config(s3env);
  assert.equal(options.objectStore.prefix, "ownvero/media");
  assert.ok(!JSON.stringify(options).includes("x".repeat(40)));
});

async function freePort() {
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  socket.close();
  await once(socket, "close");
  return port;
}

// Optional protocol integration with a real local S3-compatible server.
// Set TEST_MINIO to the absolute path of a trusted MinIO executable.
// No cloud endpoint or user configuration is read by this test.
async function minio(t, root) {
  const port = await freePort();
  const accessKey = "ownvero" + randomBytes(4).toString("hex");
  const secretKey = randomBytes(24).toString("hex");
  const endpoint = "http://127.0.0.1:" + port;
  let child;
  const up = async () => {
    child = spawn(
      process.env.TEST_MINIO,
      ["server", "--quiet", "--address", "127.0.0.1:" + port, join(root, "s3")],
      {
        env: {
          HOME: root,
          MINIO_ROOT_USER: accessKey,
          MINIO_ROOT_PASSWORD: secretKey,
          MINIO_BROWSER: "off",
          MINIO_UPDATE: "off",
          MINIO_CALLHOME_ENABLE: "off",
        },
        stdio: "ignore",
      },
    );
    for (let i = 0; i < 200; i++) {
      try {
        const r = await fetch(endpoint + "/minio/health/ready");
        if (r.ok) return;
      } catch {}
      await delay(50);
    }
    throw Error("MinIO did not start.");
  };
  const down = async () => {
    const closed = once(child, "exit");
    child.kill("SIGTERM");
    await closed;
  };
  t.after(() => child.exitCode === null && down());
  await up();
  return { endpoint, accessKey, secretKey, up, down };
}

async function launch(env, logs) {
  const child = spawn(process.execPath, [entry], {
    env: { ...env, PORT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (b) => logs.push(b.toString()));
  child.stderr.on("data", (b) => logs.push(b.toString()));
  const closed = once(child, "exit");
  const line = await Promise.race([
    once(child.stdout, "data").then(([b]) => b.toString()),
    closed.then(() => {
      throw Error("Server failed to start: " + logs.join(""));
    }),
  ]);
  const base = "http://127.0.0.1:" + /127\.0\.0\.1 (\d+)/.exec(line)[1];
  const call = async (path, method = "GET", body, headers = {}) => {
    const binary = Buffer.isBuffer(body);
    const response = await fetch(base + path, {
      method,
      body: binary
        ? body
        : body === undefined
          ? undefined
          : JSON.stringify(body),
      headers: {
        "X-Ownvero": "1",
        "Content-Type": binary
          ? "application/octet-stream"
          : "application/json",
        ...headers,
      },
    });
    const raw = Buffer.from(await response.arrayBuffer());
    const type = response.headers.get("content-type") || "";
    return {
      status: response.status,
      headers: response.headers,
      raw,
      body: type.startsWith("application/json") ? JSON.parse(raw) : raw,
    };
  };
  const stop = async (signal = "SIGTERM") => {
    if (child.exitCode === null) child.kill(signal);
    await closed;
  };
  return { call, stop };
}

const patch = (server, id, data, offset, end = offset + CHUNK) =>
  server.call(
    "/api/uploads/" + id,
    "PATCH",
    data.subarray(offset, Math.min(end, data.length)),
    { "Upload-Offset": String(offset) },
  );

if (process.env.TEST_MINIO)
  test(
    "S3 media survives interruption, restart and outage, serves exact ranges and deletes on revocation",
    { timeout: 120000 },
    async (t) => {
      const root = mkdtempSync(join(tmpdir(), "ownvero-s3media-"));
      t.after(() => rmSync(root, { recursive: true, force: true }));
      const store = await minio(t, root);
      const bucket = "ownvero-media";
      const s3 = new S3Storage({ ...store, bucket });
      await s3.createBucket();
      const secretFile = join(root, "s3-secret");
      writeFileSync(secretFile, store.secretKey, { mode: 0o600 });
      const data = join(root, "data");
      const env = {
        DATA_DIR: data,
        MEDIA_STORAGE: "s3",
        MEDIA_S3_ENDPOINT: store.endpoint,
        MEDIA_S3_BUCKET: bucket,
        MEDIA_S3_ACCESS_KEY: store.accessKey,
        MEDIA_S3_SECRET_KEY_FILE: secretFile,
      };
      // Optionally use a disposable PostgreSQL catalogue, as in server.mjs.
      let catalog;
      if (process.env.OWNVERO_TEST_POSTGRES) {
        const { default: pg } = await import("postgres");
        const url = new URL(process.env.OWNVERO_TEST_POSTGRES);
        const admin = pg(pgOptions(url));
        const database = "ownvero_test_" + randomId().toLowerCase();
        await admin`CREATE DATABASE ${admin(database)}`;
        url.pathname = "/" + database;
        env.POSTGRES_URL = url.href;
        catalog = async (id) => {
          const sql = pg(pgOptions(url));
          try {
            return (
              await sql`SELECT multipart FROM media_objects WHERE upload=${id}`
            )[0];
          } finally {
            await sql.end();
          }
        };
        t.after(async () => {
          await admin`DROP DATABASE ${admin(database)} WITH (FORCE)`;
          await admin.end();
        });
      } else
        catalog = async (id) => {
          const { DatabaseSync } = await import("node:sqlite");
          const db = new DatabaseSync(join(data, "catalog.sqlite"));
          try {
            return db
              .prepare("SELECT multipart FROM media_objects WHERE upload=?")
              .get(id);
          } finally {
            db.close();
          }
        };
      const logs = [];
      let server = await launch(env, logs);
      t.after(() => server.stop());

      // A real MP4 followed by a legal free box, about 20 MiB in total.
      const movie = readFileSync(
        new URL("server-colours.mp4", import.meta.url),
      );
      const padding = randomBytes(5 * CHUNK + 12345 - movie.length);
      padding.writeUInt32BE(padding.length);
      padding.write("free", 4);
      const file = Buffer.concat([movie, padding]);
      const created = await server.call("/api/uploads", "POST", {
        title: "Object storage",
        duration: 0.3,
        mime: "video/mp4",
        size: file.length,
        download: true,
        cues: [],
      });
      assert.equal(created.status, 200);
      const { id } = created.body;
      for (let offset = 0; offset < 3 * CHUNK; offset += CHUNK)
        assert.equal((await patch(server, id, file, offset)).status, 200);
      const location = "ownvero/media/" + id;
      assert.equal(await s3.size(location), null, "not assembled yet");

      // Interrupt the service without a clean shutdown, then resume.
      await server.stop("SIGKILL");
      server = await launch(env, logs);
      assert.equal(
        (await server.call("/api/uploads/" + id)).body.offset,
        3 * CHUNK,
      );
      assert.equal((await patch(server, id, file, 3 * CHUNK)).status, 200);

      // The next chunk needs a part flush. An outage refuses it unchanged.
      await store.down();
      const refused = await patch(server, id, file, 4 * CHUNK);
      assert.equal(refused.status, 503);
      assert.equal(
        (await server.call("/api/uploads/" + id)).body.offset,
        4 * CHUNK,
      );
      await store.up();
      let offset = 4 * CHUNK;
      while (offset < file.length) {
        const part = await patch(server, id, file, offset);
        assert.equal(part.status, 200);
        offset = part.body.offset;
      }
      const done = await server.call(
        "/api/uploads/" + id + "/complete",
        "POST",
        {},
      );
      assert.equal(done.status, 200);
      const { token } = done.body;
      const again = await server.call(
        "/api/uploads/" + id + "/complete",
        "POST",
        {},
      );
      assert.equal(again.body.token, token);
      assert.equal(await s3.size(location), file.length);
      assert.deepEqual(
        readdirSync(join(data, "media")),
        [],
        "no local spool remains",
      );

      // Objects are private. Viewers only reach them through the service.
      const anonymous = await fetch(
        store.endpoint + "/" + bucket + "/" + location,
      );
      assert.equal(anonymous.status, 403);

      const media = "/api/shares/" + token + "/media";
      const check = async () => {
        const whole = await server.call(media);
        assert.equal(whole.status, 200);
        assert.equal(sha(whole.raw), sha(file));
        const boundary = 2 * CHUNK;
        for (const [range, start, end] of [
          ["bytes=0-99", 0, 99],
          [
            "bytes=" + (boundary - 100) + "-" + (boundary + 99),
            boundary - 100,
            boundary + 99,
          ],
          ["bytes=-100", file.length - 100, file.length - 1],
          [
            "bytes=" + (file.length - 50) + "-",
            file.length - 50,
            file.length - 1,
          ],
        ]) {
          const part = await server.call(media, "GET", undefined, {
            Range: range,
          });
          assert.equal(part.status, 206, range);
          assert.equal(
            part.headers.get("content-range"),
            "bytes " + start + "-" + end + "/" + file.length,
          );
          assert.ok(part.raw.equals(file.subarray(start, end + 1)), range);
        }
        const unsatisfiable = await server.call(media, "GET", undefined, {
          Range: "bytes=" + file.length + "-",
        });
        assert.equal(unsatisfiable.status, 416);
      };
      await check();
      await server.stop();
      server = await launch(env, logs);
      await check();

      // Small recordings use one object write. Staging also reaches S3 only
      // through an explicit publication.
      const webm = readFileSync(
        new URL("server-colours.webm", import.meta.url),
      );
      const staged = (
        await server.call("/api/staging", "POST", { mime: "video/webm" })
      ).body;
      for (const [from, to] of [
        [0, 200],
        [200, webm.length],
      ])
        assert.equal(
          (
            await server.call(
              "/api/staging/" + staged.id,
              "PATCH",
              webm.subarray(from, to),
              { "Upload-Offset": String(from) },
            )
          ).status,
          200,
        );
      assert.equal(
        (await server.call("/api/shares/" + staged.id + "/media")).status,
        404,
      );
      const digest = new BlockDigest().update(webm).digest();
      assert.equal(
        (
          await server.call("/api/staging/" + staged.id + "/seal", "POST", {
            size: webm.length,
            digest,
          })
        ).status,
        200,
      );
      const promoted = await server.call(
        "/api/staging/" + staged.id + "/publish",
        "POST",
        {
          title: "Staged",
          duration: 0.3,
          mime: "video/webm",
          size: webm.length,
          download: false,
          cues: [],
          source: { skip: 0, head: "", digest },
        },
      );
      assert.equal(promoted.status, 200, promoted.raw.toString());
      assert.equal(promoted.body.offset, webm.length);
      const small = (
        await server.call(
          "/api/uploads/" + promoted.body.id + "/complete",
          "POST",
          {},
        )
      ).body;
      assert.ok(
        (await server.call("/api/shares/" + small.token + "/media")).raw.equals(
          webm,
        ),
      );
      assert.equal(
        await s3.size("ownvero/media/" + promoted.body.id),
        webm.length,
      );

      // Wrong container bytes are never published.
      const junk = randomBytes(1000);
      const bad = (
        await server.call("/api/uploads", "POST", {
          title: "Not a video",
          duration: 1,
          mime: "video/webm",
          size: junk.length,
          download: false,
        })
      ).body;
      await patch(server, bad.id, junk, 0);
      assert.equal(
        (await server.call("/api/uploads/" + bad.id + "/complete", "POST", {}))
          .status,
        415,
      );
      assert.equal(
        (await server.call("/api/uploads/" + bad.id, "DELETE")).status,
        200,
      );
      assert.equal(await s3.size("ownvero/media/" + bad.id), null);

      // Cancelling a pending multipart upload aborts it on the store.
      const pending = (
        await server.call("/api/uploads", "POST", {
          title: "Cancelled",
          duration: 0.3,
          mime: "video/mp4",
          size: file.length,
          download: false,
        })
      ).body;
      for (let at = 0; at < 3 * CHUNK; at += CHUNK)
        await patch(server, pending.id, file, at);
      await server.stop();
      const { multipart } = await catalog(pending.id);
      assert.ok(multipart);
      server = await launch(env, logs);
      assert.equal(
        (await server.call("/api/uploads/" + pending.id, "DELETE")).status,
        200,
      );
      await assert.rejects(
        s3.uploadPart(
          "ownvero/media/" + pending.id,
          multipart,
          2,
          Buffer.alloc(10),
        ),
        /404/,
      );

      // Revocation deletes the object and stops service.
      assert.equal(
        (await server.call("/api/shares/" + token, "DELETE")).status,
        200,
      );
      assert.equal(await s3.size(location), null);
      assert.equal((await server.call(media)).status, 404);
      assert.deepEqual(readdirSync(join(data, "media")), []);

      const output = logs.join("");
      assert.ok(output.includes("Object storage request failed: no response"));
      for (const secret of [store.secretKey, store.accessKey])
        assert.ok(!output.includes(secret), "credentials stay out of logs");
    },
  );
