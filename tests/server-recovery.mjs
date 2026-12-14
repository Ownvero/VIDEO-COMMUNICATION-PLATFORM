import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { CHUNK } from "../server/media.mjs";

const digest = (buffer) => createHash("sha256").update(buffer).digest("hex");
const entry = fileURLToPath(new URL("../server/index.mjs", import.meta.url));

async function launch(data) {
  const before = performance.now();
  const child = spawn(process.execPath, [entry], {
    env: { DATA_DIR: data, PORT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const closed = once(child, "exit");
  const stop = async (signal = "SIGTERM") => {
    if (child.exitCode === null && !child.signalCode) child.kill(signal);
    await closed;
  };
  let base;
  try {
    const line = await Promise.race([
      once(child.stdout, "data").then(([b]) => b.toString()),
      closed.then(() => {
        throw Error("Test server failed to start.");
      }),
    ]);
    const port = /127\.0\.0\.1 (\d+)/.exec(line)?.[1];
    assert.ok(port);
    base = "http://127.0.0.1:" + port;
    const response = await fetch(base + "/healthz");
    assert.equal((await response.json()).ok, true);
  } catch (e) {
    await stop("SIGKILL");
    throw e;
  }
  const call = async (path, method = "GET", body, offset) => {
    const binary = offset !== undefined;
    const response = await fetch(base + "/api/" + path, {
      method,
      body: binary ? body : JSON.stringify(body),
      headers: {
        "X-Ownvero": "1",
        "Content-Type": binary
          ? "application/octet-stream"
          : "application/json",
        ...(binary ? { "Upload-Offset": String(offset) } : {}),
      },
    });
    assert.equal(response.status, 200);
    return response.headers.get("content-type")?.startsWith("application/json")
      ? response.json()
      : Buffer.from(await response.arrayBuffer());
  };
  return { stop, call, startup: performance.now() - before };
}

test(
  "recover after a killed uploader service and restore a stopped SQLite backup",
  { timeout: 30000 },
  async (t) => {
    // A real short MP4 plus a legal, deterministic ISO BMFF free-space box.
    // Measures HTTP and storage throughput, not video decoding or encode speed.
    const movie = readFileSync(
      new URL("./server-colours.mp4", import.meta.url),
    );
    const padding = Buffer.alloc(4 * CHUNK - movie.length);
    padding.writeUInt32BE(padding.length);
    padding.write("free", 4);
    const data = Buffer.concat([movie, padding]);
    const root = mkdtempSync(join(tmpdir(), "ownvero-stop-"));
    const live = join(root, "live"),
      restored = join(root, "restored");
    let server;
    t.after(async () => {
      await server?.stop();
      rmSync(root, { recursive: true, force: true });
    });
    server = await launch(live);
    const startup = server.startup;
    const { id } = await server.call("uploads", "POST", {
      title: "Restart",
      duration: 0.3,
      mime: "video/mp4",
      size: data.length,
      download: true,
      cues: [],
    });
    const path = "uploads/" + id;
    const first = performance.now();
    await server.call(path, "PATCH", data.subarray(0, CHUNK), 0);
    await server.call(path, "PATCH", data.subarray(CHUNK, 2 * CHUNK), CHUNK);
    const initial = performance.now() - first;
    await server.stop("SIGKILL");
    const recoveryStart = performance.now();
    server = await launch(live);
    let { offset } = await server.call(path);
    assert.equal(offset, 2 * CHUNK);
    const resumeAt = performance.now();
    while (offset < data.length) {
      const part = await server.call(
        path,
        "PATCH",
        data.subarray(offset, offset + CHUNK),
        offset,
      );
      assert.equal(part.offset, offset + CHUNK);
      offset = part.offset;
    }
    const { token } = await server.call(path + "/complete", "POST", {});
    const elapsed = performance.now() - resumeAt;
    const link = "shares/" + token + "/media";
    assert.equal(digest(await server.call(link)), digest(data));
    await server.stop();
    cpSync(live, restored, { recursive: true });
    server = await launch(restored);
    assert.equal(digest(await server.call(link)), digest(data));
    t.diagnostic(
      JSON.stringify({
        startupToHealthMs: Math.round(startup),
        initial8MiBMs: Math.round(initial),
        restartToOffsetMs: Math.round(resumeAt - recoveryStart),
        resumed8MiBAndFinalizeMs: Math.round(elapsed),
      }),
    );
  },
);

test("A second service cannot take a live data directory and a hard kill releases its writer lock", async (t) => {
  const { start } = await import("../server/index.mjs");
  const { config } = await import("../server/auth.mjs");
  const root = mkdtempSync(join(tmpdir(), "ownvero-writer-"));
  const running = await launch(root);
  t.after(async () => {
    await running.stop();
    rmSync(root, { recursive: true, force: true });
  });
  const options = config({ DATA_DIR: root, PORT: "0" });
  await assert.rejects(start(options), /already using this data directory/);
  await running.stop("SIGKILL");
  const next = await start(options);
  try {
    assert.equal(
      (await fetch("http://127.0.0.1:" + next.address().port + "/healthz"))
        .status,
      200,
    );
  } finally {
    await new Promise((resolve) => next.close(resolve));
    await next.closedDatabase;
  }
});
