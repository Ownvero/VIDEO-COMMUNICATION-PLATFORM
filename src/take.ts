import type { Edit, Source } from "./contracts.ts";
import type { Pending, Take } from "./store.ts";
import { cut, project } from "./model.ts";

// A source ID is a unique take key. Names and recording times can collide.
export function interruptedTakes(rows: Pending[]) {
  const groups = new Map<string, Pending[]>();
  for (const row of rows) {
    const key = row.take?.main ?? row.source.id;
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return [...groups].flatMap(([key, group]) => {
    const main = group.find((r) => r.source.id === key);
    // When the screen encoder never emitted data, every surviving input
    // can still be opened on its own, including an audio-only microphone.
    if (!main) return group.map((row) => [row]);
    return [[main, ...group.filter((r) => r !== main)]];
  });
}

export function assembleTake(sources: Source[], take?: Take) {
  const [main] = sources;
  const p = project(main);
  let undo: Edit | undefined;
  if (take && take.main === main.id) {
    if (take.mix && sources.length > 1) {
      main.tracks = Object.fromEntries(
        Object.entries(take.tracks).filter(([, id]) =>
          sources.some((s) => s.id === id),
        ),
      );
      p.sources = sources;
      p.edit.layout.mix = { ...take.mix };
    }
    if (take.markers.length)
      p.edit.chapters = take.markers
        .filter((t) => t < main.duration)
        .map((time, i) => ({ time, title: "Step " + (i + 1) }));
    if (take.takeStart > 0.05 && take.takeStart < main.duration - 0.05) {
      undo = p.edit;
      p.edit = cut(undo, 0, take.takeStart);
    }
  }
  return { p, undo };
}
