// Convert whisper.cpp `--output-json-full` (-ojf) output into reviewable cues.
// Confidence is the mean probability of the cue's text tokens. A word's
// confidence is the lowest probability among its tokens. These are decoder
// scores, not calibrated accuracy estimates.

const special = /^\[_.*\]$/;
const round = (n) => Math.round(n * 1000) / 1000;

// whisper-cli escapes only quotes and backslashes. Replace raw control
// characters inside strings so a stray newline in a token cannot break parsing.
function sanitize(text) {
  let out = "",
    quoted = false,
    escaped = false;
  for (const c of text) {
    if (quoted) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') quoted = false;
      else if (c < " ") {
        out += " ";
        continue;
      }
    } else if (c === '"') quoted = true;
    out += c;
  }
  return out;
}

const ms = (v) => (Number.isFinite(v) && v >= 0 ? v / 1000 : null);

export function parseWhisperJson(
  text,
  { maxCues = 20000, maxWords = 1000 } = {},
) {
  let data;
  try {
    data = JSON.parse(sanitize(text));
  } catch {
    throw Error("Invalid recognition output.");
  }
  const segments = data?.transcription;
  if (!Array.isArray(segments)) throw Error("Invalid recognition output.");
  const detected = data.result?.language;
  const cues = [];
  for (const segment of segments) {
    if (cues.length >= maxCues) break;
    const start = ms(segment?.offsets?.from),
      end = ms(segment?.offsets?.to),
      words = [];
    const line = typeof segment?.text === "string" ? segment.text.trim() : "";
    if (start === null || end === null || !(end > start) || !line) continue;
    const cue = { start, end, text: line };
    const tokens = (Array.isArray(segment.tokens) ? segment.tokens : []).filter(
      (t) =>
        typeof t?.text === "string" &&
        !special.test(t.text.trim()) &&
        Number.isFinite(t.p) &&
        t.p >= 0 &&
        t.p <= 1,
    );
    if (tokens.length) {
      cue.confidence = round(
        tokens.reduce((sum, t) => sum + t.p, 0) / tokens.length,
      );
      let timed = true;
      for (const t of tokens) {
        const from = ms(t.offsets?.from),
          to = ms(t.offsets?.to);
        if (from === null || to === null || to < from) {
          timed = false;
          break;
        }
        const word = words.at(-1);
        if (!word || /^\s/.test(t.text) || !word.text.trim()) {
          if (words.length >= maxWords) break;
          words.push({ start: from, end: to, text: t.text, confidence: t.p });
        } else {
          word.text += t.text;
          word.end = Math.max(word.end, to);
          word.confidence = Math.min(word.confidence, t.p);
        }
      }
      const kept = words
        .map((w) => ({
          ...w,
          text: w.text.trim(),
          confidence: round(w.confidence),
        }))
        .filter((w) => w.text);
      if (timed && kept.length) cue.words = kept;
    }
    cues.push(cue);
  }
  return {
    language:
      typeof detected === "string" && /^[a-z]{2,3}$/.test(detected)
        ? detected
        : undefined,
    cues,
  };
}
