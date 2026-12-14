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
