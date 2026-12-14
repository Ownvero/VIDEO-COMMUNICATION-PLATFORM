// Chromium reports process IDs and CPU time. On Linux, procfs also lets us
// separate anonymous memory growth from file-backed and shared pages.
import { readFileSync } from "node:fs";

const rounded = (n) => Math.round(n * 100) / 100;
const mib = (bytes) =>
  Number.isFinite(bytes) ? rounded(bytes / 1024 ** 2) : null;
function kib(text, name) {
  const match = new RegExp("^" + name + ":\\s+(\\d+) kB", "m").exec(text);
  if (!match) throw Error("Missing procfs field " + name);
  return Number(match[1]);
}

export function processMemory(processInfo, read = readFileSync) {
  const byType = Object.create(null);
  let pss = 0;
  let missing = 0;
  for (const { id, type } of processInfo) {
    try {
      const status = read(`/proc/${id}/status`, "utf8");
      const rollup = read(`/proc/${id}/smaps_rollup`, "utf8");
      const fields = {
        anon: kib(status, "RssAnon"),
        file: kib(status, "RssFile"),
        shmem: kib(status, "RssShmem"),
        pss: kib(rollup, "Pss"),
      };
      const bucket = (byType[type] ??= {
        count: 0,
        anon: 0,
        file: 0,
        shmem: 0,
        pss: 0,
      });
      bucket.count++;
      for (const [name, value] of Object.entries(fields))
        bucket[name] += value / 1024;
      pss += fields.pss;
    } catch {
      // Process exited or procfs access is restricted. Do not report totals
      // for a partial tree as if it were a complete measurement.
      missing++;
    }
  }
  if (!Object.keys(byType).length) return null;
  for (const bucket of Object.values(byType))
    for (const k of Object.keys(bucket)) bucket[k] = rounded(bucket[k]);
  return { pssMiB: missing ? null : rounded(pss / 1024), missing, byType };
}

export async function measureMemory(processInfo, pageCDP) {
  const heap = await pageCDP.send("Runtime.getHeapUsage").catch(() => null);
  return {
    detail: process.platform === "linux" ? processMemory(processInfo) : null,
    heap: mib(heap?.usedSize),
    backing: mib(heap?.backingStorageSize),
    embedder: mib(heap?.embedderHeapUsedSize),
  };
}

// Keep simultaneous process breakdowns at start, maximum total PSS and end.
// Compact trend samples omit PIDs so separate benchmark runs are comparable.
export function memoryReport(samples) {
  const start = samples[0];
  const end = samples.at(-1);
  let peak = null,
    peakHeapMiB = null;
  const series = [];
  for (const sample of samples) {
    const { detail, heap, backing, embedder } = sample.memory;
    if (detail?.pssMiB != null && (!peak || detail.pssMiB > peak.pssMiB))
      peak = detail;
    if (heap != null) peakHeapMiB = Math.max(peakHeapMiB ?? 0, heap);
    const s = rounded((sample.t - start.t) / 1000);
    if (sample !== end && series.length && s < series.at(-1).s + 5) continue;
    series.push({
      s,
      pss: detail?.pssMiB ?? null,
      rendererShmem: detail?.byType.renderer?.shmem ?? null,
      rendererAnon: detail?.byType.renderer?.anon ?? null,
      heap,
      backing,
      embedder,
    });
  }
  return {
    startHeapMiB: start.memory.heap,
    peakHeapMiB,
    memory: {
      start: start.memory.detail,
      peak,
      end: end.memory.detail,
      series,
    },
  };
}
