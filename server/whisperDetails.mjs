import { lstat, readFile } from "node:fs/promises";

function detectedLanguage(metadata) {
  const code = metadata?.result?.language;
  return typeof code === "string" && /^[a-z]{2,3}$/.test(code)
    ? code
    : undefined;
}

// Whisper emits subword probabilities and control tokens alongside sensitive
// runtime metadata. Only score tokens aligned with an actual SRT cue, never
// send the original JSON or assume one token corresponds to one word.
export function captionScores(cues, metadata, maxCues = 3000) {
  const segments = metadata?.transcription;
  if (!Array.isArray(segments) || segments.length > maxCues) return;
  const language = detectedLanguage(metadata);
  const words = new Intl.Segmenter(language ?? "en", { granularity: "word" });
  const byStart = new Map(segments.map((s) => [s?.offsets?.from, s]));
  const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;
  const scores = cues.map((cue) => {
    const segment = byStart.get(Math.round(cue.start * 1000));
    if (
      typeof segment?.text !== "string" ||
      segment.text.trim() !== cue.text ||
      segment.text.length > 1024 ||
      !Array.isArray(segment.tokens) ||
      segment.tokens.length > 512
    )
      return null;
    let text = "";
    const parts = [];
    for (const token of segment.tokens) {
      if (!token) return null;
      const { id, text: part, p, offsets } = token;
      // The last non-special token is 50255 (English) or 50256 (multilingual).
      if (
        !Number.isInteger(id) ||
        id < 0 ||
        id >= (metadata.model?.multilingual ? 50257 : 50256)
      )
        continue;
      if (typeof part !== "string" || !Number.isFinite(p) || p < 0 || p > 1)
        return null;
      const start = text.length;
      text += part;
      if (text.length > segment.text.length) return null;
      parts.push({ start, end: text.length, p, offsets });
    }
    if (text !== segment.text) return null;
    const result = [];
    for (const { segment: word, index, isWordLike } of words.segment(text)) {
      if (!isWordLike) continue;
      const tokens = parts.filter(
        ({ start, end }) => end > index && start < index + word.length,
      );
      if (!tokens.length) continue;
      const item = { word, score: mean(tokens.map((t) => t.p)) };
      // Decoder offsets are approximate. Do not invent timings for missing
      // fields, reversed tokens or a word beyond the supplied PCM.
      const timed = tokens.every(
        ({ offsets }, i) =>
          Number.isSafeInteger(offsets?.from) &&
          Number.isSafeInteger(offsets?.to) &&
          offsets.from >=
            (i ? tokens[i - 1].offsets.to : Math.round(cue.start * 1000)) &&
          offsets.to >= offsets.from,
      );
      if (timed) {
        const start = tokens[0].offsets.from / 1000;
        const end = Math.min(cue.end, tokens.at(-1).offsets.to / 1000);
        if (start < end) Object.assign(item, { start, end });
      }
      result.push(item);
    }
    return result.length
      ? { score: mean(result.map((w) => w.score)), words: result }
      : null;
  });
  return scores.some(Boolean) ? scores : undefined;
}

// whisper.cpp can emit literal control characters in a string. Whitespace
// outside strings also tolerates substitution with a space. Only retry after
// a parse failure, and still require exact alignment with the SRT track.
export function recognitionDetails(raw, cues, maxCues = 3000) {
  let metadata;
  try {
    metadata = JSON.parse(raw);
  } catch {
    try {
      metadata = JSON.parse(raw.replace(/[\x00-\x1f]/g, " "));
    } catch {
      throw Error("Invalid recognition output.");
    }
  }
  if (!Array.isArray(metadata?.transcription))
    throw Error("Invalid recognition output.");
  if (metadata.transcription.length > maxCues || cues.length > maxCues)
    throw Error("Too many captions. Try a shorter cut.");
  return {
    language: detectedLanguage(metadata),
    confidence: captionScores(cues, metadata, maxCues),
  };
}

export async function readDetails(path, cues, signal, { cli = false } = {}) {
  try {
    const file = await lstat(path);
    if (!file.isFile() || file.size > (cli ? 64 : 8) * 1024 ** 2)
      throw Error("Invalid or oversized recognition output.");
    return recognitionDetails(
      await readFile(path, { encoding: "utf8", signal }),
      cues,
      cli ? 20000 : 3000,
    );
  } catch (error) {
    signal?.throwIfAborted();
    if (cli) throw error;
    // Missing or malformed optional metadata must not discard usable SRT.
    return {};
  }
}

// The local JSON export keeps only reviewable text, timings and estimates.
// Raw system information, model paths and special tokens never leave the CLI.
export function reviewTrack(cues, { language, confidence }) {
  return {
    language,
    cues: cues.map((cue, i) => {
      const score = confidence?.[i];
      if (!score) return cue;
      return {
        ...cue,
        confidence: score.score,
        words: score.words.map(({ word, score, ...times }) => ({
          text: word,
          confidence: score,
          ...times,
        })),
      };
    }),
  };
}
