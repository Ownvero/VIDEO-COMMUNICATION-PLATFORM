import test from "node:test";
import { createHash, randomBytes } from "node:crypto";
import { backup, restore, DirectoryStorage } from "../tools/snapshot.mjs";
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
  { workspace: "team", actor: "owner", role: "owner", key: "c".repeat(40) },
  {
    workspace: "team",
    actor: "reviewer",
    role: "reviewer",
    key: "d".repeat(40),
  },
  { workspace: "second", actor: "ana", role: "owner", key: "e".repeat(40) },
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
    async (path, method = "GET", body, offset, headers) => {
      const binary = Buffer.isBuffer(body);
      const r = await fetch(base() + path, {
        method,
        headers: {
          "X-Ownvero": "1",
          Cookie: cookies[name],
          "Staging-Owner": name === "other" ? "second/ana" : "team/" + name,
          ...headers,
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
    cookies.owner = await login(accounts[2].key);
    cookies.reviewer = await login(accounts[3].key);
    cookies.other = await login(accounts[4].key);
  };
  await signIn();
  return {
    data,
    ana: client("ana"),
    ben: client("ben"),
    owner: client("owner"),
    reviewer: client("reviewer"),
    other: client("other"),
    restart: async (beforeStart) => {
      await stop();
      const directory = await beforeStart?.();
      server = await start(
        directory ? { ...options, data: directory } : options,
      );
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
  const { ana, data, restart } = await setup(t, { QUOTA_BYTES: "550" });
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
  await restart();
  assert.equal((await ana("/api/staging/" + old.id)).status, 404);
});

const create = { mime: "video/webm" };
const source = {
  size: webm.length,
  title: "Take",
  duration: 0.3,
  download: false,
  ...create,
  source: { skip: 0, head: "", digest: digest(webm) },
};

test("Staging binds workspace, actor and account even for owners and retries", async (t) => {
  const { ana, ben, other, owner, reviewer } = await setup(t);
  const request = { "Idempotency-Key": "from-reloaded-browser" };
  const mismatched = { "Staging-Owner": "team/ben" };
  const start = (send, body = create, headers = request) =>
    send("/api/staging", "POST", body, undefined, headers);
  assert.equal((await start(ana, create, mismatched)).status, 403);
  // A normal upload can also be a fallback for an interrupted recording.
  assert.equal(
    (await ana("/api/uploads", "POST", source, undefined, mismatched)).status,
    403,
  );
  assert.equal((await ana("/api/uploads", "POST", source)).status, 200);
  assert.equal((await start(ana, create, { "Staging-Owner": "" })).status, 403);
  assert.equal((await start(reviewer)).status, 403);
  const begin = await Promise.all([start(ana), start(ana)]);
  assert.deepEqual(begin[0].body, begin[1].body);
  const { id } = begin[0].body;
  assert.ok(id);
  assert.notEqual((await start(ben)).body.id, id);
  assert.notEqual((await start(other)).body.id, id);
  assert.equal((await start(ana, { mime: "audio/webm" })).status, 409);
  const path = "/api/staging/" + id;
  assert.equal((await ana(path, "PATCH", webm, 0, mismatched)).status, 403);
  for (const client of [other, owner, ben]) {
    assert.equal((await client(path)).status, 404);
    assert.equal((await client(path, "PATCH", webm, 0)).status, 404);
    assert.equal(
      (
        await client(path + "/seal", "POST", {
          size: webm.length,
          digest: digest(webm),
        })
      ).status,
      404,
    );
    assert.equal((await client(path + "/publish", "POST", source)).status, 404);
    assert.equal((await client(path, "DELETE")).status, 404);
  }
  assert.equal(
    (await ana(path, "PATCH", webm, 0, { "Upload-Checksum": "sha256 wrong" }))
      .status,
    400,
  );
  assert.equal((await ana(path)).body.offset, 0);
  assert.equal(
    (
      await ana(path, "PATCH", webm, 0, {
        "Upload-Checksum":
          "sha256 " + createHash("sha256").update(webm).digest("base64"),
      })
    ).status,
    200,
  );
  assert.equal((await start(ana)).body.offset, webm.length);
});

test("Concurrent fragments and normal declarations share a single quota without double charging adoption", async (t) => {
  const { ana, ben, other } = await setup(t, {
    QUOTA_BYTES: String(webm.length),
  });
  const stage = async (client) =>
    "/api/staging/" + (await client("/api/staging", "POST", create)).body.id;
  const first = await stage(ana),
    second = await stage(ben),
    third = await stage(other);
  const result = await Promise.all([
    ana(first, "PATCH", webm, 0),
    ben(second, "PATCH", webm, 0),
    other(third, "PATCH", webm, 0),
  ]);
  assert.deepEqual(
    result
      .slice(0, 2)
      .map((r) => r.status)
      .sort(),
    [200, 507],
  );
  assert.equal(result[2].status, 200);
  assert.equal((await ana("/api/uploads", "POST", source)).status, 507);
  const [client, path] =
    result[0].status === 200 ? [ana, first] : [ben, second];
  assert.equal(
    (
      await client(path + "/seal", "POST", {
        size: webm.length,
        digest: digest(webm),
      })
    ).status,
    200,
  );
  const adopted = await client(path + "/publish", "POST", source);
  assert.equal(adopted.status, 200);
  assert.equal(adopted.body.offset, webm.length);
  assert.equal(
    (await client("/api/uploads/" + adopted.body.id + "/complete", "POST", {}))
      .status,
    200,
  );
});

test("Offline encrypted backup restores the committed cursor and finalization survives an interrupted copy", async (t) => {
  const { ana, restart, data } = await setup(t);
  const { id } = (await ana("/api/staging", "POST", create)).body;
  const path = "/api/staging/" + id;
  assert.equal(
    (await ana(path, "PATCH", webm.subarray(0, 100), 0)).status,
    200,
  );
  const dest = join(data, "restored");
  await restart(async () => {
    const storage = new DirectoryStorage(join(data, "backup"));
    const key = randomBytes(32).toString("hex");
    const saved = await backup(storage, key, data);
    assert.equal(saved.files, 2);
    await restore(storage, key, saved.id, dest);
    // Unacknowledged tail from a crash, plus an unpublished partial copy.
    writeFileSync(join(dest, "media", id + ".staging"), Buffer.alloc(500, 55), {
      flag: "a",
    });
    writeFileSync(join(dest, "media", id + ".bin"), webm.subarray(0, 10));
    return dest;
  });
  assert.deepEqual(readdirSync(join(dest, "media")), [id + ".staging"]);
  assert.equal((await ana(path)).body.offset, 100);
  const writes = await Promise.all([
    ana(path, "PATCH", webm.subarray(100), 100),
    ana(path, "PATCH", webm.subarray(100), 100),
  ]);
  assert.deepEqual(writes.map((r) => r.status).sort(), [200, 409]);
  assert.equal(
    (
      await ana(path + "/seal", "POST", {
        size: webm.length,
        digest: digest(webm),
      })
    ).status,
    200,
  );
  const { body: upload } = await ana(path + "/publish", "POST", {
    ...source,
    audience: "team",
  });
  const url = "/api/uploads/" + upload.id;
  const ack = await ana(url + "/complete", "POST", {}, undefined, {
    Prefer: "respond-async",
  });
  assert.equal(ack.status, 202);
  let status;
  for (let n = 0; n < 100; n++) {
    status = (await ana(url + "/publication")).body;
    if (status.state === "published") break;
    await new Promise((ok) => setTimeout(ok, 20));
  }
  assert.equal(status.state, "published");
  assert.deepEqual(
    (await ana("/api/shares/" + status.token + "/media")).body,
    webm,
  );
});

test("Sealing and publication each reject changed bytes including a replaced prefix", async (t) => {
  const { ana, data } = await setup(t);
  const { id } = (await ana("/api/staging", "POST", create)).body;
  const path = "/api/staging/" + id;
  await ana(path, "PATCH", webm, 0);
  const seal = { size: webm.length, digest: digest(webm) };
  assert.equal((await ana(path + "/seal", "POST", seal)).status, 200);
  assert.equal((await ana(path + "/seal", "POST", seal)).status, 200);
  const staged = join(data, "media", id + ".staging");
  const changed = Buffer.from(webm);
  changed[0] ^= 1;
  writeFileSync(staged, changed);
  const repaired = {
    ...source,
    source: {
      ...source.source,
      skip: 1,
      head: webm.subarray(0, 1).toString("base64"),
    },
  };
  assert.equal((await ana(path + "/publish", "POST", repaired)).status, 409);
  assert.equal((await ana("/api/uploads/" + id)).status, 404);
  assert.deepEqual(readdirSync(join(data, "media")), [id + ".staging"]);
  writeFileSync(staged, webm);
  assert.equal((await ana(path + "/publish", "POST", repaired)).status, 200);
  assert.equal(
    (await ana(path + "/publish", "POST", { ...repaired, title: "Changed" }))
      .status,
    409,
  );
  const changedTail = Buffer.from(webm);
  changedTail[changedTail.length - 1] ^= 1;
  writeFileSync(join(data, "media", id + ".bin"), changedTail);
  assert.equal(
    (await ana("/api/uploads/" + id + "/complete", "POST", {})).status,
    409,
  );
  assert.deepEqual((await ana("/api/shares")).body, []);
});

test("Digest and adoption span unaligned journal and 4 MiB hash boundaries", async (t) => {
  const { ana, data } = await setup(t);
  const { id } = (await ana("/api/staging", "POST", create)).body;
  const path = "/api/staging/" + id;
  const block = 4 * 1024 * 1024;
  const bytes = Buffer.concat([webm, Buffer.alloc(block, 99)]);
  const calculate = (data) =>
    createHash("sha256")
      .update(createHash("sha256").update(data.subarray(0, block)).digest())
      .update(createHash("sha256").update(data.subarray(block)).digest())
      .digest("hex");
  const boundary = block - 50;
  assert.equal(
    (await ana(path, "PATCH", bytes.subarray(0, boundary), 0)).status,
    200,
  );
  assert.equal(
    (await ana(path, "PATCH", bytes.subarray(boundary), boundary)).status,
    200,
  );
  assert.equal(
    (
      await ana(path + "/seal", "POST", {
        size: bytes.length,
        digest: calculate(bytes),
      })
    ).status,
    200,
  );
  const { head, skip } = finalContainer();
  const expected = Buffer.concat([head, bytes.subarray(skip)]);
  const request = {
    ...source,
    size: expected.length,
    source: {
      skip,
      head: head.toString("base64"),
      digest: calculate(expected),
    },
  };
  assert.equal((await ana(path + "/publish", "POST", request)).status, 200);
  assert.deepEqual(readFileSync(join(data, "media", id + ".bin")), expected);
});
