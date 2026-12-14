import { safeFileName } from "./filename.ts";
import { nativeStudio } from "./runtime.ts";
import { webkitSeek } from "./webkit.ts";
import { withDuration } from "./webm.ts";
import type { Edit, Project, Source } from "./contracts.ts";
import {
  id,
  project,
  defaults,
  duration,
  validChapters,
  validOffsets,
  maxVersions,
} from "./model.ts";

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
): Promise<T> {
  const db = await database;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, write ? "readwrite" : "readonly");
    tx.onabort = () => reject(tx.error || Error("Storage transaction aborted"));
    tx.onerror = () => reject(tx.error);
    tx.oncomplete = () => resolve(request.result);
    let request: IDBRequest;
    try {
      request = action((name) => tx.objectStore(name));
    } catch (e) {
      tx.abort();
      reject(e);
    }
  });
}
export const get = <T>(name: Store, key: string) =>
  transaction<T | undefined>([name], false, (t) => t(name).get(key));
export const all = <T>(name: Store) =>
  transaction<T[]>([name], false, (t) => t(name).getAll());
export const put = (name: Store, key: string, value: unknown) =>
  transaction([name], true, (t) => t(name).put(value, key));
export const remove = (name: Store, key: string) =>
  transaction([name], true, (t) => t(name).delete(key));
const range = (key: string) =>
  IDBKeyRange.bound([key, 0], [key, Number.MAX_SAFE_INTEGER]);
export type Pending = { source: Source; updated: number };
export async function append(source: Source, blob: Blob) {
  const next = {
    ...source,
    chunks: source.chunks + 1,
    bytes: source.bytes + blob.size,
  };
  await transaction(["chunks", "pending"], true, (t) => {
    t("chunks").add(blob, [next.id, source.chunks]);
    return t("pending").put({ source: next, updated: Date.now() }, next.id);
  });
  Object.assign(source, next);
}
export const fragment = (source: string, index: number) =>
  transaction<Blob | undefined>(["chunks"], false, (t) =>
    t("chunks").get([source, index]),
  );
export async function media(s: Source) {
  const chunks = await transaction<Blob[]>(["chunks"], false, (t) =>
    t("chunks").getAll(range(s.id)),
  );
  if (chunks.length !== s.chunks || !chunks.length)
    throw Error("Missing media fragments");
  return new Blob(chunks, { type: s.mime });
}
export async function playable(s: Source) {
  return withDuration(await media(s), s.duration);
}
export async function discard(s: Source) {
  await transaction(["chunks", "pending", "posters"], true, (t) => {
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
        t("chunks").delete(range(s.id));
        t("posters").delete(s.id);
      }
      t("history").delete(p.id);
      t("uploads").delete(p.id);
      return t("projects").delete(p.id);
    },
  );
}
export const save = (p: Project) =>
  transaction(["projects", "pending"], true, (t) => {
    for (const s of p.sources) t("pending").delete(s.id);
    return t("projects").put(p, p.id);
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
export async function inspect(blob: Blob, s: Source) {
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
    if (Number.isFinite(v.duration) && v.duration > 0) s.duration = v.duration;
    if (!(s.duration > 0)) throw Error("Recording was too short to read.");
    s.width = v.videoWidth;
    s.height = v.videoHeight;
    if (!s.width) return;
    await seek(v, Math.min(s.duration * 0.15, 0.7));
    const c = document.createElement("canvas");
    c.width = 480;
    c.height = Math.round((480 * s.height) / s.width);
    c.getContext("2d")!.drawImage(v, 0, 0, c.width, c.height);
    await put("posters", s.id, c.toDataURL("image/jpeg", 0.8));
  } finally {
    v.removeAttribute("src");
    v.load();
    URL.revokeObjectURL(url);
  }
}
export async function finish(s: Source) {
  const blob = await media(s);
  await inspect(blob, s);
  const p = project(s);
  await save(p);
  return p;
}
export async function importSource(file: File) {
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
  await inspect(file, s);
  await append(s, file);
  return s;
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
  const header = new TextEncoder().encode(JSON.stringify(p));
  const size = new DataView(new ArrayBuffer(4));
  size.setUint32(0, header.length);
  return new Blob(
    ["OVR1", size, header, ...(await Promise.all(p.sources.map(media)))],
    { type: "application/octet-stream" },
  );
}
// Layout, captions and chapters of an imported edit. Clips are checked
// against the imported sources separately.
function validEdit(e: Edit) {
  const l = e.layout;
  if (!l || typeof l !== "object" || !Array.isArray(e.clips)) return false;
  return !(
    ![l.title, l.background].every(
      (x) => typeof x === "string",
    ) ||
    ![l.gain, l.padding, l.radius, l.ratio].every(
      (x) => Number.isFinite(x) && x >= 0,
    ) ||
    l.gain > 1 ||
    (l.fade !== undefined &&
      (!Number.isFinite(l.fade) || l.fade < 0 || l.fade > 2)) ||
    (e.chapters !== undefined &&
      !validChapters(e.chapters, duration(e.clips))) ||
    (l.mix !== undefined &&
      (!l.mix ||
        ![l.mix.x, l.mix.y, l.mix.size].every(
          (v) => Number.isFinite(v) && v >= 0 && v <= 100,
        ) ||
        ![l.mix.mic, l.mix.system].every(
          (v) => Number.isFinite(v) && v >= 0 && v <= 1,
        ) ||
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
      !["Paper", "Classic", "Highlight"].includes(l.captionStyle)) ||
    !Array.isArray(l.masks) ||
    l.masks.length > 100 ||
    l.masks.some(
      (m) =>
        ![m.x, m.y, m.w, m.h].every(
          (x) => Number.isFinite(x) && x >= 0 && x <= 1,
        ),
    ) ||
    !Array.isArray(e.cues) ||
    e.cues.some(
      (c) =>
        !Number.isFinite(c.start) ||
        !Number.isFinite(c.end) ||
        typeof c.text !== "string",
    )
  );
}
export async function unpack(file: File) {
  const size = new DataView(await file.slice(0, 8).arrayBuffer());
  const n = size.getUint32(4);
  if (size.getUint32(0) !== 0x4f565231 || n > 8e6)
    throw Error("Invalid project header");
  const p: Project = JSON.parse(await file.slice(8, 8 + n).text());
  if (
    p.version !== 1 ||
    !Array.isArray(p.sources) ||
    !p.sources.length ||
    p.sources.length > 100 ||
    !p.edit?.clips?.length ||
    p.edit.clips.length > 10000 ||
    ![p.title, p.notes, ...(Array.isArray(p.tags) ? p.tags : [0])].every(
      (x) => typeof x === "string",
    ) ||
    !validEdit(p.edit) ||
    (p.versions !== undefined &&
      (!Array.isArray(p.versions) ||
        p.versions.length > maxVersions ||
        p.versions.some(
          (v) =>
            !v ||
            typeof v.name !== "string" ||
            v.name.length > 80 ||
            !Number.isFinite(v.created) ||
            !v.edit?.clips?.length ||
            v.edit.clips.length > 10000 ||
            !validEdit(v.edit),
        )))
  )
    throw Error("Invalid project data");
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
    const ids = new Map(p.sources.map((src, i) => [src.id, sources[i].id]));
    const remap = (e: Edit): Edit => {
      if (!validOffsets(e.offsets, new Set(ids.keys())))
        throw Error("Invalid track offsets");
      const clips = e.clips.map((c) => {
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
        return {
          id: id(),
          source: s.id,
          start: c.start,
          end: c.end,
          focus: c.focus,
        };
      });
      const offsets = e.offsets
        ? Object.fromEntries(
            Object.entries(e.offsets).map(([k, v]) => [ids.get(k)!, v]),
          )
        : undefined;
      return {
        clips,
        chapters: e.chapters,
        cues: e.cues,
        layout: { ...defaults, ...e.layout },
        ...(offsets ? { offsets } : {}),
      };
    };
    const edit = remap(p.edit);
    const versions = p.versions?.map((v) => ({
      id: id(),
      name: v.name,
      created: v.created,
      edit: remap(v.edit),
    }));
    const copy = {
      ...project(sources[0]),
      title: p.title,
      notes: p.notes,
      tags: p.tags,
      sources,
      edit,
      ...(versions?.length ? { versions } : {}),
    };
    await save(copy);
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
export function organize(rows: Project[], folders?: Folder[]) {
  return transaction(["projects", "history"], true, (t) => {
    if (folders) t("history").put(folders, foldersKey);
    for (const row of rows) t("projects").put(row, row.id);
    return t("projects").count();
  });
}
export function saveEdit(p: Project, undo: Project["edit"][]) {
  return transaction(["projects", "history", "pending"], true, (t) => {
    t("history").put(undo, p.id);
    for (const s of p.sources) t("pending").delete(s.id);
    return t("projects").put(p, p.id);
  });
}

// Replace a source's media with another file while keeping its id, so clips,
// linked tracks, offsets and versions stay valid. Refused when the new file is
// shorter than any clip or version needs, or swaps video for audio.
export async function relink(p: Project, sourceId: string, file: File) {
  const old = p.sources.find((s) => s.id === sourceId);
  if (!old) throw Error("This source is no longer in the project.");
  const probe: Source = {
    ...old,
    id: id(),
    mime:
      file.type ||
      (/\.webm$/i.test(file.name)
        ? "video/webm"
        : /\.(m4a|mp3|wav)$/i.test(file.name)
          ? "audio/" + file.name.split(".").pop()!.toLowerCase()
          : "video/mp4"),
    duration: 0,
  };
  try {
    await inspect(file, probe);
    const needed = Math.max(
      0,
      ...[p.edit, ...(p.versions ?? []).map((v) => v.edit)].flatMap((e) =>
        e.clips.filter((c) => c.source === sourceId).map((c) => c.end),
      ),
    );
    if (probe.duration + 0.1 < needed)
      throw Error(
        "This file is " +
          probe.duration.toFixed(2) +
          " s long, but the edit uses this source up to " +
          needed.toFixed(2) +
          " s. Choose the full recording.",
      );
    if (!!probe.width !== !!old.width)
      throw Error(
        old.width
          ? "This source needs a file with video."
          : "This source is an audio track. Choose an audio file.",
      );
    const poster = await get<string>("posters", probe.id);
    const next: Source = {
      ...old,
      name: file.name.replace(/\.[^.]*$/, "") || old.name,
      mime: probe.mime,
      width: probe.width,
      height: probe.height,
      duration: probe.duration,
      bytes: file.size,
      chunks: 1,
    };
    await transaction(["chunks", "posters", "projects", "pending"], true, (t) => {
      t("chunks").delete(range(sourceId));
      t("chunks").add(file, [sourceId, 0]);
      t("pending").delete(sourceId);
      if (poster) t("posters").put(poster, sourceId);
      else t("posters").delete(sourceId);
      return t("projects").put(
        {
          ...p,
          updated: Date.now(),
          sources: p.sources.map((s) => (s.id === sourceId ? next : s)),
        },
        p.id,
      );
    });
    return p.sources.map((s) => (s.id === sourceId ? next : s));
  } finally {
    await remove("posters", probe.id).catch(() => {});
  }
}
