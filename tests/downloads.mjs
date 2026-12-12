import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { config } from "../server/auth.mjs";
import { start } from "../server/index.mjs";
test("opt-in verified release files never expose other disk contents", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ownvero-files-"));
  const options = config({
    DATA_DIR: join(dir, "data"),
    PORT: "0",
    OWNVERO_DOWNLOAD_DIR: dir,
  });
  const path = "Ownvero-Chromium.zip",
    contents = "integrity check";
  await writeFile(join(dir, path), contents);
  const checksum = createHash("sha256").update(contents).digest("hex");
  await writeFile(join(dir, "SHA256SUMS"), checksum + "  " + path + "\n");
  await writeFile(join(dir, "private.txt"), "private");
  const server = await start(options);
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await server.closedDatabase;
    await rm(dir, { recursive: true, force: true });
  });
  const url = "http://127.0.0.1:" + server.address().port + "/downloads/";
  assert.equal(await (await fetch(url + path)).text(), contents);
  assert.equal((await fetch(url + "private.txt")).status, 404);
  await writeFile(join(dir, path), "changed");
  await assert.rejects(start(options), /checksum mismatch/);
  assert.equal(await (await fetch(url + path)).text(), contents);
});
