import test from "node:test";
import assert from "node:assert/strict";
import {
  measureMemory,
  memoryReport,
  processMemory,
} from "../scripts/bench-memory.mjs";

const proc = [
  { id: 1, type: "renderer" },
  { id: 2, type: "renderer" },
  { id: 3, type: "GPU" },
];
const read = (file) =>
  file.endsWith("/status")
    ? "RssAnon: 1024 kB\nRssFile: 4096 kB\nRssShmem: 512 kB"
    : "Rss: 5632 kB\nPss: 2048 kB\nPss_Anon: 1024 kB";

test("Chromium memory counts proportional pages once and separates renderer backing", () => {
  const result = processMemory(proc, read);
  assert.equal(result.pssMiB, 6);
  assert.deepEqual(result.byType.renderer, {
    count: 2,
    anon: 2,
    file: 8,
    shmem: 1,
    pss: 4,
  });
  assert.equal(result.byType.GPU.pss, 2);
});

test("unavailable procfs or heap samples never masquerade as zero memory", async () => {
  const detail = processMemory(proc, (file) =>
    file.includes("/2/") ? "" : read(file),
  );
  assert.equal(detail.missing, 1);
  assert.equal(detail.pssMiB, null);
  assert.equal(detail.byType.renderer.count, 1);
  const memory = await measureMemory([], {
    send: async () => {
      throw Error("unavailable");
    },
  });
  assert.deepEqual(memory, {
    detail: null,
    heap: null,
    backing: null,
    embedder: null,
  });
  const row = memoryReport([{ t: 0, memory }]);
  assert.equal(row.peakHeapMiB, null);
  assert.equal(row.memory.peak, null);
});

test("memory peaks retain the full breakdown even between trend samples", () => {
  const samples = [1, 3, 2].map((n, i) => ({
    t: i * 1000,
    memory: {
      detail: processMemory(proc.slice(0, n), read),
      heap: i + 1,
      backing: 5,
      embedder: 1,
    },
  }));
  const row = memoryReport(samples);
  assert.equal(row.memory.peak.pssMiB, 6);
  assert.equal(row.memory.peak.byType.GPU.pss, 2);
  assert.equal(row.peakHeapMiB, 3);
  assert.deepEqual(
    row.memory.series.map((s) => s.s),
    [0, 2],
  );
  assert.equal(row.memory.series[1].backing, 5);
});

test("diskless export owns only the written bytes, across tiny packets and oversized slices", async () => {
  const { openSink } = await import("../src/sink.ts");
  const sink = await openSink("no-disk", false);
  assert.equal(sink.disk, false);
  const page = 256 * 1024;
  const scratch = new Uint8Array(page * 3 + 17);
  const expected = new Uint8Array(3 * page + 11);
  const tiny = scratch.subarray(5, 8);
  for (let i = 0; i < page + 2; i += tiny.length) {
    tiny.fill(i & 255);
    sink.write(tiny);
    expected.set(tiny, i);
  }
  const remaining = scratch.subarray(2, 2 + expected.length - sink.size);
  remaining.fill(63);
  expected.set(remaining, sink.size);
  sink.write(remaining);
  scratch.fill(0);
  assert.equal(sink.size, expected.length);
  const blob = await sink.finish();
  await sink.discard();
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), expected);
});

test("diskless export handles empty and page-aligned outputs without padding", async () => {
  const { openSink } = await import("../src/sink.ts");
  for (const length of [0, 256 * 1024, 2 * 256 * 1024]) {
    const sink = await openSink("aligned", false);
    sink.write(new Uint8Array(length));
    sink.write(new Uint8Array());
    const blob = await sink.finish();
    assert.equal(blob.size, length);
    assert.equal(sink.size, length);
  }
});

test("diskless export rejects excess bytes before storing any part of a packet", async () => {
  const { openSink } = await import("../src/sink.ts");
  const sink = await openSink("quota", false);
  sink.write(Uint8Array.of(42));
  assert.throws(
    () => sink.write(new Uint8Array(128 * 1024 ** 2)),
    /disk storage/,
  );
  assert.equal(sink.size, 1);
  assert.deepEqual(
    new Uint8Array(await (await sink.finish()).arrayBuffer()),
    Uint8Array.of(42),
  );
});
