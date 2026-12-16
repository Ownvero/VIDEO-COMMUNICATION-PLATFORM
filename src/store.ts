import { importOverrides, relink } from "./relink.ts";
import { upgradeProject } from "./legacyProject.ts";
import { remapTiming, validOffsets } from "./trackTime.ts";
import { validEffects } from "./audio.ts";
import { manifest } from "./versions.ts";
import { safeFileName } from "./filename.ts";
import { nativeStudio } from "./runtime.ts";
import { indexedPoster } from "./previewMedia.ts";
import { editedDuration } from "./demux.ts";
import { webkitSeek } from "./webkit.ts";
import { withDuration } from "./webm.ts";
import type { Edit, Mix, Project, Source, Tracks } from "./contracts.ts";
import { id, project, defaults, duration, validChapters } from "./model.ts";

const tables = [
  "projects",
  "chunks",
  "pending",
  "uploads",
  "history",
  "posters",
] as const;
type Store = (typeof tables)[number];
const database = new Promise<IDBDatabase>((resolve, reject) => {
  const req = indexedDB.open("ownvero", 1);
  req.onupgradeneeded = () =>
    tables.forEach((t) => req.result.createObjectStore(t));
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
async function transaction<T>(
  stores: Store[],
  write: boolean,
  action: (table: (name: Store) => IDBObjectStore) => IDBRequest,
  expected: Project[] = [],
): Promise<T> {
  const db = await database;
  return new Promise((resolve, reject) => {
    // Flush the media and its journal record together before acknowledging
    // a write. Older engines that ignore the options dictionary use their
    // normal durability policy. Keep failures visible to the recorder.
    const tx = db.transaction(
      stores,
      write ? "readwrite" : "readonly",
      write && stores.includes("pending")
        ? { durability: "strict" }
        : undefined,
    );
    let conflict: Error | undefined;
    const fail = () =>
      reject(conflict ?? tx.error ?? Error("Storage transaction aborted"));
    // Request errors bubble before transaction.error is populated on WebKit.
    // onabort reports the underlying DOMException once rollback is complete.
    tx.onabort = fail;
    tx.oncomplete = () => resolve(request.result);
    let request: IDBRequest;
    try {
      // Compare inside the same write transaction as every project change.
      // The check runs first, so an abort also preserves media and history.
      for (const p of expected) {
        const check = tx.objectStore("projects").get(p.id);
        check.onsuccess = () => {
          const current: Project | undefined = check.result;
          if (
            !current ||
            current.revision !== p.revision ||
            current.updated !== p.updated
          ) {
            conflict = Error(
              current
                ? "The project changed in another tab. Export an editable copy of unsaved edits, then reopen the library."
                : "The project and its media were removed in another tab. Return to the library.",
            );
            tx.abort();
          }
        };
      }
      request = action((name) => tx.objectStore(name));
    } catch (e) {
      tx.abort();
      reject(e);
    }
  });
}
// Only alternate v1 rows require conversion at read time. Keep ordinary
// metadata reads and revision comparisons unchanged.
function projectRow<T>(row: T): T {
  const p = row as Project;
  if (
    p?.edit &&
    ("offsets" in p.edit ||
      p.versions?.some((v) => "id" in v || "offsets" in v.edit))
  )
    return upgradeProject(p) as T;
  return row;
}
export async function get<T>(name: Store, key: string) {
  const item = await transaction<T | undefined>([name], false, (t) =>
    t(name).get(key),
  );
  return name === "projects" ? projectRow(item) : item;
}
export async function all<T>(name: Store) {
  const rows = await transaction<T[]>([name], false, (t) => t(name).getAll());
  return name === "projects" ? rows.map(projectRow) : rows;
}
export const put = (name: Store, key: string, value: unknown) =>
  transaction([name], true, (t) => t(name).put(value, key));
export const remove = (name: Store, key: string) =>
  transaction([name], true, (t) => t(name).delete(key));
const range = (key: string) =>
  IDBKeyRange.bound([key, 0], [key, Number.MAX_SAFE_INTEGER]);
// Some private WebKit sessions reject Blob values outright, and real macOS
// Safari can silently lose or corrupt sliced MediaRecorder Blobs persisted in
// IndexedDB across transactions. Store ArrayBuffer chunks directly on WebKit,
// and verify a full sliced-Blob round-trip on other browsers.
const partSize = 4 * 1024 * 1024;
let blobSupport: Promise<boolean> | undefined;
function isWebKitBrowser() {
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  return (
    /AppleWebKit/i.test(ua) &&
    !/Chrome|Chromium|Edg|CriOS|FxiOS|Android/i.test(ua)
  );
}
function canStoreBlobs() {
  if (isWebKitBrowser()) return (blobSupport ??= Promise.resolve(false));
  return (blobSupport ??= (async () => {
    const key = [id(), 0];
    const probe = new Blob([Uint8Array.of(120, 121)]).slice(0, 1);
    try {
      await transaction(["chunks"], true, (t) => t("chunks").put(probe, key));
      const stored = await transaction<Part | undefined>(
        ["chunks"],
        false,
        (t) => t("chunks").get(key),
      );
      await transaction(["chunks"], true, (t) => t("chunks").delete(key)).catch(
        () => {},
      );
      if (!(stored instanceof Blob) || stored.size !== 1) return false;
      const bytes = new Uint8Array(await stored.arrayBuffer());
      return bytes.length === 1 && bytes[0] === 120;
    } catch (error: any) {
      await transaction(["chunks"], true, (t) => t("chunks").delete(key)).catch(
        () => {},
      );
      if (
        error?.name === "DataCloneError" ||
        (error?.name === "UnknownError" &&
          /blob|file data/i.test(error.message))
      )
        return false;
      blobSupport = undefined;
      throw error;
    }
  })());
}

type Part = Blob | ArrayBuffer;
async function* parts(blob: Blob): AsyncGenerator<Part> {
  if (await canStoreBlobs()) {
    yield blob;
    return;
  }
  for (let at = 0; at < blob.size; at += partSize)
    yield await blob.slice(at, at + partSize).arrayBuffer();
}
const partBytes = (part: Part) =>
  part instanceof Blob ? part.size : part.byteLength;

// A copy travels with each source so out-of-order fragment writes and an
// interrupted first write on the main track cannot orphan the other tracks.
export type Take = {
  main: string;
  tracks: Tracks;
  mix?: Mix;
  markers: number[];
  takeStart: number;
  stagingOwner?: string;
};
export type Pending = {
  source: Source;
  updated: number;
  take?: Take;
  integrity?: "sha256";
};

const hashKey = (id: string, index: number) => ["fragment", id, index];
const hashes = (id: string) =>
  IDBKeyRange.bound(hashKey(id, 0), hashKey(id, Number.MAX_SAFE_INTEGER));
async function digest(part: Part) {
  const data = part instanceof Blob ? await part.arrayBuffer() : part;
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return Array.from(bytes, (n) => n.toString(16).padStart(2, "0")).join("");
}

// Imports retain the direct File path (potentially several GiB). A suspended
// recorder can deliver a single huge Blob, so cap each checksum working set.
async function* journalParts(blob: Blob, capture: boolean) {
  if (!capture) return yield* parts(blob);
  for (let i = 0; i < blob.size; i += partSize)
    yield* parts(blob.slice(i, i + partSize, blob.type));
}

function requirePending(pending: IDBObjectStore, s: Source) {
  const found = pending.get(s.id);
  found.onsuccess = () => {
    const row = found.result as Pending | undefined;
    if (!row || row.source.chunks !== s.chunks || row.source.bytes !== s.bytes)
      pending.transaction.abort();
  };
}
function consume(t: (name: Store) => IDBObjectStore, source: Source) {
  requirePending(t("pending"), source);
  t("pending").delete(source.id);
  t("history").delete(hashes(source.id));
}

// Only staging metadata is scanned on startup. The same store may contain
// multi-gigabyte upload payloads, including ArrayBuffers on WebKit.
export type LiveRecord = {
  live: true;
  source: string;
  owner: string;
  mime: string;
  id: string;
  offset: number;
  sent: number;
  within: number;
  sealed: boolean;
  discarded?: boolean;
};
export const liveKey = (id: string) => "live:" + id;
export const liveRecords = () =>
  transaction<LiveRecord[]>(["uploads"], false, (t) =>
    t("uploads").getAll(IDBKeyRange.bound("live:", "live:\uffff")),
  );
export async function fragment(id: string, index: number) {
  const value = await transaction<Part | undefined>(["chunks"], false, (t) =>
    t("chunks").get([id, index]),
  );
  if (!value) throw Error("Recording fragment unavailable.");
  const expected = await transaction<string | undefined>(
    ["history"],
    false,
    (t) => t("history").get(hashKey(id, index)),
  );
  if (expected && (await digest(value)) !== expected)
    throw Error("Recording fragment damaged.");
  return value instanceof Blob ? value : new Blob([value]);
}

// Keep a durable deletion request even if the tab closes before the server
// replies. A delayed network response cannot undo a concurrent deletion.
function markDiscarded(store: IDBObjectStore, id: string) {
  const req = store.get(liveKey(id));
  req.onsuccess = () => {
    if (req.result?.live)
      store.put({ ...req.result, discarded: true }, liveKey(id));
  };
}
export const discardLive = (id: string) =>
  transaction(["uploads"], true, (t) => {
    markDiscarded(t("uploads"), id);
    return t("uploads").count(liveKey(id));
  });
export const updateLive = (row: LiveRecord) =>
  transaction(["uploads"], true, (t) => {
    const store = t("uploads"),
      key = liveKey(row.source);
    const req = store.get(key);
    req.onsuccess = () => {
      const current: LiveRecord | undefined = req.result;
      if (!current || current.owner !== row.owner) return;
      if (current.discarded) row.discarded = true;
      store.put(row, key);
    };
    return req;
  });

export async function append(source: Source, blob: Blob, take?: Take) {
  for await (const part of journalParts(blob, !!take)) {
    const sha =
      take && globalThis.crypto?.subtle ? await digest(part) : undefined;
    const next = {
      ...source,
      chunks: source.chunks + 1,
      bytes: source.bytes + partBytes(part),
    };
    const owner =
      !source.chunks && take?.main === source.id && take.stagingOwner;
    const stores: Store[] = ["chunks", "pending", "history"];
    if (owner) stores.push("uploads");
    await transaction(stores, true, (t) => {
      if (owner)
        t("uploads").add(
          {
            live: true,
            source: source.id,
            owner,
            mime: source.mime,
            id: "",
            offset: 0,
            sent: 0,
            within: 0,
            sealed: false,
          } satisfies LiveRecord,
          liveKey(source.id),
        );
      if (source.chunks) requirePending(t("pending"), source);
      if (sha) t("history").add(sha, hashKey(next.id, source.chunks));
      t("chunks").add(part, [next.id, source.chunks]);
      return t("pending").put(
        {
          source: next,
          updated: Date.now(),
          take,
          integrity: sha ? "sha256" : undefined,
        },
        next.id,
      );
    });
    Object.assign(source, next);
  }
}
// Stop at the first gap. Never splice later packets across missing data.
// Reads do not need a writer lock. settlePending checks ownership again.
export async function verifiedFragments(row: Pending, prefix = false) {
  const { source: s } = row;
  if (!row.integrity && !prefix) return media(s);
  const parts: Blob[] = [];
  for (let i = 0; i < s.chunks; i++) {
    const [part, expected] = await Promise.all([
      transaction<Part | undefined>(["chunks"], false, (t) =>
        t("chunks").get([s.id, i]),
      ),
      row.integrity
        ? transaction<string | undefined>(["history"], false, (t) =>
            t("history").get(hashKey(s.id, i)),
          )
        : Promise.resolve(undefined),
    ]);
    if (!part || (row.integrity && (!expected || (await digest(part)) !== expected))) {
      if (prefix && parts.length) break;
      throw Error(
        "Fragment " +
          (i + 1) +
          " is missing or damaged. The originals are unchanged. Save the intact beginning if available.",
      );
    }
    parts.push(part instanceof Blob ? part : new Blob([part]));
  }
  const file = new Blob(parts, { type: s.mime });
  if (!prefix && file.size !== s.bytes)
    throw Error("Recording length changed. Fragments retained.");
  return file;
}
export async function media(s: Source) {
  let chunks: Blob[];
  // A failed probe (for example a full disk) must never block existing reads.
  if (await canStoreBlobs().catch(() => false)) {
    chunks = await transaction<Blob[]>(["chunks"], false, (t) =>
      t("chunks").getAll(range(s.id)),
    );
  } else {
    chunks = [];
    // Avoid getAll returning every binary buffer to the JS heap together.
    await transaction(["chunks"], false, (t) => {
      const request = t("chunks").openCursor(range(s.id));
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        chunks.push(
          cursor.value instanceof Blob
            ? cursor.value
            : new Blob([cursor.value]),
        );
        cursor.continue();
      };
      return request;
    });
  }
  if (chunks.length !== s.chunks || !chunks.length)
    throw Error("Missing media fragments");
  const file = new Blob(chunks, { type: s.mime });
  if (file.size !== (s.storedBytes ?? s.bytes) || file.size < s.bytes)
    throw Error("Missing media fragments or incorrect media length");
  return file.size === s.bytes ? file : file.slice(0, s.bytes, s.mime);
}
export async function playable(s: Source) {
  return withDuration(await media(s), s.duration);
}
// A second tab can still display "Discard" after the first tab has recovered
// this take. Check ownership *inside* the same transaction as every change.
// A stale action must never delete chunks now referenced by a saved project.
export async function settlePending(
  rows: Pending[],
  project?: Project,
  undo?: Edit,
) {
  let stale = false;
  try {
    await transaction(
      ["pending", "projects", "chunks", "posters", "history", "uploads"],
      true,
      (t) => {
        const pending = t("pending");
        for (const { source, updated } of rows) {
          const check = pending.get(source.id);
          check.onsuccess = () => {
            const current: Pending | undefined = check.result;
            if (
              current?.updated !== updated ||
              current.source.bytes !== source.bytes ||
              current.source.chunks !== source.chunks
            ) {
              stale = true;
              pending.transaction.abort();
            }
          };
          pending.delete(source.id);
          t("history").delete(hashes(source.id));
          if (!project) {
            markDiscarded(t("uploads"), source.id);
            t("chunks").delete(range(source.id));
            t("posters").delete(source.id);
          }
        }
        if (project && undo) t("history").put([undo], project.id);
        return project
          ? t("projects").add(project, project.id)
          : pending.count();
      },
    );
  } catch (error) {
    if (stale)
      throw Error(
        "These fragments changed in another tab. Reload the library to see the latest recording.",
      );
    throw error;
  }
}
export async function discard(s: Source) {
  await transaction(["chunks", "pending", "posters", "history"], true, (t) => {
    requirePending(t("pending"), s);
    t("history").delete(hashes(s.id));
    t("chunks").delete(range(s.id));
    t("posters").delete(s.id);
    return t("pending").delete(s.id);
  });
}
export async function erase(p: Project) {
  await transaction(
    ["projects", "chunks", "posters", "history", "uploads"],
    true,
    (t) => {
      for (const s of p.sources) {
        markDiscarded(t("uploads"), s.id);
        t("chunks").delete(range(s.id));
        t("posters").delete(s.id);
      }
      t("history").delete(p.id);
      t("history").delete(exportRange(p.id));
      t("uploads").delete(uploadParts(p.id));
      t("uploads").delete(p.id);
      return t("projects").delete(p.id);
    },
    [p],
  );
}
export const save = (p: Project) =>
  transaction(["projects", "pending", "history"], true, (t) => {
    for (const s of p.sources) consume(t, s);
    if (p.folder) {
      // A long import can finish after its destination was removed in
      // another tab. Keep the completed media in the root of the library.
      const read = t("history").get(foldersKey);
      read.onsuccess = () => {
        const folders: Folder[] = read.result ?? [];
        if (!folders.some((f) => f.id === p.folder)) delete p.folder;
        t("projects").add(p, p.id);
      };
      return read;
    }
    return t("projects").add(p, p.id);
  });
export function event(target: HTMLMediaElement, name: string, timeout = 12000) {
  return new Promise<void>((resolve, reject) => {
    const clear = () => {
      clearTimeout(timer);
      target.removeEventListener(name, done);
      target.removeEventListener("error", fail);
    };
    const fail = () => {
      clear();
      reject(Error("Media could not be decoded. Try a playable WebM or MP4."));
    };
    const done = () => {
      clear();
      resolve();
    };
    target.addEventListener(name, done);
    target.addEventListener("error", fail);
    const timer = setTimeout(fail, timeout);
  });
}
export const seek = nativeStudio ? webkitSeek(seekToPosition) : seekToPosition;
async function seekToPosition(v: HTMLVideoElement, t: number) {
  if (Math.abs(v.currentTime - t) < 0.0001 && v.readyState >= 2) return;
  const wait = event(v, "seeked");
  v.currentTime = t;
  await wait;
}
export async function inspect(blob: Blob, s: Source, storePoster = true) {
  const view = await indexedPoster(blob, s);
  if (view) {
    if (storePoster) await put("posters", s.id, view);
    return view;
  }
  const v = document.createElement("video");
  const url = URL.createObjectURL(blob);
  v.muted = true;
  v.playsInline = true;
  try {
    v.src = url;
    await event(v, "loadeddata");
    if (!Number.isFinite(v.duration)) {
      try {
        await seek(v, 1e7);
      } catch {
        if (!s.duration) throw Error("No playable duration found.");
      }
    }
    if (Number.isFinite(v.duration) && v.duration > 0)
      s.duration = await editedDuration(blob, v.duration).catch(
        () => v.duration,
      );
    if (!(s.duration > 0)) throw Error("Recording was too short to read.");
    s.width = v.videoWidth;
    s.height = v.videoHeight;
    if (!s.width) return;
    await seek(v, Math.min(s.duration * 0.15, 0.7));
    const c = document.createElement("canvas");
    c.width = 480;
    c.height = Math.round((480 * s.height) / s.width);
    c.getContext("2d")!.drawImage(v, 0, 0, c.width, c.height);
    const poster = c.toDataURL("image/jpeg", 0.8);
    if (storePoster) await put("posters", s.id, poster);
    return poster;
  } finally {
    v.removeAttribute("src");
    v.load();
    URL.revokeObjectURL(url);
  }
}
function fileSource(file: File) {
  const mime =
    file.type || (/\.webm$/i.test(file.name) ? "video/webm" : "video/mp4");
  const s: Source = {
    id: id(),
    name: file.name.replace(/\.[^.]*$/, "") || "Imported clip",
    mime,
    width: 0,
    height: 0,
    duration: 0,
    bytes: 0,
    chunks: 0,
  };
  return s;
}
export async function importSource(file: File) {
  const s = fileSource(file);
  await inspect(file, s);
  await append(s, file);
  return s;
}
export function sourceMissing(s: Source) {
  return transaction<number>(["chunks"], false, (t) =>
    t("chunks").count(range(s.id)),
  ).then((count) => !count || count !== s.chunks);
}
export async function relinkFile(
  p: Project,
  history: Edit[],
  source: Source,
  file: File,
  repair: boolean,
) {
  const direct = await canStoreBlobs();
  const s = {
    ...fileSource(file),
    chunks: direct ? 1 : Math.ceil(file.size / partSize),
    bytes: file.size,
  };
  const poster = await inspect(file, s, false);
  const result = relink(p, history, source.id, s, repair);
  result.project.revision = id();
  let stale = false;
  // A replacement too large for one IDB write is journalled as a separate
  // pending source. The final transaction consumes it with the edit.
  if (!direct) await append({ ...s, chunks: 0, bytes: 0 }, file);
  try {
    await transaction(
      ["projects", "chunks", "posters", "history", "pending"],
      true,
      (t) => {
        if (direct) t("chunks").add(file, [s.id, 0]);
        else {
          const staged = t("pending").get(s.id);
          staged.onsuccess = () => {
            if (staged.result?.source.chunks !== s.chunks) {
              stale = true;
              t("pending").transaction.abort();
            }
          };
          t("pending").delete(s.id);
        }
        if (poster) t("posters").put(poster, s.id);
        if (repair) {
          // Preserve any remaining fragments for manual recovery.
          let count = 0,
            bytes = 0;
          const chunks = t("chunks").openCursor(range(source.id));
          chunks.onsuccess = () => {
            const cursor = chunks.result;
            if (cursor) {
              count++;
              bytes += partBytes(cursor.value);
              cursor.continue();
              return;
            }
            if (count === source.chunks) {
              stale = true;
              t("chunks").transaction.abort();
            } else if (count) {
              const partial = {
                ...source,
                storedBytes: undefined,
                chunks: count,
                tracks: undefined,
                bytes,
              };
              t("pending").add(
                { source: partial, updated: Date.now() },
                source.id,
              );
            } else {
              t("posters").delete(source.id);
            }
          };
        }
        t("history").put(result.history, p.id);
        return t("projects").put(result.project, p.id);
      },
      [p],
    );
  } catch (e) {
    if (stale)
      throw Error(
        "The project changed in another tab. Reopen it before relinking.",
      );
    throw e;
  }
  return result;
}

export function download(file: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(file);
  a.download = safeFileName(name);
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
// Length-prefixed UTF-8 manifest followed by the original sources in order.
export async function pack(p: Project) {
  const header = manifest(p);
  const size = new DataView(new ArrayBuffer(4));
  size.setUint32(0, header.length);
  return new Blob(
    ["OVR1", size, header, ...(await Promise.all(p.sources.map(media)))],
    { type: "application/octet-stream" },
  );
}
function validateEdit(edit: Edit) {
  const l = edit.layout;
  if (
    !Array.isArray(edit.clips) ||
    !edit.clips.length ||
    edit.clips.length > 10000 ||
    ![l.title, l.background].every((x) => typeof x === "string") ||
    ![l.gain, l.padding, l.radius, l.ratio].every(
      (x) => Number.isFinite(x) && x >= 0,
    ) ||
    l.gain > 1 ||
    (l.effects !== undefined && !validEffects(l.effects)) ||
    (l.fade !== undefined &&
      (!Number.isFinite(l.fade) || l.fade < 0 || l.fade > 2)) ||
    (edit.chapters !== undefined &&
      !validChapters(edit.chapters, duration(edit.clips))) ||
    (l.mix !== undefined &&
      (!l.mix ||
        ![l.mix.x, l.mix.y, l.mix.size].every(
          (v) => Number.isFinite(v) && v >= 0 && v <= 100,
        ) ||
        ![l.mix.mic, l.mix.system].every(
          (v) => Number.isFinite(v) && v >= 0 && v <= 1,
        ) ||
        (l.mix.offsets !== undefined && !validOffsets(l.mix.offsets)) ||
        (l.mix.shape !== undefined &&
          !["circle", "rounded", "square"].includes(l.mix.shape)) ||
        (l.mix.mirror !== undefined && typeof l.mix.mirror !== "boolean") ||
        (l.mix.shadow !== undefined && typeof l.mix.shadow !== "boolean") ||
        typeof l.mix.square !== "boolean")) ||
    typeof l.captions !== "boolean" ||
    l.padding > 35 ||
    l.radius > 100 ||
    l.ratio > 4 ||
    (l.ratio > 0 && l.ratio < 0.2) ||
    !/^#[0-9a-f]{6}$/i.test(l.background) ||
    (l.gradient !== undefined &&
      (typeof l.gradient !== "string" ||
        !/^#[0-9a-f]{6}$/i.test(l.gradient))) ||
    (l.border !== undefined && typeof l.border !== "boolean") ||
    (l.captionStyle !== undefined &&
      !["Paper", "Classic", "Highlight", "Modern", "Karaoke"].includes(
        l.captionStyle,
      )) ||
    (l.captionPosition !== undefined &&
      !["bottom", "top"].includes(l.captionPosition)) ||
    (l.captionScale !== undefined &&
      (!Number.isFinite(l.captionScale) ||
        l.captionScale < 0.5 ||
        l.captionScale > 2)) ||
    (l.titleStyle !== undefined &&
      !["Classic", "Paper", "Highlight", "Minimal"].includes(l.titleStyle)) ||
    (l.titlePosition !== undefined &&
      !["top", "center", "bottom"].includes(l.titlePosition)) ||
    !Array.isArray(l.masks) ||
    l.masks.length > 100 ||
    l.masks.some(
      (m) =>
        ![m.x, m.y, m.w, m.h].every(
          (x) => Number.isFinite(x) && x >= 0 && x <= 1,
        ),
    ) ||
    !Array.isArray(edit.cues) ||
    edit.cues.some(
      (c) =>
        !Number.isFinite(c.start) ||
        !Number.isFinite(c.end) ||
        typeof c.text !== "string",
    )
  )
    throw Error("Invalid project data");
}
export async function unpack(file: File) {
  const size = new DataView(await file.slice(0, 8).arrayBuffer());
  const n = size.getUint32(4);
  if (size.getUint32(0) !== 0x4f565231 || n > 8e6)
    throw Error("Invalid project header");
  let p: Project = JSON.parse(await file.slice(8, 8 + n).text());
  if (
    p.version !== 1 ||
    !Array.isArray(p.sources) ||
    !p.sources.length ||
    p.sources.length > 100 ||
    !p.sources.every((s) => typeof s.id === "string" && !!s.id) ||
    new Set(p.sources.map((s) => s.id)).size !== p.sources.length ||
    !Array.isArray(p.tags) ||
    ![p.title, p.notes, ...p.tags].every((v) => typeof v === "string")
  )
    throw Error("Invalid project data");
  p = upgradeProject(p);
  for (const edit of [p.edit, ...(p.versions ?? []).map((v) => v.edit)])
    validateEdit(edit);
  const sources: Source[] = [];
  let offset = 8 + n;
  try {
    for (const s of p.sources) {
      if (
        !Number.isSafeInteger(s.bytes) ||
        s.bytes < 1 ||
        typeof s.name !== "string" ||
        !/^(audio|video)\/[\w.+-]+(?:;.*)?$/.test(s.mime)
      )
        throw Error("Invalid media descriptor");
      const copy = await importSource(
        new File([file.slice(offset, offset + s.bytes)], s.name + ".media", {
          type: s.mime,
        }),
      );
      sources.push(copy);
      offset += s.bytes;
    }
    if (offset !== file.size) throw Error("Project size mismatch");
    for (const [i, src] of p.sources.entries()) {
      if (!src.tracks) continue;
      const links: NonNullable<Source["tracks"]> = {};
      for (const key of ["mic", "system", "camera"] as const) {
        if (!src.tracks[key]) continue;
        const k = p.sources.findIndex((s) => s.id === src.tracks![key]);
        if (
          k < 0 ||
          p.sources[k].tracks ||
          !!sources[k].width !== (key === "camera")
        )
          throw Error("Invalid linked track");
        links[key] = sources[k].id;
      }
      sources[i].tracks = links;
    }
    const ids = new Map(p.sources.map((s, i) => [s.id, sources[i].id]));
    function remap(edit: Edit): Edit {
      const clips = edit.clips.map((c) => {
        const s = sources[p.sources.findIndex((src) => src.id === c.source)];
        if (
          !s ||
          !Number.isFinite(c.start) ||
          !Number.isFinite(c.end) ||
          c.start < 0 ||
          c.end <= c.start ||
          c.end > s.duration + 0.1
        )
          throw Error("Invalid clip");
        if (
          c.focus !== undefined &&
          (!Array.isArray(c.focus) ||
            c.focus.length > 1000 ||
            c.focus.some(
              (k, i) =>
                ![k.at, k.x, k.y, k.scale].every(Number.isFinite) ||
                k.at < 0 ||
                k.x < 0 ||
                k.x > 100 ||
                k.y < 0 ||
                k.y > 100 ||
                k.scale < 1 ||
                k.scale > 4 ||
                (i > 0 && k.at <= c.focus![i - 1].at),
            ))
        )
          throw Error("Invalid zoom keyframes");
        if (
          c.cameraLayout !== undefined &&
          !["bubble", "split", "full", "hidden"].includes(c.cameraLayout)
        )
          throw Error("Invalid clip camera layout");
        if (
          c.transition !== undefined &&
          !["none", "fade", "zoom", "slide"].includes(c.transition)
        )
          throw Error("Invalid clip transition");
        return {
          id: id(),
          source: s.id,
          start: c.start,
          end: c.end,
          focus: c.focus,
          ...(c.cameraLayout ? { cameraLayout: c.cameraLayout } : {}),
          ...(c.transition ? { transition: c.transition } : {}),
        };
      });
      return {
        clips,
        trackOverrides: importOverrides(
          edit.trackOverrides,
          p.sources,
          sources,
        ),
        chapters: edit.chapters,
        cues: edit.cues,
        layout: remapTiming({ ...defaults, ...edit.layout }, ids),
      };
    }
    const copy = {
      ...project(sources[0]),
      title: p.title,
      notes: p.notes,
      tags: p.tags,
      sources,
      edit: remap(p.edit),
      versions: p.versions?.map(({ name, created, edit }) => ({
        name,
        created,
        edit: remap(edit),
      })),
    };
    // importFiles commits once, after assigning the destination folder.
    return copy;
  } catch (e) {
    await Promise.all(sources.map(discard));
    throw e;
  }
}

// Keep the existing v1 object stores so previous installations can upgrade
// without blocking other tabs on a schema change. Project IDs are UUIDs.
export type Folder = { id: string; name: string };
export const foldersKey = "@ownvero/folders";
// Match both the visible folder list and the affected project revisions
// inside one transaction. Otherwise a stale rename or delete can lose a
// newer folder, or leave a recording linked to a folder that no longer exists.
export async function organize(
  rows: Project[],
  expected: Folder[],
  next?: Folder[],
) {
  let conflict = false;
  try {
    await transaction(
      ["projects", "history"],
      true,
      (t) => {
        const history = t("history"),
          projects = t("projects");
        const current = history.get(foldersKey);
        const reject = () => {
          conflict = true;
          history.transaction.abort();
        };
        current.onsuccess = () => {
          const folders: Folder[] = current.result ?? [];
          if (
            folders.length !== expected.length ||
            folders.some(
              (f, i) => f.id !== expected[i].id || f.name !== expected[i].name,
            )
          )
            reject();
        };
        if (next) {
          const removed = new Set(
            expected
              .filter((f) => !next.some((n) => n.id === f.id))
              .map((f) => f.id),
          );
          if (removed.size) {
            // A project newly moved here may be absent from the caller's
            // snapshot. Refuse the stale delete, including an empty-folder delete.
            const moving = new Set(rows.map((row) => row.id));
            const all = projects.getAll();
            all.onsuccess = () => {
              if (
                all.result.some(
                  (p: Project) =>
                    p.folder && removed.has(p.folder) && !moving.has(p.id),
                )
              )
                reject();
            };
          }
          history.put(next, foldersKey);
        }
        for (const row of rows)
          projects.put({ ...row, revision: id() }, row.id);
        return projects.count();
      },
      rows,
    );
  } catch (error) {
    if (conflict)
      throw Error(
        "Folders changed in another tab. Review the refreshed library and try again.",
      );
    throw error;
  }
}
export function saveEdit(
  p: Project,
  undo: Project["edit"][],
  previous?: Project,
) {
  return transaction(
    ["projects", "history", "pending"],
    true,
    (t) => {
      t("history").put(undo, p.id);
      for (const s of p.sources)
        if (!previous?.sources.some((before) => before.id === s.id))
          consume(t, s);
      return t("projects").put(p, p.id);
    },
    previous ? [previous] : [],
  );
}

// Compound keys keep crash recovery snapshots separate from per-project
// undo history and folder names without upgrading a live IndexedDB database.
const exportRange = (id?: string) => {
  const prefix = id === undefined ? ["export"] : ["export", id];
  return IDBKeyRange.bound(prefix, [...prefix, []], false, true);
};
export const exportEntries = <T>() =>
  transaction<T[]>(["history"], false, (t) =>
    t("history").getAll(exportRange()),
  );
export const saveExportEntry = (project: string, id: string, entry: unknown) =>
  transaction(["history"], true, (t) =>
    t("history").put(entry, ["export", project, id]),
  );
export const deleteExportEntry = (project: string, id: string) =>
  transaction(["history"], true, (t) =>
    t("history").delete(["export", project, id]),
  );

// The upload record owns its parts. Always check the ID inside the same
// transaction, so a stale tab cannot replace or discard another upload.
const uploadParts = (project: string) =>
  IDBKeyRange.bound([project], [project, []], false, true);
export type UploadFile = Blob | { size: number; ready: boolean };
export function removeUpload(project: string, id: string) {
  return transaction(["uploads"], true, (t) => {
    const store = t("uploads");
    const found = store.get(project);
    found.onsuccess = () => {
      if (found.result?.id !== id) return;
      store.delete(uploadParts(project));
      store.delete(project);
    };
    return found;
  });
}
export async function stageUpload(
  project: string,
  job: { id: string; file: Blob },
  signal: AbortSignal,
) {
  const { id, file } = job;
  const direct = await canStoreBlobs();
  const header = (ready: boolean) => ({
    ...job,
    file: { size: file.size, ready },
  });
  await transaction(["uploads"], true, (t) =>
    t("uploads").add(direct ? job : header(false), project),
  );
  if (direct) return;
  try {
    let index = 0;
    for await (const part of parts(file)) {
      signal.throwIfAborted();
      const last = (index + 1) * partSize >= file.size;
      await transaction(["uploads"], true, (t) => {
        const store = t("uploads");
        const current = store.get(project);
        current.onsuccess = () => {
          if (current.result?.id !== id) return store.transaction.abort();
          store.add(part, [project, id, index]);
          if (last) store.put(header(true), project);
        };
        return current;
      });
      index++;
    }
  } catch (error) {
    await removeUpload(project, id);
    throw error;
  }
}
export async function uploadPart(
  project: string,
  job: { id: string; file: UploadFile },
  offset: number,
) {
  const type = "application/octet-stream";
  if (job.file instanceof Blob)
    return job.file.slice(offset, offset + partSize, type);
  const bytes = await transaction<ArrayBuffer | undefined>(
    ["uploads"],
    false,
    (t) => t("uploads").get([project, job.id, Math.floor(offset / partSize)]),
  );
  if (!bytes)
    throw Error("Missing upload data. Discard this upload and publish again.");
  return new Blob([bytes]).slice(offset % partSize, undefined, type);
}
