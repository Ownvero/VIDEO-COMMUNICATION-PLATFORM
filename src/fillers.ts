import type { Cue, Edit } from "./contracts.ts";
import { cut } from "./model.ts";

// Common verbal hesitation fillers and multi-word crutches.
const phrasePattern =
  /(?:,\s*)?\b(?:um+|uh+|er+m?|ah+|hmm+|you know|i mean|sort of|kind of|basically|literally)\b(?:\s*[,;]+|\.{2,})?/gi;
const duplicatePattern = /\b([\p{L}]{2,})\s+\1\b/giu;

export type FillerHit = {
  index: number;
  matches: string[];
  fillerOnly: boolean;
};

export function cleanFillerText(text: string): string {
  let out = text.replace(phrasePattern, " ");
  // Collapse immediate accidental word repetitions ("the the" -> "the").
  let prev = "";
  while (out !== prev) {
    prev = out;
    out = out.replace(duplicatePattern, "$1");
  }
  out = out
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/([,.;:!?]){2,}/g, "$1")
    .replace(/^[\s,.;:]+/, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (out && /^[a-z]/.test(out) && /^[A-Z]/.test(text.trim())) {
    out = out[0].toUpperCase() + out.slice(1);
  }
  return out;
}

export function findFillers(cues: Cue[]): {
  total: number;
  hits: FillerHit[];
} {
  const hits: FillerHit[] = [];
  let total = 0;
  cues.forEach((cue, index) => {
    const matches: string[] = [];
    for (const m of cue.text.matchAll(phrasePattern)) {
      const cleaned = m[0].replace(/[,.!?]+$/, "").trim();
      if (cleaned) matches.push(cleaned);
    }
    for (const m of cue.text.matchAll(duplicatePattern)) {
      matches.push(m[0].trim());
    }
    if (matches.length) {
      total += matches.length;
      const cleaned = cleanFillerText(cue.text);
      hits.push({
        index,
        matches,
        fillerOnly: !cleaned || /^[\s.?!,–—-]+$/.test(cleaned),
      });
    }
  });
  return { total, hits };
}

export function cleanFillerCues(cues: Cue[]): Cue[] {
  const next: Cue[] = [];
  for (const cue of cues) {
    const text = cleanFillerText(cue.text);
    if (text) next.push({ ...cue, text });
  }
  return next;
}

export function cutFillerSections(edit: Edit): Edit {
  const { hits } = findFillers(edit.cues);
  const fillerOnly = hits
    .filter((h) => h.fillerOnly)
    .map((h) => edit.cues[h.index])
    .filter((c) => c && c.end - c.start >= 0.08)
    .sort((a, b) => b.start - a.start);
  let next = edit;
  for (const cue of fillerOnly) {
    const candidate = cut(next, cue.start, cue.end);
    if (candidate !== next) next = candidate;
  }
  return { ...next, cues: cleanFillerCues(next.cues) };
}
