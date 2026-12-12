import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, writeFile, rm, readFile } from "node:fs/promises";
import { config, randomId } from "../server/auth.mjs";
import { start } from "../server/index.mjs";
import { connect, pgOptions } from "../server/database.mjs";

test("review extensions preserve published data, isolate workspaces and enforce private access", async (t) => {
  const data = await mkdtemp(join(tmpdir(), "ownvero-review-"));
  const accounts = [
    { workspace: "one", actor: "owner", key: randomId(), role: "owner" },
    { workspace: "one", actor: "member", key: randomId(), role: "publisher" },
    { workspace: "two", actor: "manager", key: randomId(), role: "owner" },
  ];
  const file = join(data, "accounts");
  await writeFile(file, JSON.stringify(accounts));
  const options = config({ DATA_DIR: data, PORT: "0", WORKSPACES_FILE: file });
  let drop;
  if (process.env.OWNVERO_TEST_POSTGRES) {
    const { default: pg } = await import("postgres");
    const url = new URL(process.env.OWNVERO_TEST_POSTGRES);
    const admin = pg(pgOptions(url));
    const name = "ownvero_review_" + randomId().toLowerCase();
    try {
      await admin`CREATE DATABASE ${admin(name)}`;
    } catch (e) {
      await admin.end();
      throw e;
    }
    drop = async () => {
      try {
        await admin`DROP DATABASE ${admin(name)}`;
      } finally {
        await admin.end();
      }
    };
    url.pathname = "/" + name;
    options.postgres = url.href;
  }
  let server;
  async function stop() {
    const done = once(server, "close");
    server.close();
    await done;
    await server.closedDatabase;
  }
  t.after(async () => {
    if (server?.listening) await stop();
    await drop?.();
    await rm(data, { recursive: true, force: true });
  });
  const media = await readFile(
    new URL("./native-fixture.mp4", import.meta.url),
  );
  // Prepare a v1 catalogue without any extension tables.
  const db = await connect(options);
  const legacy = randomId();
  await db
    .query(
      "INSERT INTO uploads (id,workspace,actor,token,size,mime,title,duration,ttl,download,cues,touched) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
    )
    .run(
      randomId(),
      "one",
      "owner",
      legacy,
      media.length,
      "video/mp4",
      "Already published",
      2,
      0,
      0,
      "[]",
      Date.now(),
    );
  await db.close();
  server = await start(options);
  async function call(
    method,
    path,
    body,
    cookie = "",
    expected = 200,
    extraHeaders = {},
  ) {
    const raw = Buffer.isBuffer(body);
    const response = await fetch(
      "http://127.0.0.1:" + server.address().port + "/api/" + path,
      {
        method,
        headers: {
          cookie,
          "X-Ownvero": "1",
          "Content-Type": raw ? "application/octet-stream" : "application/json",
          ...(raw ? { "Upload-Offset": "0" } : {}),
          ...extraHeaders,
        },
        body: raw ? body : JSON.stringify(body),
      },
    );
    assert.ok(
      [expected].flat().includes(response.status),
      path + " returned " + response.status + " expected " + expected,
    );
    const payload = response.headers
      .get("content-type")
      .startsWith("application/json")
      ? await response.json()
      : Buffer.from(await response.arrayBuffer());
    return {
      status: response.status,
      payload,
      cookie: response.headers.get("set-cookie")?.split(";")[0],
    };
  }
  const login = async (i) =>
    (await call("POST", "session", { key: accounts[i].key })).cookie;
  let owner = await login(0);
  const member = await login(1),
    foreign = await login(2);
  const old = (await call("GET", "shares/" + legacy)).payload;
  assert.equal(old.title, "Already published");
  assert.equal(old.revision, 0);
  assert.equal(old.decision, null);
  assert.equal(old.canManage, false);
  const password = randomId();
  const original = {
    title: "Draft",
    size: media.length,
    mime: "video/mp4",
    duration: 2,
    download: false,
    cues: [],
    password,
  };
  const seed = {
    ...original,
    requestReview: "Can we publish?",
    chapters: [{ time: 0, title: "Intro", detail: "Keep this private" }],
  };
  const key = { "Idempotency-Key": randomId() };
  await call(
    "POST",
    "uploads",
    { ...seed, chapters: [{ time: 3, title: "Bad time" }] },
    owner,
    400,
  );
  await call("POST", "uploads", { ...seed, requestReview: " " }, owner, 400);
  const {
    payload: { id },
  } = await call("POST", "uploads", seed, owner, 200, key);
  assert.equal(
    (await call("POST", "uploads", seed, owner, 200, key)).payload.id,
    id,
  );
  await call(
    "POST",
    "uploads",
    { ...seed, requestReview: "Different question" },
    owner,
    409,
    key,
  );
  await call("POST", "uploads", original, owner, 409, key);
  await call("PATCH", "uploads/" + id, media, owner);
  const {
    payload: { token },
  } = await call("POST", "uploads/" + id + "/complete", {}, owner);
  const base = "shares/" + token;
  const seeded = (await call("GET", "shares", undefined, owner)).payload.find(
    (v) => v.token === token,
  );
  assert.deepEqual(seeded.chapters, [{ time: 0, title: "Intro" }]);
  assert.equal(seeded.decision.state, "open");
  assert.equal(seeded.decision.requested, seeded.published);
  assert.equal(seeded.decision.number, 1);
  const update = {
    title: "New title",
    description: "Read the note",
    download: true,
    allowComments: false,
    chapters: [
      { time: 0, title: "Intro" },
      { time: 1, title: "Next" },
    ],
    revision: 0,
  };
  await call("PATCH", base, update, "", 401);
  await call("PATCH", base, update, member, 404);
  await call("PATCH", base, update, foreign, 404);
  await call(
    "PATCH",
    base,
    { ...update, chapters: [{ time: 2, title: "Outside" }] },
    owner,
    400,
  );
  await call(
    "PATCH",
    base,
    { ...update, chapters: update.chapters.slice().reverse() },
    owner,
    400,
  );
  await call(
    "PATCH",
    base,
    { ...update, chapters: Array(81).fill(update.chapters[0]) },
    owner,
    400,
  );
  await call("POST", base + "/reaction", { reaction: "love" }, "", 401);
  const { payload: updated } = await call("PATCH", base, update, owner);
  assert.equal(updated.revision, 1);
  assert.equal(updated.decision.prompt, seed.requestReview);
  assert.equal(updated.locked, true);
  await call("PATCH", base, update, owner, 409);
  await call("GET", base, undefined, owner, 401);
  const { cookie: grant } = await call("POST", base + "/unlock", { password });
  const { payload: view } = await call("GET", base, undefined, grant);
  assert.equal(view.title, update.title);
  assert.deepEqual(view.chapters, update.chapters);
  assert.equal(view.allowComments, false);
  assert.equal(view.canManage, false);
  assert.equal(view.activity, undefined);
  assert.equal(
    (await call("GET", base, undefined, owner + "; " + grant)).payload
      .canManage,
    true,
  );
  assert.equal(
    (await call("GET", base, undefined, member + "; " + grant)).payload
      .canManage,
    false,
  );
  assert.deepEqual(
    (await call("GET", base + "/media?download=1", undefined, grant)).payload,
    media,
  );
  const comment = { author: "Reviewer", body: "Thank you", time: 1 };
  await call("POST", base + "/comments", comment, grant, 403);
  await call(
    "PATCH",
    base,
    { ...update, download: false, allowComments: true, revision: 1 },
    owner,
  );
  await call("GET", base + "/media?download=1", undefined, grant, 403);
  const mark = { x: 0.22, y: 0.72 };
  const { payload: root } = await call(
    "POST",
    base + "/comments",
    { ...comment, mark },
    grant,
  );
  assert.deepEqual(root.mark, mark);
  for (const bad of [
    { ...mark, x: 1.1 },
    { ...mark, y: -0.5 },
    { x: "0", y: 1 },
    true,
  ]) {
    await call(
      "POST",
      base + "/comments",
      { ...comment, mark: bad },
      grant,
      400,
    );
  }
  await call(
    "POST",
    base + "/comments",
    { ...comment, mark, parent: root.id },
    grant,
    400,
  );
  assert.deepEqual(
    (
      await call(
        "PATCH",
        base + "/comments/" + root.id,
        { resolved: true },
        owner + "; " + grant,
      )
    ).payload.mark,
    mark,
  );
  await call(
    "PATCH",
    base + "/comments/" + root.id,
    { resolved: false },
    owner + "; " + grant,
  );
  const reading = (
    await call("GET", base + "/comments?review=1", undefined, grant)
  ).payload;
  assert.equal(reading.review.revision, 2);
  assert.deepEqual(reading.comments[0].mark, mark);
  assert.deepEqual(
    (await call("GET", base + "/comments", undefined, grant)).payload,
    reading.comments,
  );
  const decision = {
    number: 1,
    revision: 2,
    author: "Jo",
    state: "changes",
    note: "Please clarify the last step",
    time: 1.2,
  };
  const responses = base + "/decision";
  await call("POST", responses, decision, "", 401);
  await call("POST", responses, { ...decision, note: " " }, grant, 400);
  await call("POST", responses, { ...decision, time: 2.1 }, grant, 400);
  await call("POST", responses, { ...decision, author: " " }, grant, 400);
  await call("POST", responses, { ...decision, state: "open" }, grant, 400);
  await call("POST", responses, { ...decision, revision: 1 }, grant, 409);
  const contenders = await Promise.all([
    call("POST", responses, decision, grant, [200, 409]),
    call("POST", responses, decision, grant, [200, 409]),
  ]);
  assert.deepEqual(contenders.map((r) => r.status).sort(), [200, 409]);
  const first = contenders.find((r) => r.status === 200).payload;
  assert.equal(first.decision.state, "changes");
  assert.equal(first.decision.author, decision.author);
  assert.equal(first.decision.note, decision.note);
  assert.equal(first.revision, 3);
  await call(
    "POST",
    responses,
    { ...decision, state: "approved", revision: 3 },
    grant,
    409,
  );
  assert.equal(
    (await call("POST", "uploads", seed, owner, 200, key)).payload.id,
    id,
  );
  await call("GET", responses, undefined, grant, 401);
  await call("GET", responses, undefined, member, 404);
  await call("GET", responses, undefined, foreign, 404);
  assert.deepEqual(
    (await call("GET", responses, undefined, owner)).payload,
    [],
  );
  await call(
    "PATCH",
    base,
    { ...update, requestReview: null, revision: 3 },
    owner,
    409,
  );
  const second = (
    await call(
      "PATCH",
      base,
      { ...update, requestReview: "Ready now?", revision: 3 },
      owner,
    )
  ).payload;
  assert.equal(second.decision.number, 2);
  assert.equal(second.decision.state, "open");
  assert.equal(second.decision.author, undefined);
  assert.deepEqual((await call("GET", responses, undefined, owner)).payload, [
    first.decision,
  ]);
  await call("POST", responses, { ...decision, revision: 4 }, grant, 409);
  const cancel = (
    await call(
      "PATCH",
      base,
      { ...update, revision: 4, requestReview: null },
      owner,
    )
  ).payload;
  assert.equal(cancel.decision.state, "cancelled");
  await call(
    "POST",
    responses,
    { ...decision, number: 2, revision: 5 },
    grant,
    409,
  );
  await call(
    "PATCH",
    base,
    { ...update, revision: 5, requestReview: "Final check" },
    owner,
  );
  const approved = (
    await call(
      "POST",
      responses,
      {
        ...decision,
        number: 3,
        revision: 6,
        state: "approved",
        note: undefined,
      },
      grant,
    )
  ).payload;
  assert.equal(approved.decision.state, "approved");
  assert.equal(approved.decision.note, "");
  assert.equal(approved.decision.time, decision.time);
  assert.equal(approved.revision, 7);
  await call("POST", base + "/comments", comment, grant, 403);
  assert.equal(
    (await call("GET", responses, undefined, owner)).payload.length,
    2,
  );
  await call("POST", base + "/reaction", { reaction: "invalid" }, grant, 400);
  const { cookie: feedback } = await call(
    "POST",
    base + "/reaction",
    { reaction: "love" },
    grant,
  );
  const guest = grant + "; " + feedback;
  await call("POST", base + "/reaction", { reaction: "helpful" }, guest);
  await call("POST", base + "/reaction", { reaction: "helpful" }, guest);
  const report = async () =>
    (await call("GET", "shares", undefined, owner)).payload.find(
      (link) => link.token === token,
    );
  assert.deepEqual((await report()).activity, {
    comments: 1,
    open: 1,
    helpful: 1,
    love: 0,
    idea: 0,
  });
  assert.deepEqual(
    (await call("GET", "shares", undefined, foreign)).payload,
    [],
  );
  assert.equal(
    (await call("GET", base, undefined, guest)).payload.reaction,
    "helpful",
  );
  assert.equal(
    (await call("GET", base, undefined, grant)).payload.reaction,
    null,
  );
  await stop();
  server = await start(options);
  owner = await login(0);
  await call("GET", base, undefined, guest, 401);
  const { cookie: fresh } = await call("POST", base + "/unlock", { password });
  const returning = fresh + "; " + feedback;
  assert.equal(
    (await call("GET", base, undefined, returning)).payload.reaction,
    "helpful",
  );
  assert.equal((await report()).revision, 7);
  assert.equal((await report()).decision.state, "approved");
  assert.deepEqual((await call("GET", responses, undefined, owner)).payload, [
    cancel.decision,
    first.decision,
  ]);
  assert.deepEqual(
    (await call("GET", base + "/comments", undefined, returning)).payload[0]
      .mark,
    mark,
  );
  await call("POST", base + "/reaction", { reaction: null }, returning);
  assert.equal((await report()).activity.helpful, 0);
  await call("POST", base + "/reaction", { reaction: "idea" }, returning);
  await call("DELETE", base, undefined, owner);
  await call("POST", base + "/reaction", { reaction: "idea" }, returning, 404);
  await stop();
  const check = await connect(options);
  try {
    for (const sql of [
      "SELECT count(*) AS total FROM review_seed",
      "SELECT count(*) AS total FROM review_marks",
      "SELECT count(*) AS total FROM review_archive",
      "SELECT count(*) AS total FROM review_settings",
      "SELECT count(*) AS total FROM review_reactions",
    ]) {
      assert.equal((await check.query(sql).get()).total, 0);
    }
    assert.equal(
      (await check.query("SELECT title FROM uploads WHERE token=?").get(legacy))
        .title,
      "Already published",
    );
  } finally {
    await check.close();
  }
});
