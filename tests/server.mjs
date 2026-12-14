import test from "node:test";
import { pgOptions } from "../server/database.mjs";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendFileSync,
  writeFileSync,
  readFileSync,
  mkdtempSync,
  rmSync,
  existsSync,
} from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { start } from "../server/index.mjs";
import { config, randomId } from "../server/auth.mjs";

// Fixtures are three solid-colour frames recorded with Chrome MediaRecorder
// from a local 64x48 canvas (VP8 WebM and AVC MP4), with no device inputs.
const webm = readFileSync(new URL("./server-colours.webm", import.meta.url));
const mp4 = readFileSync(new URL("./server-colours.mp4", import.meta.url));
const upload = "/api/uploads";
const shares = "/api/shares";
const session = "/api/session";
const publication = {
  title: "Work in progress",
  duration: 0.3,
  mime: "video/webm;codecs=vp8",
  size: webm.length,
  download: false,
  cues: [{ start: 0, end: 0.2, text: "Orange" }],
};

async function setup(t, env = {}, accounts) {
  const data = mkdtempSync(join(tmpdir(), "ownvero-test-"));
  if (accounts) {
    env.WORKSPACES_FILE = join(data, "keys");
    writeFileSync(env.WORKSPACES_FILE, JSON.stringify(accounts));
  }
  // The optional test instance must allow disposable database creation.
  // Only remove the randomly named database created by this invocation.
  let cleanup;
  if (process.env.OWNVERO_TEST_POSTGRES) {
    const { default: pg } = await import("postgres");
    const pgUrl = new URL(process.env.OWNVERO_TEST_POSTGRES);
    const admin = pg(pgOptions(pgUrl));
    const database = "ownvero_test_" + randomId().toLowerCase();
    try {
      await admin`CREATE DATABASE ${admin(database)}`;
    } catch (error) {
      await admin.end();
      throw error;
    }
    cleanup = async () => {
      try {
        await admin`DROP DATABASE ${admin(database)}`;
      } finally {
        await admin.end();
      }
    };
    pgUrl.pathname = "/" + database;
    env.POSTGRES_URL = pgUrl.href;
  }
  let options;
  let server;
  const stop = async () => {
    const closed = once(server, "close");
    server.close();
    await closed;
    await server.closedDatabase;
  };
  const restart = async (overrides = {}) => {
    if (server) await stop();
    options = config({ ...env, ...overrides, PORT: "0", DATA_DIR: data });
    server = await start(options);
  };
  t.after(async () => {
    if (server?.listening) await stop();
    await cleanup?.();
    rmSync(data, { recursive: true, force: true });
  });
  await restart();
  const call = async (method, path, body, headers = {}, expected = 200) => {
    const binary = Buffer.isBuffer(body);
    const payload = binary
      ? body
      : body === undefined
        ? null
        : Buffer.from(JSON.stringify(body));
    const req = request({
      host: "127.0.0.1",
      port: server.address().port,
      method,
      path,
      headers: {
        ...(options.publicOrigin
          ? {
              host: options.publicOrigin.host,
              origin: options.publicOrigin.origin,
            }
          : {}),
        "x-ownvero": "1",
        "content-type": binary
          ? "application/octet-stream"
          : "application/json",
        ...(payload ? { "content-length": payload.length } : {}),
        ...headers,
      },
    });
    const response = once(req, "response");
    req.end(payload);
    const [res] = await response;
    const chunks = [];
    for await (const part of res) chunks.push(part);
    const raw = Buffer.concat(chunks);
    assert.equal(
      res.statusCode,
      expected,
      method +
        " " +
        path +
        " returned " +
        res.statusCode +
        " " +
        raw.toString().slice(0, 150),
    );
    const cookie = res.headers["set-cookie"]?.[0].split(";")[0];
    const value =
      res.headers["content-type"]?.startsWith("application/json") && raw.length
        ? JSON.parse(raw)
        : raw;
    return { value, headers: res.headers, cookie };
  };
  const patch = (id, offset, file, headers = {}, expected = 200) =>
    call(
      "PATCH",
      upload + "/" + id,
      file,
      { "upload-offset": offset, ...headers },
      expected,
    );
  const post = async (info = publication, headers = {}, file = webm) => {
    const {
      value: { id },
    } = await call("POST", upload, info, headers);
    await patch(id, 0, file, headers);
    const { value } = await call(
      "POST",
      upload + "/" + id + "/complete",
      {},
      headers,
    );
    return { id, share: value, link: shares + "/" + value.token };
  };
  return { call, patch, post, restart, data, server };
}

test("loopback safeguards reject foreign hosts, origins, missing write headers and paths", async (t) => {
  const { call } = await setup(t);
  assert.equal((await call("GET", session)).value.authorized, true);
  const health = await call("GET", "/healthz");
  assert.equal(health.value.ok, true);
  assert.match(health.headers["content-security-policy"], /script-src 'self';/);
  assert.equal(health.headers["x-content-type-options"], "nosniff");
  for (const h of [
    { host: "bad.local" },
    { "x-forwarded-host": "proxy" },
    { origin: "https://invalid.test" },
    { "x-ownvero": "0" },
    { "sec-fetch-site": "cross-site" },
  ]) {
    await call("POST", upload, publication, h, 403);
  }
  for (const path of [
    "/../catalog.sqlite",
    "/data/catalog.sqlite",
    "/%2e%2e/server/index.mjs",
    "/server/index.mjs",
  ]) {
    await call("GET", path, undefined, {}, 404);
  }
  await call(
    "POST",
    upload,
    publication,
    { "content-type": "text/plain" },
    415,
  );
  await call("POST", upload, { ...publication, mime: "text/html" }, {}, 415);
  await call(
    "POST",
    upload,
    { ...publication, cues: [{ start: 1, end: 2, text: "oops" }] },
    {},
    400,
  );
  await call("POST", upload, { ...publication, password: "abc" }, {}, 400);
});

test("restart, stale file tail, concurrent offsets, idempotent completion and ranges", async (t) => {
  const { call, patch, restart, data } = await setup(t);
  const idempotency = { "idempotency-key": randomId() };
  const {
    value: { id },
  } = await call("POST", upload, publication, idempotency);
  const path = upload + "/" + id;
  await patch(id, 0, webm.subarray(0, 200));
  await call("POST", path + "/complete", {}, {}, 409);
  appendFileSync(join(data, "media", id + ".bin"), Buffer.alloc(1024, 123));
  await restart();
  assert.deepEqual((await call("GET", path)).value, { id, offset: 200 });
  assert.deepEqual(
    (await call("POST", upload, publication, idempotency)).value,
    { id, offset: 200 },
  );
  await call(
    "POST",
    upload,
    { ...publication, title: "Different" },
    idempotency,
    409,
  );
  await patch(id, 0, webm, {}, 409);
  const racing = await Promise.allSettled([
    patch(id, 200, webm.subarray(200)),
    patch(id, 200, webm.subarray(200)),
  ]);
  assert.equal(racing.filter((r) => r.status === "fulfilled").length, 1);
  assert.match(
    racing.find((r) => r.status === "rejected").reason.message,
    /returned 409/,
  );
  const { value: share } = await call("POST", path + "/complete", {});
  assert.deepEqual((await call("POST", path + "/complete", {})).value, share);
  const link = shares + "/" + share.token,
    media = link + "/media";
  assert.equal((await call("GET", link)).value.views, 1);
  assert.deepEqual((await call("GET", media)).value, webm);
  assert.equal(
    (await call("HEAD", media)).headers["content-length"],
    String(webm.length),
  );
  for (const [range, start, end] of [
    ["bytes=0-0", 0, 0],
    ["bytes=-20", webm.length - 20, webm.length - 1],
    ["bytes=3-", 3, webm.length - 1],
    ["bytes=2-9000", 2, webm.length - 1],
  ]) {
    const r = await call("GET", media, undefined, { range }, 206);
    assert.deepEqual(r.value, webm.subarray(start, end + 1));
    assert.equal(
      r.headers["content-range"],
      "bytes " + start + "-" + end + "/" + webm.length,
    );
  }
  for (const range of [
    "bytes=-",
    "bytes=-0",
    "bytes=1-0",
    "bytes=800-",
    "bytes=0-2,7-9",
  ]) {
    const r = await call("GET", media, undefined, { range }, 416);
    assert.equal(r.headers["content-range"], "bytes */" + webm.length);
  }
  await call("GET", media + "?download=1", undefined, {}, 403);
  await call("DELETE", path, undefined, {}, 409);
  await call("DELETE", link);
  assert(!existsSync(join(data, "media", id + ".bin")));
  await call("GET", media, undefined, {}, 404);
  await call("GET", path, undefined, {}, 404);
});

test("MP4, disabled counting, expiry, retention and abandoned parts", async (t) => {
  const { call, post, patch, restart, data } = await setup(t, {
    COUNT_VIEWS: "0",
    RETENTION_DAYS: "1",
  });
  const { id, link } = await post(
    {
      ...publication,
      mime: "video/mp4",
      size: mp4.length,
      expiresIn: 1,
      download: true,
    },
    {},
    mp4,
  );
  const file = await call("GET", link + "/media?download=1");
  assert.match(file.headers["content-disposition"], /attachment;.*mp4/);
  assert.deepEqual(file.value, mp4);
  assert.equal((await call("GET", link)).value.views, 0);
  const other = await post();
  assert(
    other.share.expiresAt - Date.now() <= 86400000 &&
      other.share.expiresAt > Date.now() + 86000000,
  );
  const {
    value: { id: pending },
  } = await call("POST", upload, publication);
  await patch(pending, 0, webm.subarray(0, 10));
  await call("DELETE", upload + "/" + pending);
  assert(!existsSync(join(data, "media", pending + ".bin")));
  await delay(1020);
  await call("GET", link + "/media", undefined, {}, 404);
  assert.equal((await call("GET", shares)).value.length, 1);
  await restart();
  assert(!existsSync(join(data, "media", id + ".bin")));
});

test("password gates metadata, media and threaded review across restarts", async (t) => {
  const { call, post, restart } = await setup(t);
  const password = randomId();
  const key = { "idempotency-key": randomId() };
  const { link } = await post({ ...publication, password }, key);
  await call(
    "POST",
    upload,
    { ...publication, password: randomId() },
    key,
    409,
  );
  await call("POST", upload, { ...publication, password }, key);
  for (const tail of ["", "/media", "/comments"])
    await call("GET", link + tail, undefined, {}, 401);
  await call("POST", link + "/unlock", { password: "incorrect" }, {}, 401);
  const unlock = await call("POST", link + "/unlock", { password });
  assert.match(unlock.headers["set-cookie"][0], /HttpOnly/);
  const viewer = { cookie: unlock.cookie };
  assert.deepEqual(
    (await call("GET", link + "/media", undefined, viewer)).value,
    webm,
  );
  const discussion = link + "/comments";
  const root = { time: 0.1, author: "Reviewer", body: "Check the colour" };
  await call("POST", discussion, { ...root, time: 1 }, viewer, 400);
  const { value: first } = await call("POST", discussion, root, viewer);
  const { value: reply } = await call(
    "POST",
    discussion,
    { ...root, parent: first.id, body: "OK" },
    viewer,
  );
  await call("PATCH", discussion + "/" + first.id, { resolved: true }, viewer);
  assert.deepEqual((await call("GET", discussion, undefined, viewer)).value, [
    { ...first, resolved: true },
    reply,
  ]);
  await restart();
  await call("GET", discussion, undefined, viewer, 401);
  await call("DELETE", link);
});

test("private publishing keys, role scope, workspace isolation and revocation", async (t) => {
  assert.throws(() => config({ HOST: "0.0.0.0" }));
  assert.throws(() => config({ PUBLIC_ORIGIN: "http://invalid.test" }));
  assert.throws(() => config({ PUBLIC_ORIGIN: "https://test.invalid" }));
  const accounts = [
    { actor: "alice", workspace: "x", role: "owner", key: randomId() },
    { actor: "bob", workspace: "x", role: "publisher", key: randomId() },
    { actor: "cara", workspace: "y", role: "owner", key: randomId() },
  ];
  const { call, post } = await setup(
    t,
    { PUBLIC_ORIGIN: "https://studio.invalid" },
    accounts,
  );
  await call("POST", upload, publication, {}, 401);
  await call("POST", session, { key: "invalid" }, {}, 401);
  const headers = [];
  for (const { key } of accounts) {
    const login = await call("POST", session, { key });
    assert.match(login.headers["set-cookie"][0], /SameSite=Strict;.*Secure/);
    headers.push({ cookie: login.cookie });
  }
  const [owner, staff, foreign] = headers;
  const { id, link } = await post(publication, owner);
  await post(publication, staff);
  assert.equal((await call("GET", shares, undefined, owner)).value.length, 2);
  assert.equal((await call("GET", shares, undefined, staff)).value.length, 1);
  assert.equal((await call("GET", shares, undefined, foreign)).value.length, 0);
  const {
    value: { id: comment },
  } = await call("POST", link + "/comments", {
    time: 0,
    body: "Hello",
    author: "Visitor",
  });
  for (const h of [foreign, staff]) {
    await call("GET", upload + "/" + id, undefined, h, 404);
    await call(
      "PATCH",
      link + "/comments/" + comment,
      { resolved: true },
      h,
      404,
    );
    await call("DELETE", link, undefined, h, 404);
  }
  await call("GET", "/api/audit", undefined, staff, 403);
  const audit = (await call("GET", "/api/audit", undefined, owner)).value;
  assert(audit.every((event) => event.workspace === "x"));
  assert(!JSON.stringify(audit).includes(id));
  await call("DELETE", session, undefined, owner);
  await call("GET", shares, undefined, owner, 401);
});

test("oversize, malformed container, storage reserve and quota", async (t) => {
  const { call, patch } = await setup(t, { QUOTA_BYTES: "700" });
  const {
    value: { id },
  } = await call("POST", upload, publication);
  await call("POST", upload, publication, {}, 507);
  await patch(id, 0, Buffer.alloc(4194305), {}, 413);
  await patch(id, 0, Buffer.alloc(webm.length + 1), {}, 400);
  await patch(id, 0, Buffer.alloc(webm.length));
  await call("POST", upload + "/" + id + "/complete", {}, {}, 415);
  await call("DELETE", upload + "/" + id);
  assert.deepEqual((await call("GET", shares)).value, []);
  const full = await setup(t, {
    RESERVE_BYTES: String(Number.MAX_SAFE_INTEGER),
  });
  await full.call("POST", upload, publication, {}, 507);
});

test("Postgres config does not silently choose SQLite or insecure remote connections", () => {
  assert.throws(() => config({ POSTGRES_URL: "  " }));
  assert.throws(() =>
    pgOptions("postgres://example.org/example?sslmode=disable"),
  );
  assert.throws(() =>
    pgOptions("postgres://example.org/example?sslmode=require"),
  );
  assert.equal(
    pgOptions("postgres://example.org/example").ssl.rejectUnauthorized,
    true,
  );
});

test("connection lost midway through a chunk never advances the cursor", async (t) => {
  const { call, server, patch } = await setup(t);
  const {
    value: { id },
  } = await call("POST", upload, publication);
  const path = upload + "/" + id;
  await patch(id, 0, webm.subarray(0, 100));
  const received = once(server, "request");
  const client = request({
    host: "127.0.0.1",
    port: server.address().port,
    method: "PATCH",
    path,
    headers: {
      "x-ownvero": "1",
      "upload-offset": "100",
      "content-type": "application/octet-stream",
      "content-length": webm.length - 100,
    },
  });
  client.on("error", (err) => assert.equal(err.code, "ECONNRESET"));
  client.write(webm.subarray(100, 180));
  const [incoming] = await received;
  const aborted = once(incoming, "aborted");
  client.destroy();
  await aborted;
  assert.equal((await call("GET", path)).value.offset, 100);
  await patch(id, 100, webm.subarray(100));
  const {
    value: { token },
  } = await call("POST", path + "/complete", {});
  assert.deepEqual(
    (await call("GET", shares + "/" + token + "/media")).value,
    webm,
  );
});

async function awaitPublication(call, path, headers, state) {
  for (let i = 0; i < 200; i++) {
    const { value } = await call(
      "GET",
      path + "/publication",
      undefined,
      headers,
    );
    if (value.state === state) return value;
    await delay(50);
  }
  assert.fail("Timed out waiting for " + state);
}

test("Durable publication is explicit, isolated, cancellable and resumes only with the original publishing grant", async (t) => {
  const accounts = [
    { actor: "editor", workspace: "room", role: "publisher", key: randomId() },
    { actor: "other", workspace: "room", role: "publisher", key: randomId() },
    { actor: "boss", workspace: "other", role: "owner", key: randomId() },
    { actor: "manager", workspace: "room", role: "owner", key: randomId() },
    { actor: "viewer", workspace: "room", role: "reviewer", key: randomId() },
  ];
  const { call, patch, restart, data } = await setup(
    t,
    { PUBLICATION_WORKER: "0" },
    accounts,
  );
  const login = async (i) => ({
    cookie: (await call("POST", session, { key: accounts[i].key })).cookie,
  });
  const editor = await login(0);
  const owner = await login(3);
  assert.equal(
    (await call("GET", session, undefined, editor)).value.backgroundPublishing,
    false,
  );
  assert.equal(
    (await call("GET", session)).value.backgroundPublishing,
    undefined,
  );
  const details = { ...publication, audience: "team" };
  const prepare = async () => {
    const {
      value: { id },
    } = await call("POST", upload, details, editor);
    const url = upload + "/" + id;
    await call(
      "POST",
      url + "/complete",
      {},
      { ...editor, prefer: "respond-async" },
      409,
    );
    await patch(id, 0, webm, editor);
    const unqueued = (
      await call("GET", url + "/publication", undefined, editor)
    ).value;
    assert.equal(unqueued.state, "staged");
    return url;
  };
  const queue = async (url, user, status = 202) =>
    call(
      "POST",
      url + "/complete",
      {},
      { ...user, prefer: "respond-async" },
      status,
    );
  const unlisted = await prepare();
  const cancelled = await prepare();
  const removed = await prepare();
  const authorized = await prepare();
  for (const [index, code] of [
    [1, 404],
    [2, 404],
    [4, 403],
  ]) {
    const denied = await login(index);
    await queue(removed, denied, code);
    await call("GET", removed + "/publication", undefined, denied, code);
  }
  await queue(cancelled, editor);
  await call("DELETE", cancelled, undefined, editor);
  await queue(removed, editor);
  const queued = await queue(authorized, owner);
  assert.equal(queued.headers.location, authorized + "/publication");
  assert.equal(queued.headers["preference-applied"], "respond-async");
  assert.equal(queued.value.state, "queued");
  assert.deepEqual((await queue(authorized, editor)).value, queued.value);
  assert.deepEqual((await call("GET", shares, undefined, owner)).value, []);
  accounts[0].key = randomId();
  writeFileSync(join(data, "keys"), JSON.stringify(accounts));
  await restart({ PUBLICATION_WORKER: "1" });
  const refreshed = await login(0);
  assert.equal(
    (await call("GET", session, undefined, refreshed)).value
      .backgroundPublishing,
    true,
  );
  await call("GET", cancelled + "/publication", undefined, refreshed, 404);
  const done = await awaitPublication(call, authorized, refreshed, "published");
  assert.equal(
    (await queue(authorized, refreshed, 200)).value.token,
    done.token,
  );
  const failed = await awaitPublication(call, removed, refreshed, "failed");
  assert.equal(failed.reason, "authorization");
  assert.equal(
    (await call("GET", unlisted + "/publication", undefined, refreshed)).value
      .state,
    "staged",
  );
  assert.equal(
    (await call("GET", shares, undefined, refreshed)).value.length,
    1,
  );
  await queue(removed, refreshed);
  const retried = await awaitPublication(call, removed, refreshed, "published");
  assert.notEqual(done.token, retried.token);
  const media = shares + "/" + retried.token + "/media";
  await call("GET", media, undefined, {}, 403);
  assert.deepEqual(
    (await call("GET", media, undefined, refreshed)).value,
    webm,
  );
  const history = (await call("GET", "/api/audit", undefined, await login(3)))
    .value;
  assert.equal(
    history.filter(({ event }) => event === "share.published").length,
    2,
  );
  assert.equal(
    history.filter(({ event }) => event === "publication.failed").length,
    1,
  );
});

test("Invalid media in the publication queue stays private and reports a terminal failure", async (t) => {
  const { call, patch } = await setup(t);
  const {
    value: { id },
  } = await call("POST", upload, publication);
  await patch(id, 0, Buffer.alloc(webm.length));
  const path = upload + "/" + id;
  await call("POST", path + "/complete", {}, { prefer: "respond-async" }, 202);
  assert.equal(
    (await awaitPublication(call, path, {}, "failed")).reason,
    "media",
  );
  assert.deepEqual((await call("GET", shares)).value, []);
  await call("DELETE", path);
});

const sumHeader = (bytes) => ({
  "upload-checksum":
    "sha256 " + createHash("sha256").update(bytes).digest("base64"),
});

test("Checksums fail closed at receipt and before publication after a restart", async (t) => {
  const { call, patch, data, restart } = await setup(t);
  const {
    value: { id },
  } = await call("POST", upload, publication);
  const path = upload + "/" + id;
  const prefix = webm.subarray(0, 100);
  await patch(id, 0, prefix, sumHeader(webm), 400);
  await patch(id, 0, prefix, { "upload-checksum": "md5 invalid" }, 400);
  assert.equal((await call("GET", path)).value.offset, 0);
  await patch(id, 0, prefix, sumHeader(prefix));
  await restart();
  await patch(
    id,
    prefix.length,
    webm.subarray(prefix.length),
    sumHeader(webm.subarray(prefix.length)),
  );
  // Preserve the WebM container and exact length but change one data byte.
  const changed = Buffer.from(webm);
  changed[changed.length - 1] ^= 1;
  writeFileSync(join(data, "media", id + ".bin"), changed);
  const res = await call("POST", path + "/complete", {}, {}, 409);
  assert.match(res.value.error, /Staged bytes changed/);
  assert.deepEqual((await call("GET", shares)).value, []);
  await call("DELETE", path);
});

test("Logout while a PATCH body is in flight leaves the cursor unchanged", async (t) => {
  const key = randomId();
  const { call, server } = await setup(t, { PUBLISH_KEY: key });
  const headers = { cookie: (await call("POST", session, { key })).cookie };
  const {
    value: { id },
  } = await call("POST", upload, publication, headers);
  const path = upload + "/" + id;
  const arrived = once(server, "request");
  const client = request({
    host: "127.0.0.1",
    port: server.address().port,
    method: "PATCH",
    path,
    headers: {
      ...headers,
      "x-ownvero": "1",
      "upload-offset": 0,
      "content-type": "application/octet-stream",
      "content-length": webm.length,
    },
  });
  const response = once(client, "response");
  client.write(webm.subarray(0, 100));
  await arrived;
  await call("DELETE", session, undefined, headers);
  client.end(webm.subarray(100));
  const [res] = await response;
  res.resume();
  assert.equal(res.statusCode, 401);
  const next = { cookie: (await call("POST", session, { key })).cookie };
  assert.equal((await call("GET", path, undefined, next)).value.offset, 0);
});

test("Six simultaneous team uploads enforce workspace quotas and return each actor's exact bytes", async (t) => {
  const size = 1024 * 1024;
  const accounts = Array.from({ length: 6 }, (_, i) => ({
    workspace: "team" + (i % 2),
    actor: "editor" + i,
    role: "publisher",
    key: randomId(),
  }));
  const { call, patch } = await setup(
    t,
    { QUOTA_BYTES: String(3 * size) },
    accounts,
  );
  const headers = await Promise.all(
    accounts.map(async ({ key }) => ({
      cookie: (await call("POST", session, { key })).cookie,
    })),
  );
  const start = performance.now();
  const recordings = await Promise.all(
    headers.map(async (user, i) => {
      const padding = Buffer.alloc(size - mp4.length, i);
      padding.writeUInt32BE(padding.length);
      padding.write("free", 4);
      const file = Buffer.concat([mp4, padding]);
      const info = {
        ...publication,
        title: "Recording " + i,
        mime: "video/mp4",
        size,
        audience: "team",
      };
      const {
        value: { id },
      } = await call("POST", upload, info, user);
      await patch(id, 0, file, { ...user, ...sumHeader(file) });
      const {
        value: { token },
      } = await call("POST", upload + "/" + id + "/complete", {}, user);
      return { token, file };
    }),
  );
  const elapsed = performance.now() - start;
  await Promise.all(
    recordings.map(async ({ token, file }, i) => {
      const media = shares + "/" + token + "/media";
      assert.deepEqual(
        (await call("GET", media, undefined, headers[i])).value,
        file,
      );
      await call(
        "GET",
        media,
        undefined,
        headers[(i + 1) % headers.length],
        404,
      );
      await call("POST", upload, publication, headers[i], 507);
      const owned = (await call("GET", shares, undefined, headers[i])).value;
      assert.deepEqual(
        owned.map((row) => row.token),
        [token],
      );
    }),
  );
  t.diagnostic(
    JSON.stringify({
      publishers: accounts.length,
      workspaces: 2,
      uploadBytes: accounts.length * size,
      stageAndPublishMs: Math.round(elapsed),
    }),
  );
});

test("Successful logins preserve the shared failed-attempt budget and rotate stale sessions", async (t) => {
  const key = randomId();
  const { call } = await setup(t, { PUBLISH_KEY: key });
  for (let i = 0; i < 12; i++) await call("POST", session, { key });
  const first = { cookie: (await call("POST", session, { key })).cookie };
  const second = {
    cookie: (await call("POST", session, { key }, first)).cookie,
  };
  await call("GET", shares, undefined, first, 401);
  await call("GET", shares, undefined, second);
  for (let i = 0; i < 12; i++)
    await call("POST", session, { key: randomId() }, {}, 401);
  await call("POST", session, { key: randomId() }, {}, 429);
  await call("POST", session, { key }, {}, 429);
});
