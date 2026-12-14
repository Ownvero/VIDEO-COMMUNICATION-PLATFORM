import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  openSync,
  writeSync,
  readSync,
  closeSync,
  ftruncateSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { crc32, crcOf, zip, readZip, ZipWriter } from "../src/zip.ts";

const has = (cmd) => {
  try {
    execFileSync(cmd, [cmd === "unzip" ? "-v" : "--version"], {
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
};
const python = has("python3");

// Python's zipfile is an independent reader: list entries, test every CRC
// and return names, sizes and the bytes of small entries.
function inspect(path, full = true) {
  const script = `
import json, sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
bad = z.testzip() if sys.argv[2] == "1" else None
out = {"bad": bad, "entries": []}
for i in z.infolist():
    e = {"name": i.filename, "size": i.file_size, "method": i.compress_type, "utf8": bool(i.flag_bits & 0x800)}
    if i.file_size < 4096:
        e["text"] = z.read(i).decode("latin-1")
    out["entries"].append(e)
print(json.dumps(out))
`;
  return JSON.parse(
    execFileSync("python3", ["-I", "-c", script, path, full ? "1" : "0"], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 ** 2,
    }),
  );
}

test("CRC-32 matches the IEEE check value at every alignment", async () => {
  const check = new TextEncoder().encode("123456789");
  assert.equal(crc32(check), 0xcbf43926);
  assert.equal(crc32(new Uint8Array(0)), 0);
  // Split updates and offsets into the slicing-by-8 loop agree.
  const data = new Uint8Array(1001).map((_, i) => (i * 131 + 7) & 0xff);
  const whole = crc32(data);
  for (const cut of [1, 7, 8, 9, 500, 1000])
    assert.equal(
      crc32(data.subarray(cut), crc32(data.subarray(0, cut))),
      whole,
    );
  assert.equal(
    await crcOf(new Blob([data.subarray(0, 300), data.subarray(300)])),
    whole,
  );
});

test("stored archive is read by Python zipfile and unzip with names, bytes and checksums", async (t) => {
  if (!python) return t.skip("python3 is needed as an independent reader");
  const dir = mkdtempSync(join(tmpdir(), "ownvero-zip-"));
  try {
    const movie = new Blob([new Uint8Array(200_000).map((_, i) => i & 0xff)]);
    const blob = await zip([
      { name: "Café review.mp4", data: movie },
      {
        name: "Café review.srt",
        data: new Blob(["1\n00:00:00,000 --> 00:00:01,000\nHello\n"]),
      },
      { name: "../../etc/passwd", data: new Blob(["x"]) },
      { name: "Café review.srt", data: new Blob(["second"]) },
      { name: "empty.txt", data: new Blob([]) },
    ]);
    const path = join(dir, "bundle.zip");
    writeFileSync(path, Buffer.from(await blob.arrayBuffer()));
    const z = inspect(path);
    assert.equal(z.bad, null);
    assert.deepEqual(
      z.entries.map((e) => [e.name, e.size, e.method, e.utf8]),
      [
        ["Café review.mp4", 200000, 0, true],
        ["Café review.srt", 38, 0, true],
        ["-.-etc-passwd", 1, 0, true],
        ["Café review 2.srt", 6, 0, true],
        ["empty.txt", 0, 0, true],
      ],
    );
    assert.equal(z.entries[3].text, "second");
    if (has("unzip")) execFileSync("unzip", ["-tq", path]);
    // The reader used before offering a download agrees.
    const back = await readZip(blob);
    assert.deepEqual(
      back.map((e) => [e.name, e.size]),
      z.entries.map((e) => [e.name, e.size]),
    );
    assert.equal(await crcOf(await back[0].open()), await crcOf(movie));
    assert.equal(await (await back[3].open()).text(), "second");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("more than 65,535 entries use ZIP64 end records", async (t) => {
  if (!python) return t.skip("python3 is needed as an independent reader");
  const dir = mkdtempSync(join(tmpdir(), "ownvero-zip-"));
  try {
    const parts = [];
    const w = new ZipWriter((p) => void parts.push(p));
    const one = new Blob(["."]);
    for (let i = 0; i < 65540; i++) await w.add(i + ".txt", one);
    await w.finish();
    const blob = new Blob(parts);
    const path = join(dir, "many.zip");
    writeFileSync(path, Buffer.from(await blob.arrayBuffer()));
    const z = inspect(path, false);
    assert.equal(z.entries.length, 65540);
    assert.equal(z.entries.at(-1).name, "65539.txt");
    const back = await readZip(blob);
    assert.equal(back.length, 65540);
    assert.equal(await (await back.at(-1).open()).text(), ".");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Node's fs.openAsBlob reports sizes above 4 GiB modulo 2^32 (22.23), so the
// large case uses two minimal Blob subclasses: a stream of zeros with an exact
// size, and a lazy reader over a file on disk.
class Zeros extends Blob {
  #n;
  constructor(n) {
    super([]);
    this.#n = n;
  }
  get size() {
    return this.#n;
  }
  stream() {
    let left = this.#n;
    const chunk = new Uint8Array(1 << 22);
    return new ReadableStream({
      pull(c) {
        if (!left) return c.close();
        const k = Math.min(left, chunk.length);
        c.enqueue(new Uint8Array(k));
        left -= k;
      },
    });
  }
}
class FileBlob extends Blob {
  #path;
  #start;
  #end;
  constructor(path, start = 0, end = statSync(path).size) {
    super([]);
    this.#path = path;
    this.#start = start;
    this.#end = end;
  }
  get size() {
    return this.#end - this.#start;
  }
  slice(a = 0, b = this.size) {
    const at = (v) =>
      Math.max(0, Math.min(this.size, v < 0 ? this.size + v : v));
    return new FileBlob(
      this.#path,
      this.#start + at(a),
      this.#start + Math.max(at(a), at(b)),
    );
  }
  async arrayBuffer() {
    const out = new Uint8Array(this.size);
    const fd = openSync(this.#path, "r");
    try {
      readSync(fd, out, 0, out.length, this.#start);
    } finally {
      closeSync(fd);
    }
    return out.buffer;
  }
  async text() {
    return new TextDecoder().decode(await this.arrayBuffer());
  }
}

// The archive is written sparsely where the large entry's zeros go, so the
// test needs no real disk space. Python reads the ZIP64 sizes and offsets and
// the entry after the large one.
test(
  "an entry above 4 GiB gets ZIP64 sizes and offsets",
  { timeout: 120000 },
  async (t) => {
    if (!python) return t.skip("python3 is needed as an independent reader");
    const dir = mkdtempSync(join(tmpdir(), "ownvero-zip-"));
    try {
      const size = 4 * 1024 ** 3 + 12345;
      const large = new Zeros(size);
      const path = join(dir, "large.zip");
      const out = openSync(path, "w");
      let position = 0;
      const w = new ZipWriter(async (p) => {
        if (p === large) {
          // The zero-filled source becomes a hole of the same length.
          position += p.size;
          ftruncateSync(out, position);
          return;
        }
        const bytes =
          p instanceof Blob ? new Uint8Array(await p.arrayBuffer()) : p;
        writeSync(out, bytes, 0, bytes.byteLength, position);
        position += bytes.byteLength;
      });
      await w.add("small before.txt", new Blob(["before"]));
      await w.add("large.bin", large);
      await w.add("small after.txt", new Blob(["after"]));
      await w.finish();
      closeSync(out);
      const z = inspect(path, true);
      assert.equal(z.bad, null);
      assert.deepEqual(
        z.entries.map((e) => [e.name, e.size]),
        [
          ["small before.txt", 6],
          ["large.bin", size],
          ["small after.txt", 5],
        ],
      );
      assert.equal(z.entries[2].text, "after");
      const back = await readZip(new FileBlob(path));
      assert.equal(back[1].size, size);
      assert.equal(await (await back[2].open()).text(), "after");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("Portable archive names retain extensions, even with long Unicode titles and collisions", async () => {
  const name = "東京".repeat(80) + ".jpeg";
  const archive = await zip(
    [name, name, "CON.txt", "video\u202emp4.png"].map((name) => ({
      name,
      data: new Blob(["abc"]),
    })),
  );
  const entries = await readZip(archive);
  assert.ok(entries.every((e) => Buffer.byteLength(e.name) < 256));
  assert.match(entries[0].name, /京\.jpeg$/);
  assert.match(entries[1].name, / 2\.jpeg$/);
  assert.equal(entries[2].name, "_CON.txt");
  assert.equal(entries[3].name, "videomp4.png");
});

test("Archive validation rejects a damaged local filename or CRC, and cancellation stops work", async () => {
  const files = [{ name: "frame.jpg", data: new Blob(["abc"]) }];
  const raw = new Uint8Array(await (await zip(files)).arrayBuffer());
  for (const index of [14, 30]) {
    const changed = raw.slice();
    changed[index] ^= 1;
    const [entry] = await readZip(new Blob([changed]));
    await assert.rejects(entry.open(), /header mismatch/);
  }
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(zip(files, { signal: controller.signal }), {
    name: "AbortError",
  });
});
