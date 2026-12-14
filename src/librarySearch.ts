import type { Project } from "./contracts.ts";
import { duration } from "./model.ts";

const clean = (value: string) =>
  value.normalize("NFC").trim().replace(/\s+/gu, " ");

export type Hit = {
  kind: "Caption" | "Chapter" | "Notes" | "Tag" | "Source" | "Title" | "Folder";
  before: string;
  match: string;
  after: string;
  at?: number;
};

function snippet(
  kind: Hit["kind"],
  text: string,
  match: RegExpExecArray,
  at?: number,
): Hit {
  const start = match.index;
  const end = start + match[0].length;
  // Keep full code points even when the excerpt starts or ends inside a pair.
  const left = Math.max(0, start - 28);
  const right = Math.min(text.length, end + 48);
  return {
    kind,
    before:
      (left ? "…" : "") +
      text.slice(left + (/^[\uDC00-\uDFFF]/u.test(text[left]) ? 1 : 0), start),
    match: match[0],
    after:
      text.slice(
        end,
        right - (/[\uD800-\uDBFF]/u.test(text[right - 1]) ? 1 : 0),
      ) + (right < text.length ? "…" : ""),
    at,
  };
}

// Compile one literal, case-insensitive phrase per search. Captions are from
// the active edit only. No old version, source bytes or server call is needed.
export function librarySearch(input: string) {
  const phrase = clean(input);
  if (!phrase) return;
  const re = new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
  return (p: Project, folder = "") => {
    const total = duration(p.edit.clips);
    const hits: Hit[] = [];
    const fields: [Hit["kind"], string][] = [
      ["Title", p.title],
      ["Tag", p.tags.join(" ")],
      ["Folder", folder],
      ["Notes", p.notes],
      ...p.sources.map((s): [Hit["kind"], string] => ["Source", s.name]),
    ];
    for (const [kind, value] of fields) {
      const text = clean(value);
      re.lastIndex = 0;
      const match = re.exec(text);
      if (match) {
        hits.push(snippet(kind, text, match));
        break;
      }
    }
    for (const c of p.edit.chapters ?? []) {
      const text = clean(c.title + " " + (c.detail ?? ""));
      re.lastIndex = 0;
      const match = re.exec(text);
      if (match) hits.push(snippet("Chapter", text, match, c.time));
    }
    // Joining lets a phrase straddle a caption boundary. Track the start
    // offsets once and advance monotonically, keeping one result per cue.
    const offsets: { start: number; at: number }[] = [];
    const words: string[] = [];
    let length = 0;
    for (const cue of p.edit.cues) {
      const text = clean(cue.text);
      if (!text || cue.start >= total || cue.end <= 0) continue;
      offsets.push({ start: length, at: Math.max(0, cue.start) });
      words.push(text);
      length += text.length + 1;
    }
    const transcript = words.join(" ");
    re.lastIndex = 0;
    let match,
      index = 0;
    while ((match = re.exec(transcript))) {
      while (offsets[index + 1]?.start <= match.index) index++;
      hits.push(snippet("Caption", transcript, match, offsets[index].at));
      const next = offsets[index + 1];
      if (!next) break;
      re.lastIndex = next.start;
    }
    return hits.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
  };
}
