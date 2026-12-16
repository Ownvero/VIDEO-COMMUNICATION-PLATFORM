import type { Chapter, Edit, Clip, Box } from "./contracts.ts";
import { duration, locate, cut, fmt, narration } from "./model.ts";
import { punchIn } from "./framing.ts";
import { cutFillerSections } from "./fillers.ts";
export type Gap = { start: number; end: number };
export type Interest = { time: number; x: number; y: number; score: number };
export type Findings = {
  moves: Interest[];
  scenes: number[];
  pauses: Gap[];
  hasAudio: boolean;
  frames: number;
  limited: boolean;
};
export type Choices = {
  moves: Interest[];
  pauses: Gap[];
  chapters: Chapter[];
  finish: boolean;
  fillers?: boolean;
};
export function compareFrames(
  before: Uint8ClampedArray,
  after: Uint8ClampedArray,
  w: number,
  h: number,
  masks: Box[],
) {
  // Vote on a grid. Broad changes indicate a new view; a compact cluster can
  // be a control changing state. Neither implies a click or reveals typed text.
  const cols = 12,
    rows = 8,
    bins = new Float32Array(cols * rows);
  let total = 0,
    changed = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const k = (y * w + x) * 4,
        d =
          Math.abs(before[k] - after[k]) +
          Math.abs(before[k + 1] - after[k + 1]) +
          Math.abs(before[k + 2] - after[k + 2]);
      if (
        d < 95 ||
        masks.some(
          (m) =>
            x / w >= m.x - 0.01 &&
            x / w <= m.x + m.w + 0.01 &&
            y / h >= m.y - 0.01 &&
            y / h <= m.y + m.h + 0.01,
        )
      )
        continue;
      const i = Math.floor((y * rows) / h) * cols + Math.floor((x * cols) / w);
      bins[i] += d;
      total += d;
      changed++;
    }
  const fraction = changed / (w * h);
  if (fraction > 0.24) return { scene: true };
  if (changed < 4 || fraction > 0.14) return;
  let best = 0,
    point = { x: 0.5, y: 0.5 };
  for (let i = 0; i < bins.length; i++) {
    const x = i % cols,
      y = Math.floor(i / cols);
    let score = 0,
      ax = 0,
      ay = 0;
    for (let u = Math.max(0, x - 1); u <= Math.min(cols - 1, x + 1); u++)
      for (let v = Math.max(0, y - 1); v <= Math.min(rows - 1, y + 1); v++) {
        const val = bins[v * cols + u];
        ax += (u + 0.5) * val;
        ay += (v + 0.5) * val;
        score += val;
      }
    if (score > best) {
      best = score;
      point = { x: ax / score / cols, y: ay / score / rows };
    }
  }
  if (
    best / total < 0.57 ||
    masks.some(
      (m) =>
        point.x > m.x &&
        point.x < m.x + m.w &&
        point.y > m.y &&
        point.y < m.y + m.h,
    )
  )
    return;
  return {
    scene: false,
    point: { ...point, score: (Math.sqrt(best) * best) / total },
  };
}
export function chooseMoves(candidates: Interest[], edit: Edit) {
  const selected: Interest[] = [];
  const max = Math.min(12, Math.ceil(duration(edit.clips) / 6));
  for (const c of [...candidates].sort((a, b) => b.score - a.score)) {
    if (selected.length >= max) break;
    const { clip, at } = locate(edit.clips, c.time);
    if (
      clip.focus?.length ||
      clip.end - clip.start < 1.5 ||
      at < clip.start + 0.2 ||
      clip.end - at < 0.8
    )
      continue;
    if (selected.every((p) => Math.abs(p.time - c.time) > 3.2))
      selected.push(c);
  }
  return selected.sort((a, b) => a.time - b.time);
}
export function chooseGaps(
  gaps: Gap[],
  edit: Edit,
  moves: Interest[],
  scenes: number[] = [],
) {
  const total = duration(edit.clips);
  const candidates: Gap[] = [];
  let saved = 0;
  for (const gap of gaps) {
    // Keep breathing room at either end, protect captions, markers and moves.
    const start = gap.start + 0.14,
      end = gap.end - 0.14;
    if (end - start < 0.65 || end - start > 25 || start < 0 || end >= total)
      continue;
    const { clip, at } = locate(edit.clips, start);
    const finish = at + end - start;
    const focus = clip.focus ?? [];
    if (
      finish > clip.end ||
      (focus.length && at <= focus.at(-1)!.at && finish >= focus[0].at) ||
      scenes.some((t) => t >= start && t <= end) ||
      candidates.some((g) => g.start < end && g.end > start) ||
      edit.cues.some((c) => c.start < end && c.end > start) ||
      (edit.chapters || []).some((c) => c.time >= start && c.time <= end) ||
      moves.some((m) => m.time > start - 0.35 && m.time < end + 0.35)
    )
      continue;
    if (saved + end - start > total * 0.55 || candidates.length >= 40) continue;
    candidates.push({ start, end });
    saved += end - start;
  }
  return candidates;
}
function shorten(s: string, n: number) {
  const clean = s.trim().replace(/\s+/g, " ");
  if (clean.length <= n) return clean;
  const cut = clean.slice(0, n - 1),
    i = cut.lastIndexOf(" ");
  return cut.slice(0, i > n * 0.5 ? i : cut.length) + "…";
}
export function suggestChapters(edit: Edit, scenes: number[] = []): Chapter[] {
  const total = duration(edit.clips),
    span = Math.max(2, total / 12);
  const cues = narration(
    edit.cues.filter((c) => c.start >= 0 && c.start < total),
  );
  const anchors = [0];
  function add(t: number, spacing: number) {
    if (
      anchors.length < 12 &&
      t >= 0 &&
      t < total - 0.45 &&
      anchors.every((v) => Math.abs(t - v) >= spacing)
    )
      anchors.push(t);
  }
  // Prefer narrated transitions, explicit instructions and pauses before
  // filling unused space with other utterances and timeline waypoints.
  const ranked = cues.map((c, i) => {
    const transition =
      /^(?:first|second|third|then|next|finally|now|step \d+)\b/i.test(c.text);
    const instruction =
      /^(?:add|apply|choose|click|copy|create|drag|enter|open|press|save|scroll|select|set|share|tap|type|verify)\b/i.test(
        c.text,
      );
    const pause = i > 0 && c.start - cues[i - 1].end >= 0.8;
    const change = scenes.some((t) => Math.abs(c.start - t) < 0.6);
    return {
      time: c.start,
      rank:
        (transition ? 4 : 0) +
        (instruction ? 2 : 0) +
        Number(pause) +
        Number(change),
    };
  });
  for (const c of ranked.sort((a, b) => b.rank - a.rank || a.time - b.time))
    add(c.time, span);
  let offset = 0;
  for (const c of edit.clips) {
    add(offset, span * 0.8);
    offset += c.end - c.start;
  }
  for (const t of scenes) add(t, span);
  // Sparse inputs still get usable waypoints without invented descriptions.
  if (anchors.length === 1 && total > 8 && !cues.length) {
    const n = Math.min(6, Math.ceil(total / 12) + 1);
    for (let i = 1; i < n; i++) add((i * total) / n, 2);
  }
  return anchors
    .sort((a, b) => a - b)
    .map((time, i) => {
      const end = anchors[i + 1] ?? total;
      const lines = cues
        .filter((c) => c.start >= time - 0.001 && c.start < end - 0.001)
        .map((c) => c.text);
      const title =
        shorten(lines[0] || "", 65) ||
        "Step " + (i + 1) + " · " + fmt(time, true);
      const detail = shorten(
        (lines[0] === title ? lines.slice(1) : lines).join(" "),
        520,
      );
      // A rendered frame may include burnt-in text. Require an explicit
      // opt-in for pictures from sections with detected sensitive text.
      return {
        time,
        title,
        detail,
        ...(lines.some((line) => line.includes("[redacted]"))
          ? { omitImage: true }
          : {}),
      };
    });
}
export function afterCuts(t: number, pauses: Gap[]) {
  return (
    t -
    pauses.reduce((n, g) => n + Math.max(0, Math.min(t, g.end) - g.start), 0)
  );
}
export function applyChoices(edit: Edit, options: Choices) {
  let next = edit;
  const { moves, chapters, pauses, finish, fillers } = options;
  if (chapters.length) next = { ...next, chapters };
  // Apply cuts on the original clock, latest first, then re-locate focal
  // points on the resulting source fragments so no zoom crosses a cut.
  for (const gap of [...pauses].sort((a, b) => b.start - a.start))
    next = cut(next, gap.start, gap.end);
  if (fillers) next = cutFillerSections(next);
  if (moves.length) {
    const clips: Clip[] = next.clips.slice();
    for (const m of moves) {
      const { clip, at, index } = locate(clips, afterCuts(m.time, pauses));
      const focus = punchIn(clip, at, m);
      if (focus)
        clips[index] = {
          ...clip,
          focus: focus.map((f) => (f.scale === 2 ? { ...f, scale: 1.7 } : f)),
        };
    }
    next = { ...next, clips };
  }
  if (finish)
    next = {
      ...next,
      layout: {
        ...next.layout,
        background: "#222137",
        gradient: "#74799c",
        border: true,
        padding: 6,
        radius: 18,
      },
    };
  return next;
}
