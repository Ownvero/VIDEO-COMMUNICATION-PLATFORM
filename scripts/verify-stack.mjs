// Linux-only disposable test. From the source checkout set OWNVERO_TEST_IMAGE to
// a local production image, TEST_RCLONE to a trusted static Linux executable,
// and have postgres:17-bookworm already pulled. Requires Docker Compose, Node and
// OpenSSL. Uses disposable private credentials, two certificates, two databases,
// an encrypted bucket, temporary volumes, and a random loopback port. The
// static rclone binary must be executable by the image’s node user. This
// copies private local staging data directly between disposable volumes on
// the same test machine. It does not perform offsite backup.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const image = process.env.OWNVERO_TEST_IMAGE;
const rclone = process.env.TEST_RCLONE;
assert.match(rclone, /^\/[a-zA-Z0-9_./-]+$/);
assert.match(image, /^[a-z0-9._/:-]+$/);
const project = "ownvero-smoke-" + randomBytes(8).toString("hex");
const privateDir = await mkdtemp(join(tmpdir(), project));
const credentials = join(privateDir, "users.json");
const override = join(privateDir, "test.yaml");
const host = "video.example.test";
const key = randomBytes(32).toString("hex");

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
const secret = () => randomBytes(32).toString("hex");
const password = secret(),
  bucketKey = secret();
const secretFile = async (name, value) => {
  const path = join(privateDir, name);
  await writeFile(path, value, { mode: 0o600 });
  await chmod(path, 0o444);
};
try {
  for (const svc of ["db", "media"]) {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=" + svc,
        "-addext",
        "subjectAltName=DNS:" + svc,
        "-keyout",
        join(privateDir, svc + ".key"),
        "-out",
        join(privateDir, svc + ".pem"),
      ],
      { stdio: "ignore" },
    );
    await chmod(join(privateDir, svc + ".key"), 0o444);
    await chmod(join(privateDir, svc + ".pem"), 0o444);
  }
  await secretFile(
    "bundle.pem",
    Buffer.concat(
      await Promise.all(
        ["db", "media"].map((s) => readFile(join(privateDir, s + ".pem"))),
      ),
    ),
  );
  await secretFile("pgpass", secret());
  await secretFile(
    "init.sql",
    "CREATE ROLE testactor NOSUPERUSER LOGIN PASSWORD '" +
      password +
      "'; CREATE DATABASE ownvero OWNER testactor;",
  );
  await secretFile(
    "db.url",
    "postgresql://testactor:" +
      password +
      "@db:5432/ownvero?sslmode=verify-full",
  );
  await secretFile(
    "config.json",
    JSON.stringify({
      endpoint: "https://media:8443",
      bucket: "demo-test",
      accessKey: "test",
      secretKey: bucketKey,
      encryptionKeyFile: "/run/secrets/key",
    }),
  );
  await secretFile("key", secret());
  await secretFile("rclone.key", "test," + bucketKey);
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
  db:
    image: postgres:17-bookworm
    environment:
      POSTGRES_PASSWORD_FILE: /auth/super
    volumes:
      - ${privateDir}/db.key:/auth/key:ro
      - ${privateDir}/db.pem:/auth/cert:ro
      - ${privateDir}/pgpass:/auth/super:ro
      - ${privateDir}/init.sql:/docker-entrypoint-initdb.d/setup.sql:ro
    entrypoint: ["sh", "-ec"]
    command:
      - |
        install -o postgres -g postgres -m 0600 /auth/key /tmp/server.key
        exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/auth/cert -c ssl_key_file=/tmp/server.key
    healthcheck:
      test: ["CMD", "pg_isready","-U","postgres","-h","127.0.0.1"]
      interval: 2s
      timeout: 5s
      retries: 25
  coldcopy:
    image: ${JSON.stringify(image)}
    user: "0:0"
    profiles: ["maintenance"]
    network_mode: none
    entrypoint: ["sh", "-ec"]
    volumes:
      - recordings:/from/staging:ro
      - restored-stage:/to/staging
      - original-objects:/from/bucket:ro
      - restored-objects:/to/bucket
    command:
      - |
        cd /from
        find staging bucket -type f -print0 | sort -z | xargs -0 sha256sum > /tmp/checksums
        test -s /tmp/checksums
        cp -a staging/. /to/staging
        cp -a bucket/. /to/bucket
        cd /to
        sha256sum --quiet -c /tmp/checksums
        echo "Checked copied file hashes with SHA-256" "$$(wc -l < /tmp/checksums)"
  media:
    image: ${JSON.stringify(image)}
    volumes:
      - original-objects:/data
      - ${privateDir}/media.key:/auth/key:ro
      - ${privateDir}/media.pem:/auth/cert:ro
      - ${privateDir}/rclone.key:/auth/credentials:ro
      - ${rclone}:/usr/local/bin/rclone:ro
    entrypoint: ["sh","-ec"]
    command:
      - |
        mkdir -p /data/demo-test
        exec rclone serve s3 --addr 0.0.0.0:8443 --config=/dev/null --cert=/auth/cert --key=/auth/key --min-tls-version=tls1.2 --auth-key="$$(cat /auth/credentials)" /data
  ownvero:
    depends_on:
      db:
        condition: service_healthy
      media:
        condition: service_started
    environment:
      PUBLICATION_WORKER: "0"
      POSTGRES_URL_FILE: /run/secrets/db
      MEDIA_S3_FILE: /run/secrets/s3
      NODE_EXTRA_CA_CERTS: /run/secrets/trust
    volumes:
      - recordings:/data
      - ${privateDir}/db.url:/run/secrets/db:ro
      - ${privateDir}/config.json:/run/secrets/s3:ro
      - ${privateDir}/key:/run/secrets/key:ro
      - ${privateDir}/bundle.pem:/run/secrets/trust:ro
    ports: !override ["127.0.0.1::4173"]
    healthcheck:
      interval: 3s
    image: ${JSON.stringify(image)}
volumes:
  restored-stage:
  original-objects:
  restored-objects:
`,
  );
  compose("config", "--quiet");
  compose(
    "up",
    "--wait",
    "--wait-timeout",
    "120",
    "--no-build",
    "--pull",
    "never",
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
    "upload-checksum":
      "sha256 " + createHash("sha256").update(bytes).digest("base64"),
  });
  assert.equal(part.offset, bytes.length);
  const { token } = await call("POST", upload + "/complete", 200, {});
  const link = "/api/shares/" + token;
  const sql = (statement) =>
    compose(
      "exec",
      "-T",
      "db",
      "psql",
      "-U",
      "postgres",
      "-d",
      "ownvero",
      "-Atc",
      statement,
    ).trim();
  assert.equal(sql("SELECT count(*) FROM remote_media WHERE committed=1"), "1");
  const state = sql(
    "SELECT ssl,version FROM pg_stat_ssl JOIN pg_stat_activity USING(pid) WHERE usename='testactor' AND backend_type='client backend'",
  );
  assert.match(state, /^t[|]TLSv1[.][23]/);
  console.log("Active app PostgreSQL connection and TLS", state);
  const size = Number(
    compose(
      "exec",
      "-T",
      "media",
      "sh",
      "-ec",
      "find /data/demo-test/ownvero/live -type f -exec stat -c %s {} +",
    ).trim(),
  );
  assert.equal(size, bytes.length + 28);
  console.log(
    "Committed encrypted remote media record and HTTPS S3 object verified against actual bytes",
    size,
    "including authentication overhead",
  );
  // Leave a second, fully staged MP4 approved for publication while
  // automated finalization is explicitly paused. There must be no link yet.
  const staged = await readFile("tests/native-fixture.mp4");
  const next = await call("POST", "/api/uploads", 200, {
    title: "Pending",
    mime: "video/mp4",
    size: staged.length,
    duration: 2,
    download: false,
    audience: "team",
  });
  const pending = "/api/uploads/" + next.id;
  const patch = await call("PATCH", pending, 200, staged, {
    "upload-offset": "0",
    "upload-checksum":
      "sha256 " + createHash("sha256").update(staged).digest("base64"),
  });
  assert.equal(patch.offset, staged.length);
  const ack = await call(
    "POST",
    pending + "/complete",
    202,
    {},
    { prefer: "respond-async" },
  );
  assert.equal(ack.state, "queued");
  assert.equal(ack.token, undefined);
  assert.equal(sql("SELECT count(*) FROM publication_jobs"), "1");
  assert.equal(
    sql("SELECT count(*) FROM uploads WHERE token IS NOT NULL"),
    "1",
  );
  console.log(
    "Accepted queued, checksummed team publication with worker paused.",
    staged.length,
    "bytes",
  );
  // A different recording is private and still in progress at backup time.
  const owner = { "staging-owner": "room/creator" };
  const journal = await call(
    "POST",
    "/api/staging",
    200,
    { mime: "video/mp4" },
    owner,
  );
  const privatePath = "/api/staging/" + journal.id;
  const split = Math.floor(bytes.length / 2);
  await call("PATCH", privatePath, 403, bytes.subarray(0, split), {
    "upload-offset": "0",
    "staging-owner": "room/other",
  });
  const cursor = await call(
    "PATCH",
    privatePath,
    200,
    bytes.subarray(0, split),
    { ...owner, "upload-offset": "0" },
  );
  assert.equal(cursor.offset, split);
  assert.equal(sql("SELECT count(*) FROM staging"), "1");
  await call("GET", "/api/shares/" + journal.id + "/media", 404);
  compose("stop", "ownvero", "media");
  // VFS drivers copy a complete root filesystem per container. Release the
  // disposable layers before restoring, keeping both named volumes intact.
  compose("rm", "--force", "ownvero", "media");
  const copied = compose(
    "run",
    "--rm",
    "--no-deps",
    "--pull",
    "never",
    "-T",
    "coldcopy",
  ).trim();
  assert.match(copied, /Checked copied file hashes with SHA-256 [1-9]/);
  console.log(copied);
  // Keep original volumes and database intact. Point the next app instance
  // at a new database and two fresh volumes, then enable the worker.
  compose(
    "exec",
    "-T",
    "db",
    "sh",
    "-ec",
    [
      "pg_dump -U postgres -Fc -d ownvero -f /tmp/ownvero.dump",
      "createdb -U postgres -O testactor ownvero_restored",
      "pg_restore --exit-on-error --role=testactor --no-owner -U postgres -d ownvero_restored /tmp/ownvero.dump",
    ].join(" && "),
  );
  await secretFile(
    "restored.url",
    "postgresql://testactor:" +
      password +
      "@db:5432/ownvero_restored?sslmode=verify-full",
  );
  await writeFile(
    override,
    (await readFile(override, "utf8"))
      .replace("/db.url:/run/secrets/db:ro", "/restored.url:/run/secrets/db:ro")
      .replace("original-objects:/data", "restored-objects:/data")
      .replace("recordings:/data", "restored-stage:/data")
      .replace('PUBLICATION_WORKER: "0"', 'PUBLICATION_WORKER: "1"'),
  );
  compose(
    "up",
    "--no-build",
    "--pull",
    "never",
    "--wait",
    "--wait-timeout",
    "120",
    "ownvero",
  );
  assert.equal(
    sql(
      "SELECT count(*) FROM pg_stat_activity WHERE datname='ownvero_restored' AND usename='testactor'",
    ),
    "1",
  );
  for (const [service, path, volume] of [
    ["ownvero", "/data", "restored-stage"],
    ["media", "/data", "restored-objects"],
  ]) {
    const id = compose("ps", "--quiet", service).trim();
    const mounts = JSON.parse(
      execFileSync("docker", ["inspect", "--format", "{{json .Mounts}}", id], {
        encoding: "utf8",
      }),
    );
    assert.equal(
      mounts.find((m) => m.Destination === path)?.Name,
      project + "_" + volume,
    );
  }
  console.log(
    "Cold pg_dump restored into a fresh database. Verified replacement staging and object volume mounts.",
  );
  port = Number(compose("port", "ownvero", "4173").trim().split(":")[1]);
  await call("GET", "/api/shares", 401);
  await call("GET", link + "/media?download=1", 403);
  assert.deepEqual(
    await call("GET", link + "/media", 206, undefined, { range: "bytes=5-18" }),
    bytes.subarray(5, 19),
  );
  assert.deepEqual(await call("GET", link + "/media", 200), bytes);
  console.log("Restored whole media matched", bytes.length, "source bytes");
  await call("POST", "/api/session", 200, { key });
  let done;
  for (let i = 0; i < 100; i++) {
    done = await call("GET", pending + "/publication", 200);
    if (done.state === "published") break;
    assert.notEqual(done.state, "failed");
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.equal(done.state, "published");
  const second = "/api/shares/" + done.token;
  assert.deepEqual(await call("GET", second + "/media", 200), staged);
  const repeat = await call(
    "POST",
    pending + "/complete",
    200,
    {},
    { prefer: "respond-async" },
  );
  assert.equal(repeat.token, done.token);
  const active = cookie;
  cookie = undefined;
  await call("GET", second + "/media", 403);
  cookie = active;
  console.log(
    "Restored job published with exact bytes, denied guest playback and retained its token on repeated completion.",
  );
  const restored = await call("GET", privatePath, 200, undefined, owner);
  assert.deepEqual(restored, cursor);
  await call("PATCH", privatePath, 200, bytes.subarray(split), {
    ...owner,
    "upload-offset": String(split),
  });
  const digest = createHash("sha256")
    .update(createHash("sha256").update(bytes).digest())
    .digest("hex");
  await call(
    "POST",
    privatePath + "/seal",
    200,
    { size: bytes.length, digest },
    owner,
  );
  const publication = {
    title: "Recovered take",
    mime: "video/mp4",
    size: bytes.length,
    duration: 0.3,
    download: false,
    audience: "team",
    source: { skip: 0, head: "", digest },
  };
  const adopted = await call(
    "POST",
    privatePath + "/publish",
    200,
    publication,
    owner,
  );
  assert.equal(adopted.offset, bytes.length);
  assert.deepEqual(
    await call("POST", privatePath + "/publish", 200, publication, owner),
    adopted,
  );
  await call("GET", privatePath, 404, undefined, owner);
  const recovered = await call(
    "POST",
    "/api/uploads/" + adopted.id + "/complete",
    200,
    {},
  );
  const third = "/api/shares/" + recovered.token;
  assert.deepEqual(await call("GET", third + "/media", 200), bytes);
  console.log(
    "Restored private recording resumed at its durable offset, verified both digests and published exact bytes via encrypted S3.",
  );
  for (const item of [third, second, link]) {
    await call("DELETE", item, 200);
    await call("GET", item + "/media", 404);
  }

  console.log(
    "Verified health, host checks, secure sessions, publication, persistence after stop/start, logout, range bytes, download policy and revocation.",
  );
} finally {
  try {
    compose("--profile", "maintenance", "down", "--volumes");
  } finally {
    await rm(privateDir, { recursive: true, force: true });
  }
}
