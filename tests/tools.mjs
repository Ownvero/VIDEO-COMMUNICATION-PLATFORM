import test from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Ownvero } from "../tools/sdk.mjs";
import { handler, registry } from "../tools/mcp.mjs";
import { copyWithCut } from "../tools/project.mjs";
import { start } from "../server/index.mjs";
import { config } from "../server/auth.mjs";
import { project } from "../src/model.ts";

const path = fileURLToPath(new URL("server-colours.mp4", import.meta.url));
const bytes = await readFile(path);
const media = new Blob([bytes], { type: "video/mp4" });
const metadata = {
  duration: 0.3,
  title: "Colours",
  cues: [
    { start: 0, end: 0.1, text: "Opening" },
    { start: 0.2, end: 0.3, text: "Closing" },
  ],
};
const rpc = (method, params = {}) => ({
  id: 1,
  jsonrpc: "2.0",
  method,
  params: {
    _meta: {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": {},
    },
    ...params,
  },
});
const call = (name, args = {}) => rpc("tools/call", { name, arguments: args });
const text = (response) => response.result.content[0].text;
const cli = async (env, ...args) =>
  (
    await promisify(execFile)(
      process.execPath,
      ["tools/ownvero.mjs", ...args],
      { env },
    )
  ).stdout;
async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), "ownvero-tools-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  return dir;
}
async function services(t) {
  const dir = await temporary(t);
  const key = randomBytes(32).toString("hex");
  const server = await start(
    config({ PORT: "0", PUBLISH_KEY: key, DATA_DIR: dir }),
  );
  t.after(async () => {
    const done = once(server, "close");
    server.close();
    await done;
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  return {
    api: new Ownvero(origin),
    env: { OWNVERO_URL: origin, OWNVERO_KEY: key },
    dir,
  };
}

test("SDK restricts credentials to the configured origin and rejects unscoped IDs", () => {
  for (const url of [
    "http://untrusted.test",
    "https://example.test/path",
    "https://example.test@other.test",
    "file:///tmp",
  ])
    assert.throws(() => new Ownvero(url));
  assert.throws(() => new Ownvero().get("../shares"));
});

test("SDK sessions, password-protected review and revocation use the local server", async (t) => {
  const { api, env } = await services(t);
  const password = randomBytes(16).toString("hex");
  await assert.rejects(api.list(), { status: 401 });
  await api.login(env.OWNVERO_KEY);
  const upload = await api.stage(media, { ...metadata, password });
  const { token } = await api.complete(upload.id);
  assert.equal((await api.complete(upload.id)).token, token);
  assert.equal((await api.list()).length, 1);
  await assert.rejects(api.get(token), { status: 401 });
  await api.unlock(token, password);
  assert.equal((await api.get(token)).title, metadata.title);
  await assert.rejects(api.download(token), { status: 403 });
  const comment = await api.comment(token, {
    author: "Reviewer",
    body: "Retake?",
    time: 0,
  });
  await api.resolve(token, comment.id, true);
  assert.equal((await api.comments(token))[0].resolved, true);
  await api.revoke(token);
  await assert.rejects(api.get(token), { status: 404 });
  await api.logout();
  assert.equal((await api.session()).authorized, false);
});

test("Interrupt after one chunk, retry from committed offset and separate different content", async (t) => {
  const { api, env } = await services(t);
  await api.login(env.OWNVERO_KEY);
  const data = new Blob([new Uint8Array(4 * 1024 * 1024 + 200)], {
    type: "video/mp4",
  });
  const controller = new AbortController();
  let first;
  const job = "retry";
  await assert.rejects(
    api.stage(data, metadata, {
      job,
      signal: controller.signal,
      onProgress: (info) => {
        first = info;
        controller.abort();
      },
    }),
    { name: "AbortError" },
  );
  assert.equal((await api.status(first.id)).offset, 4194304);
  const progress = [];
  const retried = await api.stage(data, metadata, {
    job,
    onProgress: (info) => progress.push(info.offset),
  });
  assert.equal(retried.id, first.id);
  assert.deepEqual(progress, [data.size]);
  const different = new Blob(["X", data.slice(1)], { type: data.type });
  const next = await api.stage(different, metadata, { job });
  assert.notEqual(next.id, first.id);
  for (const id of [first.id, next.id]) await api.cancel(id);
  await api.logout();
});

test("CLI requires upload and publication consent. MCP can finalise only one preselected upload", async (t) => {
  const { api, env } = await services(t);
  await assert.rejects(
    cli(env, "publish", path, "--duration", "0.3"),
    /confirm-publish/,
  );
  await assert.rejects(
    cli(env, "stage", path, "--duration", "0.3"),
    /confirm-upload/,
  );
  const { id } = JSON.parse(
    await cli(env, "stage", path, "--duration", "0.3", "--confirm-upload"),
  );
  const grant = handler(
    registry(
      { ...env, OWNVERO_SCOPES: "publish", OWNVERO_APPROVED_UPLOAD: id },
      api,
    ),
  );
  assert.equal(
    (await grant(call("publish_approved", { id: "different" }))).error.code,
    -32602,
  );
  const notification = call("publish_approved");
  delete notification.id;
  assert.equal(await grant(notification), undefined);
  assert.deepEqual(JSON.parse(await cli(env, "list")), []);
  const { url } = JSON.parse(text(await grant(call("publish_approved"))));
  assert.equal(new URL(url).origin, env.OWNVERO_URL);
  const token = url.split("/").at(-1);
  assert.equal(JSON.parse(await cli(env, "list"))[0].token, token);
  await assert.rejects(cli(env, "revoke", token), /confirm-revoke/);
  await cli(env, "revoke", token, "--confirm-revoke");
  assert.deepEqual(JSON.parse(await cli(env, "list")), []);
  await api.logout();
});

test("MCP modern and handshake clients, catalogue privacy, scoped transcripts and malformed calls", async (t) => {
  const { api, env } = await services(t);
  await api.login(env.OWNVERO_KEY);
  const { token } = await api.complete((await api.stage(media, metadata)).id);
  const none = handler(registry({}, api));
  assert.equal(
    (await none(rpc("server/discover"))).result.resultType,
    "complete",
  );
  assert.deepEqual((await none(rpc("tools/list"))).result.tools, []);
  assert.equal((await none(call("find_videos"))).error.code, -32602);
  assert.equal(
    (await none(rpc("tools/list", { _meta: {} }))).error.code,
    -32602,
  );
  assert.equal(
    (
      await none(
        rpc("tools/list", {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "future",
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        }),
      )
    ).error.code,
    -32022,
  );
  const grant = handler(registry({ OWNVERO_SCOPES: "catalogue" }, api));
  const found = text(await grant(call("find_videos")));
  assert.match(found, /Colours/);
  assert.ok(!found.includes(token) && !found.includes("Opening"));
  const id = JSON.parse(found).rows[0].id;
  assert.equal(
    (await grant(call("read_transcript", { id }))).error.code,
    -32602,
  );
  const reader = handler(registry({ OWNVERO_SCOPES: "transcript" }, api));
  const row = JSON.parse(
    text(await reader(call("find_videos", { query: "olo" }))),
  ).rows[0];
  assert.equal(
    (await reader(call("read_transcript", { id }))).result.isError,
    true,
  );
  assert.match(
    text(await reader(call("read_transcript", { id: row.id }))),
    /Closing/,
  );
  assert.match(
    text(await reader(call("export_subtitles", { id: row.id }))),
    /^WEBVTT/,
  );
  assert.match(
    text(await reader(call("summarize_video", { id: row.id }))),
    /Opening/,
  );
  assert.equal((await reader(call("publish_approved"))).error.code, -32602);
  await api.logout();
});

test("MCP stdio exchange emits JSON-RPC alone and ignores notifications", async () => {
  const child = spawn(process.execPath, ["tools/mcp.mjs"], {
    env: { OWNVERO_SCOPES: "catalogue" },
  });
  const done = once(child, "close");
  const output = [];
  child.stdout.on("data", (part) => output.push(part));
  const init = {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    },
  };
  const notify = { jsonrpc: "2.0", method: "notifications/initialized" };
  const list = { jsonrpc: "2.0", id: 2, method: "tools/list" };
  child.stdin.end(
    "invalid\n" +
      [init, notify, list].map((v) => JSON.stringify(v)).join("\n") +
      "\n",
  );
  assert.equal((await done)[0], 0);
  const lines = Buffer.concat(output)
    .toString()
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(lines.length, 3);
  assert.equal(lines[0].error.code, -32700);
  assert.equal(lines[1].result.protocolVersion, "2025-11-25");
  assert.deepEqual(
    lines[2].result.tools.map((t) => t.name),
    ["find_videos"],
  );
});

test("Project editing preserves source bytes, shifts timed cues, rejects unsafe output paths and does not overwrite", async (t) => {
  const dir = await temporary(t);
  const input = join(dir, "original.ovr"),
    output = join(dir, "edit.ovr");
  const p = project({
    id: "source",
    name: "Colours",
    mime: media.type,
    duration: 0.3,
    width: 64,
    height: 48,
    chunks: 1,
    bytes: bytes.length,
  });
  p.edit.cues = metadata.cues;
  const header = Buffer.from(JSON.stringify(p));
  const prefix = Buffer.from("OVR10000");
  prefix.writeUInt32BE(header.length, 4);
  const original = Buffer.concat([prefix, header, bytes]);
  await writeFile(input, original);
  const apply = handler(
    registry(
      { OWNVERO_SCOPES: "cut", OWNVERO_PROJECT: input, OWNVERO_OUTPUT: output },
      new Ownvero(),
    ),
  );
  const interval = { start: 0.1, end: 0.2 };
  assert.equal(
    (await apply(call("cut_project", { ...interval, output: "other.ovr" })))
      .error.code,
    -32602,
  );
  const result = JSON.parse(text(await apply(call("cut_project", interval))));
  assert.equal(result.clips, 2);
  assert.ok(Math.abs(result.after - 0.2) < 1e-6);
  assert.deepEqual(await readFile(input), original);
  const copy = await readFile(output);
  const pos = 8 + copy.readUInt32BE(4);
  assert.deepEqual(copy.subarray(pos), bytes);
  assert.equal(JSON.parse(copy.subarray(8, pos)).edit.cues.at(-1).start, 0.1);
  await assert.rejects(copyWithCut(input, output, 0.1, 0.2), {
    code: "EEXIST",
  });
  await assert.rejects(copyWithCut(input, output, 0, 0.3), /50 ms/);
});

test("Authorised CLI download streams original bytes and refuses overwrite or ignored options", async (t) => {
  const { env, dir } = await services(t);
  const target = join(dir, "download.mp4");
  const { url } = JSON.parse(
    await cli(
      env,
      "publish",
      path,
      "--duration",
      "0.3",
      "--download",
      "--confirm-publish",
    ),
  );
  const token = url.split("/").at(-1);
  await cli(env, "download", token, target);
  assert.deepEqual(await readFile(target), bytes);
  await assert.rejects(cli(env, "download", token, target), /EEXIST/);
  await assert.rejects(
    cli(env, "complete", token, "--password", "--confirm-publish"),
    /COMMAND/,
  );
});

test("CLI keeps hyphen-prefixed link IDs positional while preserving confirmation flags", async (t) => {
  const { env } = await services(t);
  const token = "--" + "b".repeat(30);
  await assert.rejects(cli(env, "show", token), /HTTP 404/);
  await assert.rejects(cli(env, "revoke", token), /Specify --confirm-revoke/);
  await assert.rejects(cli(env, "show", token, "--bogus"), /Unknown option/);
});
