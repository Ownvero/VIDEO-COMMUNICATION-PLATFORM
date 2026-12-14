// Background export jobs. A job keeps a snapshot of the project, so editing
// can continue while it renders. Running jobs are journalled in IndexedDB.
// After a closed tab or crash the next visit lists them as
// interrupted, removes their partial files and offers to start again.
import type { Project } from "./contracts.ts";
import { describeSound } from "./sound.ts";
import { exportMovie, type Preset, type Report } from "./exporter.ts";
import { bundleInfo, type BundleInfo } from "./stills.ts";
import { clearExports, removeExport, withExportLocks } from "./sink.ts";
import {
  deleteExportEntry,
  download,
  exportEntries,
  saveExportEntry,
} from "./store.ts";

export type JobState =
  "running" | "done" | "failed" | "cancelled" | "interrupted";
export type Job = {
  id: string;
  title: string;
  projectId: string;
  preset: Preset;
  state: JobState;
  progress: number;
  started: number;
  eta?: number; // seconds remaining
  error?: string;
  report?: Report;
  blob?: Blob;
  name: string;
  original?: Project;
  bundle?: BundleInfo;
};

const journalKey = "ownvero.exports";
const jobs = new Map<string, Job>();
const controllers = new Map<string, AbortController>();
const listeners = new Set<() => void>();
let snapshot: Job[] = [];
function changed() {
  snapshot = [...jobs.values()].sort((a, b) => b.started - a.started);
  listeners.forEach((l) => l());
}
export function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}
export const list = () => snapshot;

type Entry = Pick<
  Job,
  "id" | "title" | "projectId" | "preset" | "started" | "name"
>;
// Each tab owns just its running jobs. The lock is released by the browser
// on tab loss, even when there is no beforeunload callback.
const lockName = (id: string) => "ownvero.job." + id;
async function entries() {
  const saved = await exportEntries<Entry & { original?: Project }>();
  // A preview tab can still be writing the metadata-only journal. Leave
  // live rows to their owner and migrate only the unlocked entries.
  try {
    const raw = localStorage.getItem(journalKey);
    if (raw) {
      const rows = JSON.parse(raw);
      if (Array.isArray(rows)) {
        const migrated = new Set<string>();
        for (const row of rows) {
          if (!row?.id || !row.projectId || !row.preset?.container) continue;
          const migrate = async () => {
            // A finishing tab may have removed its row during the lock probe.
            if (localStorage.getItem(journalKey) !== raw) return;
            if (!saved.some((item) => item.id === row.id)) {
              await saveExportEntry(row.projectId, row.id, row);
              saved.push(row);
            }
            migrated.add(row.id);
          };
          if (navigator.locks) await withExportLocks(row.id, migrate);
          else await migrate();
        }
        // Never replace a newer journal with the snapshot taken before
        // awaiting the locks and IndexedDB writes.
        if (migrated.size && localStorage.getItem(journalKey) === raw) {
          const kept = rows.filter((row) => !migrated.has(row?.id));
          if (kept.length)
            localStorage.setItem(journalKey, JSON.stringify(kept));
          else localStorage.removeItem(journalKey);
        }
      }
    }
  } catch {
    /* Storage unavailable. Preserve the old journal for retry. */
  }
  return saved;
}

let recovered = false;
export async function recover() {
  if (recovered) return;
  recovered = true;
  try {
    const candidates = new Set<string>();
    for (const e of await entries()) {
      if (jobs.has(e.id)) continue;
      if (navigator.locks) {
        const available = await navigator.locks.request(
          lockName(e.id),
          { ifAvailable: true },
          (lock) => Boolean(lock),
        );
        if (!available) continue;
      }
      candidates.add(e.id);
    }

    // Another tab can complete and release its lock between the initial
    // read and the lock probe. Only a still-journalled job was interrupted.
    if (candidates.size) {
      const remaining = await exportEntries<Entry & { original?: Project }>();
      for (const e of remaining) {
        if (!candidates.has(e.id) || jobs.has(e.id)) continue;
        jobs.set(e.id, {
          ...e,
          state: "interrupted",
          progress: 0,
          error: e.original
            ? "Studio closed during export. Retry from the original timeline."
            : "Studio closed during export. Retry from the latest saved timeline.",
        });
      }
    }
    changed();
    await clearExports(
      new Set(
        [...jobs.keys()].filter((id) => jobs.get(id)?.state !== "interrupted"),
      ),
    );
  } catch {
    recovered = false;
  }
}

export const presetLabel = (p: Preset) =>
  [
    p.container.toUpperCase(),
    p.height ? p.height + "p" : "source size",
    p.fps + " fps",
    p.quality,
    ...(p.sound ? [describeSound(p.sound)] : []),
  ].join(" · ");

export function start(
  project: Project,
  preset: Preset,
  allowSilent: () => boolean,
) {
  const id = crypto.randomUUID();
  const ext = preset.container;
  const job: Job = {
    id,
    title: project.title,
    projectId: project.id,
    preset,
    state: "running",
    progress: 0,
    started: Date.now(),
    name: project.title + "." + ext,
  };
  const p = structuredClone(project);
  const controller = new AbortController();
  controllers.set(id, controller);
  jobs.set(id, job);
  changed();
  const began = performance.now();
  let shown = 0;
  async function run() {
    controller.signal.throwIfAborted();
    // A compact project references the existing source fragments. Do not
    // duplicate named versions or unrelated private notes in the journal.
    const original = { ...p, notes: "", versions: undefined };
    await saveExportEntry(project.id, id, {
      id,
      name: job.name,
      title: job.title,
      projectId: project.id,
      started: job.started,
      preset,
      original,
    });
    try {
      controller.signal.throwIfAborted();
      return await exportMovie(p, preset, {
        signal: controller.signal,
        name: id,
        allowSilent,
        progress(n) {
          const now = performance.now();
          if (now - shown < 250 && n < 1) return;
          shown = now;
          const elapsed = (now - began) / 1000;
          Object.assign(job, {
            progress: n,
            eta: n > 0.02 ? (elapsed * (1 - n)) / n : undefined,
          });
          changed();
        },
      });
    } finally {
      await deleteExportEntry(project.id, id).catch(() => undefined);
    }
  }
  const task = navigator.locks
    ? navigator.locks.request(lockName(id), run)
    : run();
  void task
    .then(({ blob, report }) => {
      Object.assign(job, {
        state: "done",
        progress: 1,
        blob,
        report,
        eta: 0,
        bundle: bundleInfo(p.edit),
      });
      download(blob, job.name);
    })
    .catch((e) => {
      const cancelled = controller.signal.aborted;
      Object.assign(job, {
        state: cancelled ? "cancelled" : "failed",
        error: cancelled
          ? undefined
          : e instanceof Error
            ? e.message
            : String(e),
      });
    })
    .finally(() => {
      controllers.delete(id);
      changed();
    });
  return id;
}

export function cancel(id: string) {
  controllers.get(id)?.abort();
}
export function save(id: string) {
  const j = jobs.get(id);
  if (j?.blob) download(j.blob, j.name);
}
// Remove a finished job. Its file is released with the last reference.
export function dismiss(id: string) {
  if (jobs.get(id)?.state === "running") return;
  const job = jobs.get(id);
  if (job) void deleteExportEntry(job.projectId, id).catch(() => undefined);
  jobs.delete(id);
  // Recovery owns no file. Only remove an output this tab completed.
  if (job?.state === "done") void removeExport(id);
  changed();
}
export function get(id: string) {
  return jobs.get(id);
}
