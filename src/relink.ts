import type { Edit, Project, Source } from "./contracts.ts";
import { remapTiming, roles } from "./trackTime.ts";

// Every cut keeps stable source IDs. Replacing a linked microphone or
// camera changes only this cut's binding, leaving the parent video intact.
function link(source: Source, ids: Map<string, string>) {
  if (!source.tracks) return source;
  const tracks = { ...source.tracks };
  for (const key of roles) {
    const id = tracks[key];
    if (id && ids.has(id)) tracks[key] = ids.get(id);
  }
  return { ...source, tracks };
}
export function resolveSources(
  sources: Source[],
  overrides: Edit["trackOverrides"],
) {
  if (!overrides?.length) return sources;
  const ids = new Map(overrides.map(({ from, to }) => [from, to]));
  return sources.map((source) => link(source, ids));
}

export function importOverrides(
  overrides: Edit["trackOverrides"],
  originals: Source[],
  copies: Source[],
) {
  if (overrides === undefined) return;
  if (!Array.isArray(overrides) || overrides.length > originals.length)
    throw Error("Invalid track replacements.");
  const seen = new Set<string>();
  return overrides.map(({ from, to }) => {
    const a = copies[originals.findIndex((s) => s.id === from)];
    const b = copies[originals.findIndex((s) => s.id === to)];
    if (
      !a ||
      !b ||
      a === b ||
      a.tracks ||
      b.tracks ||
      !!a.width !== !!b.width ||
      !copies.some((s) => Object.values(s.tracks ?? {}).includes(a.id)) ||
      seen.has(from)
    )
      throw Error("Invalid track replacement.");
    seen.add(from);
    return { from: a.id, to: b.id };
  });
}

export function relink(
  p: Project,
  history: Edit[],
  id: string,
  replacement: Source,
  repair: boolean,
) {
  const source = p.sources.find((s) => s.id === id)!;
  if (!!source.width !== !!replacement.width)
    throw Error(
      source.width ? "Choose a video file." : "Choose an audio-only file.",
    );
  if (replacement.duration + 0.001 < source.duration)
    throw Error(
      "The replacement is shorter than the source. Choose a file at least " +
        source.duration.toFixed(3) +
        " seconds long.",
    );
  const next = { ...replacement, tracks: source.tracks };
  const replace = (key: string) => (key === id ? next.id : key);
  const clips = (edit: Edit) =>
    edit.clips.map((c) => ({ ...c, source: replace(c.source) }));
  const updated = Date.now();
  if (repair) {
    // Missing media has no usable original. Reconnect every reference, but
    // keep the new file ID distinct from any interrupted export snapshot.
    const edit = (e: Edit): Edit => ({
      ...e,
      clips: clips(e),
      layout: remapTiming(e.layout, ids),
      trackOverrides: e.trackOverrides?.map(({ from, to }) => ({
        from: replace(from),
        to: replace(to),
      })),
    });
    const ids = new Map([[id, next.id]]);
    return {
      project: {
        ...p,
        updated,
        edit: edit(p.edit),
        sources: p.sources.map((s) => (s.id === id ? next : link(s, ids))),
        versions: p.versions?.map((v) => ({ ...v, edit: edit(v.edit) })),
      },
      history: history.map(edit),
    };
  }
  if (p.sources.length >= 100)
    throw Error("The project already contains the maximum of 100 sources.");
  const overrides = new Map(
    p.edit.trackOverrides?.map(({ from, to }) => [from, to]),
  );
  for (const s of p.sources)
    for (const track of Object.values(s.tracks ?? {}))
      if (track && (overrides.get(track) ?? track) === id)
        overrides.set(track, next.id);
  const edit = {
    ...p.edit,
    clips: clips(p.edit),
    layout: remapTiming(p.edit.layout, new Map([[id, next.id]])),
    trackOverrides: Array.from(overrides, ([from, to]) => ({ from, to })),
  };
  return {
    project: { ...p, updated, edit, sources: [...p.sources, next] },
    history: [...history.slice(-39), p.edit],
  };
}
