import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import {
  utimesSync,
  createReadStream,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { config, randomId } from "../server/auth.mjs";
import { start } from "../server/index.mjs";
import { localTranscription } from "../server/transcription.mjs";
import { options } from "../scripts/whisper-models.mjs";
import {
  catalog,
  fileFor,
  downloadModel,
  listModels,
  ModelError,
  verifiedModel,
} from "../server/whisperModels.mjs";

// Every unit case serves bytes from loopback. No case reaches the network.
const payload = Buffer.from("fake ggml weights for a unit test\n".repeat(4096));
const sha = (b) => createHash("sha256").update(b).digest("hex");
const fake = {
  tiny: { bytes: payload.length, sha256: sha(payload), multilingual: true },
  "tiny.en": {
    bytes: payload.length,
    sha256: sha(Buffer.alloc(payload.length)),
    multilingual: false,
  },
};

async function serve(t, handler) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return "http://127.0.0.1:" + server.address().port + "/";
}
function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), "ownvero-models-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "models");
}
const leftovers = (dir) =>
  existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".part")) : [];

test("The allow-list pins six GGML models with sizes and SHA-256 digests", () => {
  assert.deepEqual(Object.keys(catalog), [
    "tiny",
    "tiny.en",
    "base",
    "base.en",
    "small",
    "small.en",
  ]);
  for (const [name, entry] of Object.entries(catalog)) {
    assert.match(entry.sha256, /^[0-9a-f]{64}$/);
    assert.ok(Number.isSafeInteger(entry.bytes) && entry.bytes > 7e7);
    assert.equal(entry.multilingual, !name.endsWith(".en"));
  }
  assert.ok(Object.isFrozen(catalog));
});

test("A verified download is streamed to a private temporary file and atomically published", async (t) => {
  const paths = [];
  const base = await serve(t, (req, res) => {
    paths.push(req.url);
    if (req.url === "/ggml-tiny.bin") {
      res.writeHead(302, { Location: "/mirror/ggml-tiny.bin" });
      return res.end();
    }
    res.writeHead(200, { "Content-Length": payload.length });
    // Send in pieces to exercise progress reporting.
    res.write(payload.subarray(0, 1000));
    res.end(payload.subarray(1000));
  });
  const dir = folder(t);
  const seen = [];
  const path = await downloadModel({
    name: "tiny",
    dir,
    base,
    list: fake,
    progress: (received, total) => seen.push([received, total]),
  });
  assert.equal(path, fileFor(dir, "tiny"));
  assert.deepEqual(readFileSync(path), payload);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.deepEqual(paths, ["/ggml-tiny.bin", "/mirror/ggml-tiny.bin"]);
  assert.deepEqual(seen[0], [0, payload.length]);
  assert.deepEqual(seen.at(-1), [payload.length, payload.length]);
  assert.deepEqual(leftovers(dir), []);
  assert.deepEqual(
    (await listModels(dir, fake)).map((m) => [m.name, m.installed]),
    [
      ["tiny", true],
      ["tiny.en", false],
    ],
  );
  // An installed model is reused without another request.
  await downloadModel({ name: "tiny", dir, base, list: fake });
  assert.equal(paths.length, 2);
  // Replacing the bytes invalidates the model until it verifies again.
  const tampered = Buffer.from(payload);
  tampered[0] ^= 1;
  // Overwrite in place with no delay, then put the old timestamps back: only
  // the change time can show the file was rewritten.
  const before = statSync(path, { bigint: true });
  writeFileSync(path, tampered);
  const ns = before.mtimeNs;
  try {
    // GNU touch restores the exact nanosecond time.
    execFileSync("touch", [
      "-m",
      "-d",
      "@" + ns / 1000000000n + "." + String(ns % 1000000000n).padStart(9, "0"),
      path,
    ]);
  } catch {
    utimesSync(path, before.atime, before.mtime);
  }
  assert.equal(await verifiedModel(dir, "tiny", fake), null);
  assert.equal((await listModels(dir, fake))[0].installed, false);
  await assert.rejects(
    downloadModel({ name: "tiny", dir, base, list: fake }),
    /already exists/,
  );
  assert.deepEqual(readFileSync(path), tampered);
  assert.deepEqual(leftovers(dir), []);
});

test("Digest, size, scheme and name mismatches leave nothing installed", async (t) => {
  let mode = "digest";
  const base = await serve(t, (req, res) => {
    if (mode === "digest") {
      res.writeHead(200, { "Content-Length": payload.length });
      return res.end(payload); // tiny.en expects zeros
    }
    if (mode === "declared") {
      res.writeHead(200, { "Content-Length": payload.length + 1 });
      return res.end(Buffer.concat([payload, Buffer.from("x")]));
    }
    if (mode === "chunked") {
      res.writeHead(200);
      res.write(payload);
      return res.end("more");
    }
    if (mode === "short") {
      res.writeHead(200);
      return res.end(payload.subarray(1));
    }
    if (mode === "missing") {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(302, { Location: "http://example.invalid/ggml-tiny.bin" });
    res.end();
  });
  const dir = folder(t);
  const attempt = (name) => downloadModel({ name, dir, base, list: fake });
  await assert.rejects(attempt("tiny.en"), (e) => {
    assert.ok(e instanceof ModelError);
    assert.match(e.message, /SHA-256/);
    return true;
  });
  for (const [value, message] of [
    ["declared", /unexpected size/],
    ["chunked", /unexpected size/],
    ["short", /SHA-256/],
    ["missing", /status 404/],
    ["insecure", /HTTPS/],
  ]) {
    mode = value;
    await assert.rejects(attempt("tiny"), message);
    assert.equal(existsSync(fileFor(dir, "tiny")), false);
    assert.deepEqual(leftovers(dir), []);
  }
  for (const name of ["../tiny", "large", "tiny.bin", "constructor", ""])
    await assert.rejects(attempt(name), /listed model/);
  await assert.rejects(
    downloadModel({ name: "tiny", dir, base: "ftp://127.0.0.1/", list: fake }),
    /HTTPS/,
  );
  await assert.rejects(
    downloadModel({
      name: "tiny",
      dir,
      base: "http://192.0.2.1/",
      list: fake,
    }),
    /HTTPS/,
  );
});

test("Cancelling a download removes the partial file", async (t) => {
  const base = await serve(t, (req, res) => {
    res.writeHead(200, { "Content-Length": payload.length });
    res.write(payload.subarray(0, 4096)); // then stall
  });
  const dir = folder(t);
  const controller = new AbortController();
  let received = 0;
  const job = downloadModel({
    name: "tiny",
    dir,
    base,
    list: fake,
    signal: controller.signal,
    progress: (n) => (received = n),
  });
  for (let i = 0; i < 200 && !received; i++) await delay(10);
  assert.equal(received, 4096);
  assert.equal(leftovers(dir).length, 1);
  controller.abort();
  await assert.rejects(job, { name: "AbortError" });
  assert.deepEqual(leftovers(dir), []);
  assert.equal(existsSync(fileFor(dir, "tiny")), false);
});

// The real catalogue is exercised through the server against a loopback mirror
// that cannot produce the pinned bytes, so installation must be refused.
async function launch(t, mirror) {
  const dir = mkdtempSync(join(tmpdir(), "ownvero-models-server-"));
  const key = randomId();
  const prevDir = process.env.OWNVERO_WHISPER_DIR;
  process.env.OWNVERO_WHISPER_DIR = join(dir, "data", "models");
  const saved = process.env.OWNVERO_WHISPER_MODEL_BASE;
  process.env.OWNVERO_WHISPER_MODEL_BASE = mirror;
  let server;
  try {
    server = await start(
      config({ PORT: "0", PUBLISH_KEY: key, DATA_DIR: join(dir, "data") }),
    );
  } finally {
    if (prevDir === undefined) delete process.env.OWNVERO_WHISPER_DIR;
    else process.env.OWNVERO_WHISPER_DIR = prevDir;
    if (saved === undefined) delete process.env.OWNVERO_WHISPER_MODEL_BASE;
    else process.env.OWNVERO_WHISPER_MODEL_BASE = saved;
  }
  t.after(async () => {
    if (server.listening) {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    }
    await server.closedDatabase;
    rmSync(dir, { recursive: true, force: true });
  });
  const base = "http://127.0.0.1:" + server.address().port;
  const path = base + "/api/transcription/models";
  const call = (method, body, headers = {}) =>
    fetch(path, {
      method,
      headers: {
        "X-Ownvero": "1",
        Origin: base,
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      body: body && JSON.stringify(body),
    });
  assert.equal((await call("GET")).status, 401);
  assert.equal((await call("POST", { name: "tiny.en" })).status, 401);
  const auth = await fetch(base + "/api/session", {
    method: "POST",
    headers: {
      "X-Ownvero": "1",
      "Content-Type": "application/json",
      Origin: base,
    },
    body: JSON.stringify({ key }),
  });
  const cookie = auth.headers.get("set-cookie").split(";")[0];
  return {
    server,
    models: join(dir, "data", "models"),
    call: (method, body, headers) => call(method, body, { cookie, ...headers }),
  };
}
async function settle(call) {
  for (let i = 0; i < 1500; i++) {
    const { job } = await (await call("GET")).json();
    if (job.state !== "downloading") return job;
    await delay(10);
  }
  assert.fail("Model job did not finish.");
}

test("Studio installs only allow-listed models from the loopback origin and refuses bad bytes", async (t) => {
  let stall = false;
  const requests = [];
  const mirror = await serve(t, (req, res) => {
    requests.push(req.url);
    if (stall) {
      res.writeHead(200, { "Content-Length": catalog["tiny.en"].bytes });
      return res.write(Buffer.alloc(1024));
    }
    res.writeHead(200, { "Content-Length": 1024 });
    res.end(Buffer.alloc(1024));
  });
  const { call, models } = await launch(t, mirror);
  const list = await (await call("GET")).json();
  assert.equal(list.job, null);
  assert.deepEqual(
    list.models.map((m) => [m.name, m.installed]),
    Object.keys(catalog).map((name) => [name, false]),
  );
  for (const name of ["../tiny", "large-v3", "/etc/passwd", 1])
    assert.equal((await call("POST", { name })).status, 400);
  assert.equal(
    (await call("POST", { name: "tiny.en" }, { Origin: "https://example.org" }))
      .status,
    403,
  );
  assert.equal(
    (await call("POST", { name: "tiny.en" }, { "X-Ownvero": "" })).status,
    403,
  );
  assert.equal(
    (
      await call(
        "POST",
        { name: "tiny.en" },
        { "X-Forwarded-For": "127.0.0.1" },
      )
    ).status,
    403,
  );
  assert.equal(requests.length, 0);
  const started = await call("POST", { name: "tiny.en" });
  assert.equal(started.status, 202);
  assert.equal((await started.json()).job.state, "downloading");
  const failed = await settle(call);
  assert.equal(failed.state, "failed");
  assert.match(failed.error, /unexpected size/);
  assert.equal(existsSync(fileFor(models, "tiny.en")), false);
  assert.deepEqual(leftovers(models), []);
  stall = true;
  assert.equal((await call("POST", { name: "tiny.en" })).status, 202);
  assert.equal((await call("POST", { name: "tiny" })).status, 409);
  for (let i = 0; i < 200 && !leftovers(models).length; i++) await delay(10);
  assert.equal((await call("DELETE")).status, 200);
  const cancelled = await settle(call);
  assert.equal(cancelled.state, "cancelled");
  for (let i = 0; i < 200 && leftovers(models).length; i++) await delay(10);
  assert.deepEqual(leftovers(models), []);
  assert.deepEqual(requests, ["/ggml-tiny.en.bin", "/ggml-tiny.en.bin"]);
});

test("Closing the server stops a running download and removes its partial file", async (t) => {
  const mirror = await serve(t, (req, res) => {
    res.writeHead(200, { "Content-Length": catalog["tiny.en"].bytes });
    res.write(Buffer.alloc(4096)); // then stall
  });
  const { call, models, server } = await launch(t, mirror);
  assert.equal((await call("POST", { name: "tiny.en" })).status, 202);
  for (let i = 0; i < 300 && !leftovers(models).length; i++) await delay(10);
  assert.equal(leftovers(models).length, 1);
  server.close();
  server.closeAllConnections();
  for (let i = 0; i < 200 && leftovers(models).length; i++) await delay(10);
  assert.deepEqual(leftovers(models), []);
});

test("A mirror redirect cannot change ports, even on loopback", async (t) => {
  let reached = false;
  const remote = await serve(t, (req, res) => {
    reached = true;
    res.end(payload);
  });
  const base = await serve(t, (req, res) => {
    res.writeHead(302, { Location: remote });
    res.end();
  });
  await assert.rejects(
    downloadModel({ name: "tiny", dir: folder(t), base, list: fake }),
    /destination/,
  );
  assert.equal(reached, false);
});

test("Only the direct local owner can manage the host catalogue", async (t) => {
  const env = {
    OWNVERO_WHISPER_DIR: folder(t),
    OWNVERO_WHISPER_DOWNLOADS: "0",
  };
  const owner = () => ({ role: "owner", workspace: "A" });
  const opts = { host: "127.0.0.1", keys: new Map([["one", owner()]]) };
  const req = {
    method: "GET",
    socket: { localAddress: "127.0.0.1", remoteAddress: "127.0.0.1" },
  };
  const api = localTranscription(opts, env).models;
  assert.equal((await api(req, null, owner)).downloads, false);
  await assert.rejects(api({ ...req, method: "POST" }, null, owner), {
    status: 403,
  });
  await assert.rejects(
    api(req, null, () => ({ role: "publisher" })),
    { status: 403 },
  );
  await assert.rejects(
    api(
      { ...req, socket: { ...req.socket, remoteAddress: "10.0.0.1" } },
      null,
      owner,
    ),
    { status: 403 },
  );
  await assert.rejects(
    localTranscription(
      { ...opts, publicOrigin: new URL("https://example.org") },
      env,
    ).models(req, null, owner),
    { status: 403 },
  );
  opts.keys.set("two", { ...owner(), workspace: "B" });
  await assert.rejects(localTranscription(opts, env).models(req, null, owner), {
    status: 403,
  });
});
test("The CLI uses the same absolute model directory and strict model names as Studio", (t) => {
  const dir = folder(t);
  assert.equal(options(["list"], { OWNVERO_WHISPER_DIR: dir }).dir, dir);
  assert.equal(options(["path", "tiny.en", "--dir", dir], {}).name, "tiny.en");
  assert.throws(() => options(["install", "../bad"]), /Choose/);
  assert.throws(() => options(["install", "tiny", "extra"]), /node scripts/);
});
if (process.env.TEST_MODEL?.endsWith("ggml-tiny.en.bin")) {
  test("Studio streams genuine pinned tiny.en from a loopback mirror and makes it available offline", async (t) => {
    const mirror = await serve(t, (req, res) => {
      assert.equal(req.url, "/ggml-tiny.en.bin");
      res.writeHead(200, { "Content-Length": catalog["tiny.en"].bytes });
      createReadStream(process.env.TEST_MODEL).pipe(res);
    });
    const { call, models } = await launch(t, mirror);
    assert.equal((await call("POST", { name: "tiny.en" })).status, 202);
    const job = await settle(call);
    assert.equal(job.state, "installed", job.error);
    assert.equal(
      await verifiedModel(models, "tiny.en"),
      fileFor(models, "tiny.en"),
    );
    assert.deepEqual(leftovers(models), []);
  });
}

if (process.env.TEST_MODEL?.endsWith("ggml-tiny.en.bin")) {
  test("A configured custom path stays selectable alongside installed models in the default catalogue", async (t) => {
    const dir = folder(t);
    const { installModel } = await import("../server/whisperModels.mjs");
    await installModel(dir, "tiny.en", process.env.TEST_MODEL);
    const { dirname } = await import("node:path");
    const svc = localTranscription(
      { host: "127.0.0.1", data: dirname(dir) },
      {
        OWNVERO_WHISPER_CLI: process.execPath,
        OWNVERO_WHISPER_MODEL: process.env.TEST_MODEL,
      },
    );
    const req = {
      method: "GET",
      socket: { localAddress: "127.0.0.1", remoteAddress: "127.0.0.1" },
    };
    assert.deepEqual(await svc(req), {
      available: true,
      language: "auto",
      models: [
        { id: "configured", language: "auto" },
        { id: "tiny.en", language: "en" },
      ],
    });
    for (const headers of [{}, { "x-ownvero-model": "configured" }]) {
      await assert.rejects(svc({ ...req, method: "POST", headers }), {
        status: 403,
        message: "Use the local Studio origin.",
      });
    }
  });
}
