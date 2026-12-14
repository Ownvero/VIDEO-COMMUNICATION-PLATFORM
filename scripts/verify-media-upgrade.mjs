import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { randomBytes, createHash } from "node:crypto";
import { createServer } from "node:net";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { cp, mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
const root = process.cwd();
// Linux integration from a checkout containing the preserved preview history.
// Only the archived server modules from this exact revision are executed.
// Each endpoint, credential, recording and catalogue lives under a new tempdir.
const old = "942b3bac99511b70fc026d549474510885845394";
assert.match(process.env.TEST_RCLONE, /^\/[a-zA-Z0-9_./-]+$/);
import { Ownvero } from "../tools/sdk.mjs";
const base = await mkdtemp(join(tmpdir(), "rc-stage-migration-"));
const preview = join(base, "original"),
  data = join(base, "restored"),
  objects = join(base, "bucket"),
  bucket = "private-test",
  credentials = join(base, "s3.json");
let service, closed;
async function serve(path, env, action) {
  const { config } = await import(join(path, "server/auth.mjs"));
  const { start } = await import(join(path, "server/index.mjs"));
  const app = await start(
    config({ PORT: "0", DATA_DIR: path === base ? preview : data, ...env }),
  );
  try {
    return await action(new Ownvero("http://127.0.0.1:" + app.address().port));
  } finally {
    const close = once(app, "close");
    app.close();
    await close;
    await app.closedDatabase;
  }
}
try {
  execFileSync("tar", ["-x", "-C", base], {
    input: execFileSync("git", ["archive", old, "server", "tools/s3.mjs"], {
      maxBuffer: 2 * 1024 * 1024,
    }),
  });
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const addr = "127.0.0.1:" + socket.address().port;
  const endpoint = "http://" + addr;
  socket.close();
  await once(socket, "close");
  await mkdir(join(objects, bucket), { recursive: true });
  const accessKey = "test",
    secretKey = randomBytes(32).toString("hex");
  service = spawn(
    process.env.TEST_RCLONE,
    [
      "serve",
      "s3",
      "--config=/dev/null",
      "--addr",
      addr,
      "--auth-key",
      accessKey + "," + secretKey,
      objects,
    ],
    { env: { HOME: base }, stdio: "ignore" },
  );
  closed = once(service, "close");
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(endpoint, { method: "HEAD" })).status) break;
    } catch {
      await delay(60);
    }
  }
  await writeFile(
    credentials,
    JSON.stringify({ endpoint, bucket, accessKey, secretKey }),
    { mode: 0o600 },
  );
  const pad = Buffer.alloc(12 * 1024 * 1024);
  pad.writeUInt32BE(pad.length);
  pad.write("free", 4);
  const mp4 = Buffer.concat([await readFile("tests/server-colours.mp4"), pad]);
  const env = {
    MEDIA_STORAGE: "s3",
    MEDIA_S3_ENDPOINT: endpoint,
    MEDIA_S3_BUCKET: bucket,
    MEDIA_S3_ACCESS_KEY: accessKey,
    MEDIA_S3_SECRET_KEY: secretKey,
  };
  const token = await serve(base, env, async (api) => {
    const upload = await api.stage(new Blob([mp4], { type: "video/mp4" }), {
      title: "Migration",
      download: true,
      duration: 0.3,
    });
    const { token } = await api.complete(upload.id);
    assert.deepEqual(
      Buffer.from(await (await api.download(token)).arrayBuffer()),
      mp4,
    );
    return token;
  });
  await cp(preview, data, { recursive: true });
  const db = new DatabaseSync(join(data, "catalog.sqlite"));
  const { parts, assembled } = db
    .prepare("SELECT parts,assembled FROM media_objects")
    .get();
  db.close();
  assert.equal(assembled, 1);
  assert.ok(parts > 1);
  console.log(
    "Published and downloaded",
    mp4.length,
    "bytes with",
    old,
    "and",
    parts,
    "multipart S3 parts.",
  );
  await assert.rejects(
    serve(root, {}, () => {}),
    /Legacy S3 recordings/,
  );
  for (const [mode, count, applied] of [
    [[], 1, 0],
    [["--apply"], 1, 1],
    [["--apply"], 0, 0],
  ]) {
    const output = execFileSync(
      process.execPath,
      [
        "tools/import-media.mjs",
        data,
        "--legacy-s3-file",
        credentials,
        ...mode,
      ],
      { encoding: "utf8", env: { HOME: base } },
    );
    const result = JSON.parse(output);
    assert.deepEqual(result, {
      recordings: count,
      bytes: count * mp4.length,
      imported: applied,
    });
    console.log("Import", mode.join(" ") || "preflight", output.trim());
  }
  await serve(root, {}, async (api) => {
    const file = Buffer.from(await (await api.download(token)).arrayBuffer());
    assert.deepEqual(file, mp4);
    assert.equal((await api.get(token)).title, "Migration");
    console.log(
      "Same token, title and bytes after import. SHA-256",
      createHash("sha256").update(file).digest("hex"),
    );
  });
  await serve(base, env, async (api) => {
    assert.deepEqual(
      Buffer.from(await (await api.download(token)).arrayBuffer()),
      mp4,
    );
  });
  console.log(
    "Original preview storage and catalogue still serve the source recording.",
  );
} finally {
  if (service) {
    service.kill();
    await closed;
  }
  await rm(base, { recursive: true, force: true });
}
