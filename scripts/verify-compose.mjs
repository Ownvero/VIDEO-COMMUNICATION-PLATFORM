// Smoke-test the Compose service with a fresh volume, key and random loopback
// port. No operator credentials or live data are needed. Run from repo root.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const project = "ownvero-smoke-" + randomBytes(8).toString("hex");
const privateDir = await mkdtemp(join(tmpdir(), project));
const credentials = join(privateDir, "users.json");
const override = join(privateDir, "test.yaml");
const host = "video.example.test";
const key = randomBytes(32).toString("hex");
const image = process.env.OWNVERO_TEST_IMAGE;
const compose = (...args) =>
  execFileSync(
    "docker",
    [
      "compose",
      "--project-name",
      project,
      "-f",
      "compose.yaml",
      "-f",
      override,
      ...args,
    ],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
      env: {
        ...process.env,
        WORKSPACES_FILE: credentials,
        PUBLIC_ORIGIN: "https://" + host,
        QUOTA_BYTES: "1048576",
        RESERVE_BYTES: "0",
        RETENTION_DAYS: "0",
      },
    },
  );
let port, cookie;
async function call(method, path, status, body, extra = {}) {
  const binary = Buffer.isBuffer(body);
  const headers = {
    host,
    "x-ownvero": "1",
    "content-type": binary ? "application/octet-stream" : "application/json",
    ...(cookie ? { cookie } : {}),
    ...extra,
  };
  const req = request({
    host: "127.0.0.1",
    port,
    method,
    path,
    headers,
    signal: AbortSignal.timeout(15000),
  });
  const incoming = once(req, "response");
  req.end(binary ? body : JSON.stringify(body));
  const [res] = await incoming;
  const chunks = [];
  for await (const chunk of res) chunks.push(chunk);
  assert.equal(
    res.statusCode,
    status,
    method + " " + path.split("/").slice(0, 3).join("/"),
  );
  const token = res.headers["set-cookie"]?.[0];
  if (token) {
    assert.match(
      token,
      /^__Host-ownvero=.*; HttpOnly; Path=\/; SameSite=Strict;.*; Secure$/,
    );
    cookie = token.split(";")[0];
  }
  const bytes = Buffer.concat(chunks);
  return res.headers["content-type"]?.startsWith("application/json")
    ? JSON.parse(bytes)
    : bytes;
}
try {
  await writeFile(
    credentials,
    JSON.stringify([
      { workspace: "room", actor: "creator", role: "owner", key },
    ]),
  );
  // Bind-mounted by a non-root container in a private test directory.
  await chmod(credentials, 0o444);
  await writeFile(
    override,
    `services:
  ownvero:
    ports: !override ["127.0.0.1::4173"]
    healthcheck:
      interval: 3s
    ${image ? "image: " + JSON.stringify(image) : ""}
`,
  );
  compose("config", "--quiet");
  compose(
    "up",
    "--wait",
    "--wait-timeout",
    "120",
    ...(image ? ["--no-build", "--pull", "never"] : ["--build"]),
  );
  const address = compose("port", "ownvero", "4173").trim();
  assert.match(address, /^127\.0\.0\.1:\d+$/);
  port = Number(address.split(":")[1]);
  assert.deepEqual(await call("GET", "/healthz", 200), { ok: true });
  await call("GET", "/healthz", 403, undefined, {
    host: "unexpected.example.test",
  });
  assert.ok((await call("GET", "/", 200)).length);
  await call("GET", "/api/shares", 401);
  await call("POST", "/api/session", 200, { key });
  const bytes = await readFile("tests/server-colours.mp4");
  const { id } = await call("POST", "/api/uploads", 200, {
    title: "Test",
    mime: "video/mp4",
    size: bytes.length,
    duration: 0.3,
    download: false,
  });
  const upload = "/api/uploads/" + id;
  const part = await call("PATCH", upload, 200, bytes, {
    "upload-offset": "0",
  });
  assert.equal(part.offset, bytes.length);
  const { token } = await call("POST", upload + "/complete", 200, {});
  const link = "/api/shares/" + token;
  compose("stop", "ownvero");
  compose("up", "--no-build", "--wait", "--wait-timeout", "120", "ownvero");
  port = Number(compose("port", "ownvero", "4173").trim().split(":")[1]);
  await call("GET", "/api/shares", 401);
  await call("GET", link + "/media?download=1", 403);
  assert.deepEqual(
    await call("GET", link + "/media", 206, undefined, { range: "bytes=5-18" }),
    bytes.subarray(5, 19),
  );
  await call("POST", "/api/session", 200, { key });
  await call("DELETE", link, 200);
  await call("GET", link + "/media", 404);
  console.log(
    "Verified health, host checks, secure sessions, publication, persistence after stop/start, logout, range bytes, download policy and revocation.",
  );
} finally {
  try {
    compose("down", "--volumes");
  } finally {
    await rm(privateDir, { recursive: true, force: true });
  }
}
