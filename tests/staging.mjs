import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { start } from "../server/index.mjs";
import { config } from "../server/auth.mjs";
import { BlockDigest } from "../server/media.mjs";

const webm = readFileSync(new URL("server-colours.webm", import.meta.url));
const digest = (bytes) => new BlockDigest().update(bytes).digest();
const accounts = [
  { workspace: "team", actor: "ana", role: "publisher", key: "a".repeat(40) },
  { workspace: "team", actor: "ben", role: "publisher", key: "b".repeat(40) },
];

async function setup(t, env = {}) {
  const data = mkdtempSync(join(tmpdir(), "ownvero-staging-"));
  const keys = join(data, "keys");
  writeFileSync(keys, JSON.stringify(accounts));
  const options = config({
    ...env,
    PORT: "0",
    DATA_DIR: data,
    WORKSPACES_FILE: keys,
  });
  let server = await start(options);
  const stop = async () => {
    const closed = once(server, "close");
    server.close();
    await closed;
    await server.closedDatabase;
  };
  t.after(async () => {
    if (server.listening) await stop();
    rmSync(data, { recursive: true, force: true });
  });
  const base = () => "http://127.0.0.1:" + server.address().port;
  const login = async (key) => {
    const r = await fetch(base() + "/api/session", {
      method: "POST",
      headers: { "X-Ownvero": "1", "Content-Type": "application/json" },
      body: JSON.stringify({ key }),
    });
    assert.equal(r.status, 200);
    return r.headers.get("set-cookie").split(";")[0];
  };
  const cookies = {};
  const client =
    (name) =>
    async (path, method = "GET", body, offset) => {
      const binary = Buffer.isBuffer(body);
      const r = await fetch(base() + path, {
        method,
        headers: {
          "X-Ownvero": "1",
          Cookie: cookies[name],
          "Content-Type": binary
            ? "application/octet-stream"
            : "application/json",
          ...(offset !== undefined ? { "Upload-Offset": String(offset) } : {}),
        },
        body: binary ? body : body && JSON.stringify(body),
      });
      const raw = Buffer.from(await r.arrayBuffer());
      const json = r.headers
        .get("content-type")
        ?.startsWith("application/json");
      return { status: r.status, body: json ? JSON.parse(raw) : raw, raw };
    };
  // Sessions are held in memory and end with each restart.
  const signIn = async () => {
    cookies.ana = await login(accounts[0].key);
    cookies.ben = await login(accounts[1].key);
  };
  await signIn();
  return {
    data,
    ana: client("ana"),
    ben: client("ben"),
    restart: async () => {
      await stop();
      server = await start(options);
      await signIn();
    },
  };
}

// The final recorder container replaces a short header, as when the client
// adds a duration. Here an empty Void element follows the Segment header
// and the 8-byte Segment size grows by two. The tail is the staged journal.
function finalContainer() {
  const skip = 48;
  const head = Buffer.concat([
    webm.subarray(0, skip),
    Buffer.from([0xec, 0x80]),
  ]);
  head.writeUInt16BE(head.readUInt16BE(46) + 2, 46);
  return { head, skip, file: Buffer.concat([head, webm.subarray(skip)]) };
}

test("Staged fragments stay private until an explicit publication", async (t) => {
  const { ana, ben, data, restart } = await setup(t);
  assert.equal(
    (await ana("/api/staging", "POST", { mime: "text/html" })).status,
    415,
  );
  const { id, offset } = (
    await ana("/api/staging", "POST", { mime: "video/webm;codecs=vp8" })
  ).body;
  assert.equal(offset, 0);
  // Other publishers cannot see or change it. Staged bytes are never served.
  assert.equal((await ben("/api/staging/" + id)).status, 404);
  assert.equal(
    (await ben("/api/staging/" + id, "PATCH", webm.subarray(0, 10), 0)).status,
    404,
  );
  assert.equal((await ana("/api/shares/" + id + "/media")).status, 404);
  assert.equal((await ana("/api/shares/" + id)).status, 404);

  const half = 300;
  assert.equal(
    (await ana("/api/staging/" + id, "PATCH", webm.subarray(0, half), 0)).body
      .offset,
    half,
  );
  assert.equal(
    (await ana("/api/staging/" + id, "PATCH", webm.subarray(0, 10), 0)).status,
    409,
  );
  await restart();
  assert.equal((await ana("/api/staging/" + id)).body.offset, half);
  await ana("/api/staging/" + id, "PATCH", webm.subarray(half), half);
  assert.equal(
    (
      await ana("/api/staging/" + id + "/seal", "POST", {
        size: webm.length,
        digest: digest(Buffer.concat([webm.subarray(1), Buffer.alloc(1)])),
      })
    ).status,
    409,
  );
  const sealed = await ana("/api/staging/" + id + "/seal", "POST", {
    size: webm.length,
    digest: digest(webm),
  });
  assert.deepEqual(sealed.body, { id, offset: webm.length, sealed: true });
  assert.equal(
    (await ana("/api/staging/" + id, "PATCH", webm.subarray(0, 1), webm.length))
      .status,
    409,
  );
  assert.equal(
    readFileSync(join(data, "media", id + ".staging")).equals(webm),
    true,
  );
  assert.equal((await ana("/api/shares")).body.length, 0);

  const { head, skip, file } = finalContainer();
  const publication = {
    title: "Live take",
    duration: 0.3,
    mime: "video/webm",
    size: file.length,
    download: true,
    cues: [],
  };
  const wrong = await ana("/api/staging/" + id + "/publish", "POST", {
    ...publication,
    source: { skip, head: head.toString("base64"), digest: digest(webm) },
  });
  assert.equal(wrong.status, 409);
  const request = {
    ...publication,
    source: { skip, head: head.toString("base64"), digest: digest(file) },
  };
  assert.equal(
    (await ben("/api/staging/" + id + "/publish", "POST", request)).status,
    404,
  );
  const upload = (await ana("/api/staging/" + id + "/publish", "POST", request))
    .body;
  assert.equal(upload.offset, file.length);
  // The staged copy is gone. A retried request returns the same upload.
  assert.equal((await ana("/api/staging/" + id)).status, 404);
  assert.deepEqual(
    (await ana("/api/staging/" + id + "/publish", "POST", request)).body,
    upload,
  );
  assert.ok(!readdirSync(join(data, "media")).includes(id + ".staging"));
  // Publishing still requires completion of the ordinary upload.
  assert.equal((await ana("/api/shares")).body.length, 0);
  const share = (
    await ana("/api/uploads/" + upload.id + "/complete", "POST", {})
  ).body;
  assert.ok(
    (await ana("/api/shares/" + share.token + "/media")).body.equals(file),
  );
});

test("Discarding or abandoning a take deletes its staged bytes", async (t) => {
  const { ana, data } = await setup(t, { QUOTA_BYTES: "550" });
  const { id } = (await ana("/api/staging", "POST", { mime: "video/webm" }))
    .body;
  await ana("/api/staging/" + id, "PATCH", webm.subarray(0, 500), 0);
  assert.equal(
    (await ana("/api/staging/" + id, "PATCH", webm.subarray(500), 500)).status,
    507,
  );
  assert.ok(readdirSync(join(data, "media")).includes(id + ".staging"));
  assert.deepEqual((await ana("/api/staging/" + id, "DELETE")).body, {
    deleted: true,
  });
  assert.equal((await ana("/api/staging/" + id)).status, 404);
  assert.deepEqual(readdirSync(join(data, "media")), []);

  const old = (await ana("/api/staging", "POST", { mime: "video/webm" })).body;
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(data, "catalog.sqlite"));
  db.prepare("UPDATE staging SET touched=0 WHERE id=?").run(old.id);
  db.close();
  const { Store } = await import("../server/store.mjs");
  const store = new Store(
    config({ PORT: "0", DATA_DIR: data, QUOTA_BYTES: "550" }),
  );
  await store.open();
  await store.sweep();
  await store.db.close();
  assert.equal((await ana("/api/staging/" + old.id)).status, 404);
});
