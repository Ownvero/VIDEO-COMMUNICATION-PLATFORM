import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { randomBytes, createHash } from "node:crypto";
import { createServer } from "node:net";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  chmod,
  cp,
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  rm,
  symlink,
} from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { Ownvero } from "../tools/sdk.mjs";
const root = process.cwd();
// Linux integration from a checkout containing the preserved preview history.
// Only the archived server modules from this exact revision are executed.
// Each endpoint, credential, recording and catalogue lives under a new tempdir.
const old = "942b3bac99511b70fc026d549474510885845394";
assert.match(process.env.TEST_RCLONE, /^\/[a-zA-Z0-9_./-]+$/);
const base = await mkdtemp(join(tmpdir(), "rc-stage-migration-"));
const preview = join(base, "original"),
  data = join(base, "restored"),
  objects = join(base, "bucket"),
  bucket = "private-test",
  credentials = join(base, "s3.json");
let service, closed, container, port;
const postgres = process.argv.includes("--postgres");
const password = randomBytes(32).toString("hex");
const docker = (...args) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
const role = (path) =>
  postgres
    ? {
        POSTGRES_URL:
          "postgresql://testactor:" +
          password +
          "@127.0.0.1:" +
          port +
          "/" +
          (path === base ? "preview" : "restored") +
          "?sslmode=disable",
      }
    : {};

async function launchDatabase() {
  await mkdir(join(base, "node_modules"));
  await symlink(
    join(root, "node_modules", "postgres"),
    join(base, "node_modules", "postgres"),
  );
  // Private parent directory. Only the temporary database needs these files.
  const secret = join(base, "password"),
    init = join(base, "setup.sql");
  await writeFile(secret, randomBytes(32).toString("hex"));
  await writeFile(
    init,
    `CREATE ROLE testactor LOGIN NOSUPERUSER PASSWORD '${password}';
    CREATE DATABASE preview OWNER testactor;
    CREATE DATABASE restored OWNER testactor;`,
  );
  await chmod(secret, 0o444);
  await chmod(init, 0o444);
  container = docker(
    "run",
    "--rm",
    "--detach",
    "--pull",
    "never",
    "--publish",
    "127.0.0.1::5432",
    "--env",
    "POSTGRES_PASSWORD_FILE=/auth/secret",
    "--volume",
    secret + ":/auth/secret:ro",
    "--volume",
    init + ":/docker-entrypoint-initdb.d/setup.sql:ro",
    "postgres:17-bookworm",
  );
  assert.match(container, /^[0-9a-f]{64}$/);
  const published = docker("port", container, "5432/tcp");
  assert.match(published, /^127[.]0[.]0[.]1:\d+$/);
  port = Number(published.split(":")[1]);
  for (let n = 0; n < 90; n++) {
    try {
      docker(
        "exec",
        container,
        "pg_isready",
        "-h",
        "127.0.0.1",
        "-U",
        "postgres",
      );
      return;
    } catch {
      await delay(500);
    }
  }
  throw Error("Local PostgreSQL did not start.");
}
async function copyCatalogue() {
  await cp(preview, data, { recursive: true });
  if (postgres) {
    docker(
      "exec",
      container,
      "pg_dump",
      "-U",
      "postgres",
      "-Fc",
      "-d",
      "preview",
      "-f",
      "/tmp/preview.dump",
    );
    docker(
      "exec",
      container,
      "pg_restore",
      "--exit-on-error",
      "--role=testactor",
      "--no-owner",
      "-U",
      "postgres",
      "-d",
      "restored",
      "/tmp/preview.dump",
    );
    const [parts, assembled] = docker(
      "exec",
      container,
      "psql",
      "-U",
      "postgres",
      "-d",
      "restored",
      "-Atc",
      "SELECT parts,assembled FROM media_objects",
    )
      .split("|")
      .map(Number);
    console.log(
      "Restored a PostgreSQL 17 dump to a separate database on loopback.",
    );
    return { parts, assembled };
  }
  const db = new DatabaseSync(join(data, "catalog.sqlite"));
  try {
    return db.prepare("SELECT parts,assembled FROM media_objects").get();
  } finally {
    db.close();
  }
}
async function serve(path, env, action) {
  const { config } = await import(join(path, "server/auth.mjs"));
  const { start } = await import(join(path, "server/index.mjs"));
  const app = await start(
    config({
      PORT: "0",
      DATA_DIR: path === base ? preview : data,
      ...role(path),
      ...env,
    }),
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
  if (postgres) await launchDatabase();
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
  const { parts, assembled } = await copyCatalogue();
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
      { encoding: "utf8", env: { HOME: base, ...role(root) } },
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
  try {
    if (container && /^[0-9a-f]{64}$/.test(container))
      docker("stop", container);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}
