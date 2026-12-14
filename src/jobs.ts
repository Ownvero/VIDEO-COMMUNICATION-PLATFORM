// Background export jobs. A job keeps a snapshot of the project, so editing
// can continue while it renders. Running jobs are journalled in local
// storage; after a closed tab or crash the next visit lists them as
// interrupted, removes their partial files and offers to start again.
import type { Project } from "./contracts.ts";
import { describeSound } from "./sound.ts";
import { exportMovie, type Preset, type Report } from "./exporter.ts";
import { clearExports, lockedExports, removeExport } from "./sink.ts";
import { download } from "./store.ts";
import { exportBundle } from "./stills.ts";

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
  edit?: Project["edit"]; // snapshot for the captions bundle; not journalled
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
function journal(): Entry[] {
  try {
    const rows = JSON.parse(localStorage.getItem(journalKey) || "[]");
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}
// The journal is shared by every tab: keep entries this page neither started
// nor took over as interrupted.
const ours = new Set<string>();
function record() {
  const others = journal().filter((e) => !ours.has(e.id) && !jobs.has(e.id));
  const running = [...jobs.values()]
    .filter((j) => j.state === "running")
    .map(({ id, title, projectId, preset, started, name }) => ({
      id,
      title,
      projectId,
      preset,
      started,
      name,
    }));
  try {
    localStorage.setItem(journalKey, JSON.stringify([...others, ...running]));
  } catch {
    // Storage full: the job still runs; only crash detection is lost.
  }
}

let recovered = false;
// Call once per page. Lists jobs another page lifetime left running.
export async function recover() {
  if (recovered) return;
  recovered = true;
  // A job whose file another open tab still holds is running there.
  const elsewhere = await lockedExports();
  for (const e of journal())
    if (!jobs.has(e.id) && !elsewhere.has(e.id))
      jobs.set(e.id, {
        ...e,
        state: "interrupted",
        progress: 0,
        error: "Studio closed before this export finished. Nothing was saved.",
      });
  record();
  changed();
  const active = new Set(
    [...jobs.values()].filter((j) => j.state === "running").map((j) => j.id),
  );
  await clearExports(active).catch(() => []);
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
  job.edit = p.edit;
  const controller = new AbortController();
  ours.add(id);
  controllers.set(id, controller);
  jobs.set(id, job);
  record();
  changed();
  const began = performance.now();
  let shown = 0;
  void exportMovie(p, preset, {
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
  })
    .then(({ blob, report }) => {
      Object.assign(job, { state: "done", progress: 1, blob, report, eta: 0 });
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
      record();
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
// The movie with its SRT and VTT captions and chapter list in one ZIP.
export async function saveBundle(id: string) {
  const j = jobs.get(id);
  if (!j?.blob || !j.edit) return;
  const blob = await exportBundle(j.blob, j.name, j.edit);
  const dot = j.name.lastIndexOf(".");
  download(blob, (dot > 0 ? j.name.slice(0, dot) : j.name) + ".zip");
}
export const bundled = (j: Job) =>
  !!j.edit && (j.edit.cues.length > 0 || (j.edit.chapters?.length ?? 0) > 0);
// Remove a finished job. Its file is released with the last reference.
export function dismiss(id: string) {
  if (jobs.get(id)?.state === "running") return;
  jobs.delete(id);
  void removeExport(id);
  record();
  changed();
}
export function get(id: string) {
  return jobs.get(id);
}
