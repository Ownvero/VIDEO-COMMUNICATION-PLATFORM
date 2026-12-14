import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, writeFile, rm, readFile } from "node:fs/promises";
import { config, randomId } from "../server/auth.mjs";
import { start } from "../server/index.mjs";

test("public, workspace and unlisted links separate discovery, media, embeds and engagement", async (t) => {
  const data = await mkdtemp(join(tmpdir(), "ownvero-access-"));
  const members = [
    ["one", "owner"],
    ["one", "publisher"],
    ["two", "owner"],
    ["one", "reviewer"],
  ].map(([workspace, role]) => ({
    workspace,
    role,
    actor: role,
    key: randomId(),
  }));
  const file = join(data, "keys");
  await writeFile(file, JSON.stringify(members));
  const options = config({ DATA_DIR: data, PORT: "0", WORKSPACES_FILE: file });
  let server = await start(options);
  async function stop() {
    const closed = once(server, "close");
    server.close();
    await closed;
    await server.closedDatabase;
  }
  t.after(async () => {
    if (server.listening) await stop();
    await rm(data, { recursive: true, force: true });
  });
  async function request(
    path,
    cookie = "",
    method = "GET",
    body,
    status = 200,
    headers = {},
  ) {
    const bytes = Buffer.isBuffer(body);
    const response = await fetch(
      "http://127.0.0.1:" + server.address().port + path,
      {
        method,
        headers: {
          cookie,
          "X-Ownvero": "1",
          "Content-Type": bytes
            ? "application/octet-stream"
            : "application/json",
          ...headers,
        },
        body: bytes ? body : JSON.stringify(body),
      },
    );
    const payload = response.headers
      .get("content-type")
      ?.startsWith("application/json")
      ? await response.json()
      : await response.text();
    assert.equal(
      response.status,
      status,
      method + " " + path + " " + JSON.stringify(payload).slice(0, 100),
    );
    return { payload, headers: response.headers };
  }
  const login = async (i) =>
    (await request("/api/session", "", "POST", { key: members[i].key })).headers
      .get("set-cookie")
      .split(";")[0];
  const [owner, member, other, reviewer] = await Promise.all(
    [0, 1, 2, 3].map(login),
  );
  const bytes = await readFile(
    new URL("./native-fixture.mp4", import.meta.url),
  );
  const meta = {
    title: "Quarterly demo",
    mime: "video/mp4",
    size: bytes.length,
    duration: 2,
    download: false,
    cues: [{ start: 0, end: 1, text: "Hello" }],
  };
  for (const invalid of [
    { audience: "members" },
    { audience: "public", password: "12345678" },
    { audience: "team", password: "12345678" },
  ])
    await request("/api/uploads", owner, "POST", { ...meta, ...invalid }, 400);
  async function publish(audience) {
    const headers = { "Idempotency-Key": randomId() };
    const create = (value, status = 200) =>
      request(
        "/api/uploads",
        owner,
        "POST",
        { ...meta, audience: value },
        status,
        headers,
      );
    const { id } = (await create(audience)).payload;
    assert.equal((await create(audience)).payload.id, id);
    await create(audience === "team" ? "public" : "team", 409);
    await request("/api/uploads/" + id, owner, "PATCH", bytes, 200, {
      "Upload-Offset": "0",
    });
    return (
      await request("/api/uploads/" + id + "/complete", owner, "POST", {})
    ).payload.token;
  }
  const team = await publish("team"),
    listed = await publish("public"),
    privateLink = await publish();
  const catalogue = async (scope, actor) =>
    (await request("/api/library/" + scope, actor)).payload.items.map(
      (v) => v.token,
    );
  assert.deepEqual(await catalogue("public"), [listed]);
  assert.deepEqual(await catalogue("team", member), [team]);
  assert.deepEqual(await catalogue("team", other), []);
  await request("/api/library/team", "", "GET", undefined, 401);
  await request("/api/library/public?offset=-1", "", "GET", undefined, 400);
  const restricted = "/api/shares/" + team;
  assert.deepEqual(await catalogue("team", reviewer), [team]);
  assert.equal((await request(restricted, reviewer)).payload.canManage, false);
  const note = (
    await request(restricted + "/comments", reviewer, "POST", {
      time: 0,
      author: "Lee",
      body: "Reviewing",
    })
  ).payload;
  for (const path of [
    "/api/shares",
    "/api/transcription",
    "/api/audit",
    restricted + "/decision",
  ])
    await request(path, reviewer, "GET", undefined, 403);
  await request("/api/uploads", reviewer, "POST", meta, 403);
  await request(restricted, reviewer, "PATCH", {}, 403);
  await request(restricted, reviewer, "DELETE", undefined, 403);
  await request(
    restricted + "/comments/" + note.id,
    reviewer,
    "PATCH",
    { resolved: true },
    403,
  );
  for (const [actor, status] of [
    ["", 403],
    [other, 404],
  ]) {
    for (const path of ["", "/media", "/captions", "/comments"])
      await request(restricted + path, actor, "GET", undefined, status);
    for (const path of [
      "/comments",
      "/reaction",
      "/unlock",
      "/event",
      "/decision",
    ])
      await request(restricted + path, actor, "POST", {}, status);
  }
  for (const token of [team, privateLink])
    await request("/embed/" + token, owner, "GET", undefined, 404);
  assert.equal((await request(restricted, member)).payload.canManage, false);
  await request(restricted + "/media", member, "GET", undefined, 206, {
    Range: "bytes=0-7",
  });
  await request(
    restricted + "/media?download=1",
    member,
    "GET",
    undefined,
    403,
  );
  await request(restricted + "/comments", member, "POST", {
    time: 1,
    author: "Jamie",
    body: "Internal",
  });
  const edit = {
    revision: 0,
    title: "Demo </title><script>bad()</script>",
    description: "Preview",
    allowComments: true,
    download: false,
    chapters: [],
    brand: "Studio & Co",
  };
  await request(restricted, member, "PATCH", edit, 404);
  await request(
    restricted,
    owner,
    "PATCH",
    { ...edit, audience: "public" },
    400,
  );
  const path = "/api/shares/" + listed;
  for (const url of [
    "javascript:alert(1)",
    "https://a:b@host/",
    "http://host/",
    "//host/",
  ])
    await request(
      path,
      owner,
      "PATCH",
      { ...edit, action: { label: "Buy", url } },
      400,
    );
  const action = { label: "Register", url: "https://example.org/register" };
  await request(path, owner, "PATCH", { ...edit, action });
  await request(path, owner, "PATCH", {
    ...edit,
    brand: undefined,
    revision: 1,
  });
  const link = (await request(path)).payload;
  assert.deepEqual(link.action, action);
  assert.equal(link.brand, edit.brand);
  const frame = await request("/embed/" + listed);
  assert.doesNotMatch(frame.payload, /<script>/);
  assert.match(frame.payload, /Studio &amp; Co/);
  assert.match(frame.payload, /<track kind="captions"/);
  assert.match(
    frame.headers.get("content-security-policy"),
    /default-src 'none'/,
  );
  assert.match(
    frame.headers.get("content-security-policy"),
    /frame-ancestors \*/,
  );
  assert.equal(frame.headers.has("x-frame-options"), false);
  assert.equal((await request(path)).headers.get("x-frame-options"), "DENY");
  assert.match(
    (await request(path + "/captions")).payload,
    /WEBVTT[\s\S]*Hello/,
  );
  for (const event of ["play", "finish", "click"])
    await request(path + "/event", "", "POST", { event });
  await request(path + "/event", "", "POST", { event: "arbitrary" }, 400);
  assert.equal((await request(path)).payload.playback, undefined);
  assert.deepEqual((await request("/api/shares", member)).payload, []);
  const report = async (actor) =>
    (await request("/api/shares", actor)).payload.find(
      (r) => r.token === listed,
    );
  assert.deepEqual((await report(owner)).playback, {
    plays: 1,
    finishes: 1,
    clicks: 1,
  });
  await stop();
  server = await start({ ...options, views: false });
  const fresh = await login(0);
  assert.equal(
    (await request(path + "/event", "", "POST", { event: "play" })).payload
      .counted,
    false,
  );
  assert.equal((await report(fresh)).playback, null);
  assert.equal((await request(path)).payload.countViews, false);
  await request(restricted, member, "GET", undefined, 403);
  await request(path, fresh, "DELETE");
  assert.deepEqual(await catalogue("public"), []);
  await request("/embed/" + listed, "", "GET", undefined, 404);
  // Rotate the reviewer key, remove a publisher, and downgrade the original
  // uploader while keeping their actor name and key. Re-read the actual file.
  const oldReviewer = await login(3);
  const removed = await login(1);
  await stop();
  const oldKey = members[3].key;
  members[3].key = randomId();
  members[0].role = "reviewer";
  await writeFile(file, JSON.stringify([members[0], members[2], members[3]]));
  server = await start(
    config({ DATA_DIR: data, PORT: "0", WORKSPACES_FILE: file }),
  );
  for (const cookie of [oldReviewer, removed, fresh]) {
    assert.equal(
      (await request("/api/session", cookie)).payload.authorized,
      false,
    );
    await request(restricted + "/media", cookie, "GET", undefined, 403);
  }
  for (const key of [oldKey, members[1].key])
    await request("/api/session", "", "POST", { key }, 401);
  const downgraded = await login(0);
  assert.equal(
    (await request(restricted, downgraded)).payload.canManage,
    false,
  );
  await request(restricted, downgraded, "DELETE", undefined, 403);
  await request(restricted, downgraded, "PATCH", edit, 403);
  const current = await login(3);
  assert.deepEqual(await catalogue("team", current), [team]);
  await request("/api/session", current, "DELETE");
  await request(restricted + "/media", current, "GET", undefined, 403);
});
