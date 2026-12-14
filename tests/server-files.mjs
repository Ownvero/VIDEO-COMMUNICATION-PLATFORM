import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileSource } from "../server/files.mjs";

test("Publication, project and backup reader preserves 64-bit positions and checks changed inputs", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "ownvero-large-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "large.mp4");
  const file = await open(path, "wx");
  const offset = 2 ** 32 + 100;
  const marker = Buffer.from("above 4GiB");
  try {
    await file.write(marker, 0, marker.length, offset);
    await file.write(Buffer.alloc(marker.length, 0xff), 0, marker.length, 100);
  } finally {
    await file.close();
  }
  const source = await FileSource.open(path);
  assert.equal(source.size, offset + marker.length);
  assert.deepEqual(await source.read(offset, marker.length), marker);
  const chunks = [];
  for await (const chunk of source.stream(offset)) chunks.push(chunk);
  assert.deepEqual(Buffer.concat(chunks), marker);
  await assert.rejects(source.read(0, 16 * 1024 * 1024 + 1), /range/);
  await assert.rejects(source.read(offset + 1, marker.length), /range/);
  await writeFile(path, "changed");
  await assert.rejects(source.read(0, 1), /changed/);
});

// Requires at least 9 GiB of temporary storage. Exercise every authenticated
// block, not just a synthetic file-offset assertion.
if (process.env.TEST_LARGE_BACKUP === "1") {
  test("Encrypted snapshot restores a complete file beyond 4 GiB", async (t) => {
    const { randomBytes } = await import("node:crypto");
    const { backup, restore, DirectoryStorage } =
      await import("../tools/snapshot.mjs");
    const { Store } = await import("../server/store.mjs");
    const { config } = await import("../server/auth.mjs");
    const root = await mkdtemp(join(tmpdir(), "ownvero-snapshot-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const live = join(root, "live");
    const service = new Store(config({ DATA_DIR: live }));
    await service.open();
    await service.db.close();
    const name = "a".repeat(32) + ".bin";
    const file = await open(join(live, "media", name), "wx");
    const offset = 2 ** 32 + 2048;
    const marker = randomBytes(64);
    try {
      await file.write(marker, 0, marker.length, offset);
    } finally {
      await file.close();
    }
    const secret = randomBytes(32).toString("hex");
    const vault = new DirectoryStorage(join(root, "vault"));
    const { id } = await backup(vault, secret, live);
    const dest = join(root, "restore");
    assert.equal((await restore(vault, secret, id, dest)).verified, true);
    const restored = await FileSource.open(join(dest, "media", name));
    assert.equal(restored.size, offset + marker.length);
    assert.deepEqual(await restored.read(offset, marker.length), marker);
    t.diagnostic(
      JSON.stringify({
        verifiedFileBytes: restored.size,
        markerOffset: offset,
      }),
    );
  });
}

test("The release manifest only admits a single versioned Windows x64 installer", async (t) => {
  const { downloads } = await import("../server/downloads.mjs");
  const { createHash } = await import("node:crypto");
  const dir = await mkdtemp(join(tmpdir(), "ownvero-downloads-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bytes = Buffer.from("asset checksum test");
  const checksum = createHash("sha256").update(bytes).digest("hex");
  const manifest = async (...names) =>
    writeFile(
      join(dir, "SHA256SUMS"),
      names.map((n) => checksum + "  " + n + "\n").join(""),
    );
  const installers = [
    "Ownvero-0.4.0-rc.2-windows-x64-setup.exe",
    "Ownvero-1.0.0-windows-x64-setup.exe",
  ];
  for (const installer of installers) {
    await writeFile(join(dir, installer), bytes);
    await manifest(installer);
    const result = (await downloads(dir)).get(installer);
    assert.deepEqual(result.bytes, bytes);
    assert.equal(result.type, "application/vnd.microsoft.portable-executable");
  }
  await manifest(...installers);
  await assert.rejects(downloads(dir), /Unexpected release manifest/);
  for (const bad of [
    "Ownvero-latest-windows-x64-setup.exe",
    "Ownvero-1.00.0-windows-x64-setup.exe",
    "Ownvero-1.0.0-windows-x64-setup.exe.zip",
    "private.exe",
  ]) {
    await manifest(bad);
    await assert.rejects(downloads(dir), /Unexpected release manifest/);
  }
});

test("Release manifest pins only one Linux recorder, alongside Windows", async (t) => {
  const { downloads } = await import("../server/downloads.mjs");
  const { createHash } = await import("node:crypto");
  const dir = await mkdtemp(join(tmpdir(), "ownvero-native-assets-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bytes = Buffer.from("test download");
  const hash = createHash("sha256").update(bytes).digest("hex");
  const linux = "Ownvero-0.4.0-rc.3-linux-x64.tar.gz",
    win = "Ownvero-0.4.0-rc.3-windows-x64-setup.exe";
  const write = async (...names) => {
    for (const name of names) await writeFile(join(dir, name), bytes);
    await writeFile(
      join(dir, "SHA256SUMS"),
      names.map((n) => hash + "  " + n + "\n").join(""),
    );
  };
  await write(win, linux);
  const files = await downloads(dir);
  assert.equal(files.get(linux).type, "application/gzip");
  assert.equal(
    files.get(win).type,
    "application/vnd.microsoft.portable-executable",
  );
  for (const bad of [
    linux.replace("rc.3", "rc.2"),
    linux + ".bak",
    "private.tar.gz",
    linux.replace("0.4.0", "0.4.00"),
  ]) {
    await write(linux, bad);
    await assert.rejects(downloads(dir), /Unexpected release manifest/);
  }
});
