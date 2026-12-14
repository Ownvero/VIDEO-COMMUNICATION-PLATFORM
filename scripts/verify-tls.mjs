// Local TLS integration. Generate a temporary key pair outside the checkout
// and run with NODE_EXTRA_CA_CERTS as described in the infrastructure report.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { createServer } from "node:https";
import { createServer as socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { start } from "../server/index.mjs";
import { config } from "../server/auth.mjs";
import { Ownvero } from "../tools/sdk.mjs";

const [cert, key] = process.argv.slice(2);
const rclone = process.env.TEST_RCLONE;
if (
  !rclone ||
  !cert ||
  !key ||
  process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0"
)
  throw Error(
    "Provide TEST_RCLONE and a trusted loopback certificate and key. Keep TLS verification enabled.",
  );
const loopback = "127.0.0.1";
const listen = async (server) => {
  server.listen(0, loopback);
  await once(server, "listening");
  return loopback + ":" + server.address().port;
};
const close = async (server) => {
  if (!server?.listening) return;
  const end = once(server, "close");
  server.close();
  await end;
  await server.closedDatabase;
};
let app;
const proxy = createServer(
  {
    cert: await readFile(cert),
    key: await readFile(key),
    minVersion: "TLSv1.2",
  },
  (req, res) => {
    const upstream = request(
      {
        hostname: loopback,
        port: app.address().port,
        method: req.method,
        path: req.url,
        headers: req.headers,
      },
      (response) => {
        res.writeHead(response.statusCode, response.headers);
        response.pipe(res);
      },
    );
    upstream.on("error", () => res.destroy());
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  },
);
const root = await mkdtemp(join(tmpdir(), "ownvero-tls-"));
const secret = () => randomBytes(32).toString("hex");
const mediaFile = join(root, "private.json");
const bucket = "test-videos";
const objects = join(root, "objects");
const secretKey = secret();
const accessKey = "test";
let service, stopped;
try {
  await mkdir(join(objects, bucket), { recursive: true });
  const reservation = socket();
  const address = await listen(reservation);
  await close(reservation);
  const endpoint = "https://" + address;
  await writeFile(
    mediaFile,
    JSON.stringify({ endpoint, bucket, accessKey, secretKey }),
    { mode: 0o600 },
  );
  service = spawn(
    rclone,
    [
      "serve",
      "s3",
      "--addr",
      address,
      "--config=/dev/null",
      "--cert",
      cert,
      "--key",
      key,
      "--min-tls-version",
      "tls1.2",
      "--auth-key",
      accessKey + "," + secretKey,
      objects,
    ],
    { env: { HOME: root }, stdio: "ignore" },
  );
  stopped = once(service, "close");
  for (let i = 0; ; i++) {
    try {
      await fetch(endpoint, { method: "HEAD" });
      break;
    } catch (e) {
      if (i >= 80 || service.exitCode !== null) throw e;
      await delay(100);
    }
  }
  const origin = "https://" + (await listen(proxy));
  const publishKey = secret();
  app = await start(
    config({
      PUBLIC_ORIGIN: origin,
      PUBLISH_KEY: publishKey,
      DATA_DIR: join(root, "service"),
      MEDIA_S3_FILE: mediaFile,
      PORT: "0",
    }),
  );
  const api = new Ownvero(origin);
  const guest = new Ownvero(origin);
  assert.equal((await fetch(origin + "/healthz")).status, 200);
  assert.equal(
    (
      await fetch(origin + "/api/session", {
        headers: { origin: "https://other.example" },
      })
    ).status,
    403,
  );
  await assert.rejects(guest.list(), { status: 401 });
  await api.login(publishKey);
  const media = await readFile("tests/server-colours.mp4");
  const { id } = await api.stage(new Blob([media], { type: "video/mp4" }), {
    title: "TLS fixture",
    download: true,
    duration: 0.3,
    audience: "team",
  });
  const { token } = await api.complete(id);
  await assert.rejects(guest.download(token), { status: 403 });
  assert.deepEqual(
    Buffer.from(await (await api.download(token)).arrayBuffer()),
    media,
  );
  await api.revoke(token);
  await assert.rejects(api.download(token), { status: 404 });
  console.log(
    "Verified certificate-checked HTTPS proxy and S3 storage, origin rejection, team publication, guest denial, byte-exact download and revocation.",
  );
} finally {
  await close(proxy);
  await close(app);
  service?.kill();
  await stopped;
  await rm(root, { recursive: true, force: true });
}
