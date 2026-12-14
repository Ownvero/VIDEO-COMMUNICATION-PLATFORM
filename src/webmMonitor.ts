// Incremental, byte-preserving inspection of live MediaRecorder WebM.
// https://www.matroska.org/technical/elements.html
// Recovery may cut only unknown-size segments and clusters. Never guess a
// boundary in compressed bytes or rewrite a finite container's index.
import { opusSamples } from "./demux.ts";

const pageSize = 256 * 1024;
const invalid = () => Error("Unsupported streaming WebM layout.");
function integer(data: Uint8Array, start: number, end: number) {
  if (end <= start || end - start > 8) throw invalid();
  let n = 0;
  for (let i = start; i < end; i++) n = n * 256 + data[i];
  if (!Number.isSafeInteger(n)) throw invalid();
  return n;
}

function header(data: Uint8Array, at: number) {
  if (at >= data.length) return;
  const idWidth = Math.clz32(data[at]) - 23;
  const pos = at + idWidth;
  if (idWidth > 4) throw invalid();
  if (pos >= data.length) return;
  const width = Math.clz32(data[pos]) - 23;
  if (width > 8) throw invalid();
  const start = pos + width;
  if (start > data.length) return;
  const mask = 255 >>> width;
  let size = data[pos] & mask,
    open = size === mask;
  for (let i = pos + 1; i < start; i++) {
    open &&= data[i] === 255;
    size = size * 256 + data[i];
  }
  const end = open ? Infinity : start + size;
  if (!open && !Number.isSafeInteger(end)) throw invalid();
  return { id: integer(data, at, pos), start, end };
}

function* fields(data: Uint8Array, at: number, limit: number) {
  while (at < limit) {
    const field = header(data, at);
    if (!field || field.end > limit) throw invalid();
    yield field;
    at = field.end;
  }
}

function counters() {
  return { count: 0, first: 0, last: 0, maxGap: 0 };
}
type Counts = ReturnType<typeof counters>;

export class WebmMonitor {
  readonly video = counters();
  readonly audio = counters();
  completeBytes = 0;
  private position = 0;
  private prefix = new Uint8Array();
  private remaining = 0;
  private pending?: { track: Counts; pts: number; samples?: number };
  private opus = false;
  private audioSamples = 0;
  // Difference between WebM timestamps and the amount of Opus sound
  // before the last complete packet. A matching first and last A/V
  // timestamp can hide hundreds of small gaps between audio packets.
  audioClockDeltaMs?: number;
  // Preserve a peak even when a later discontinuity cancels the offset.
  peakAudioClockDeltaMs?: number;
  private tracks = new Map<number, Counts>();
  private stage: "header" | "segment" | "metadata" | "cluster" = "header";
  private scale = 1;
  private clock?: number;
  private readonly diagnostics: boolean;

  constructor({ diagnostics = false } = {}) {
    this.diagnostics = diagnostics;
  }

  get incomplete() {
    return this.remaining > 0 || this.prefix.length > 0 || !this.completeBytes;
  }

  // The recorder supplies fragments in order, with arbitrary byte splits.
  // At most one page plus 64 KiB of split metadata is needed per read.
  async append(blob: Blob) {
    for (let i = 0; i < blob.size; i += pageSize) {
      const page = new Uint8Array(
        await blob.slice(i, i + pageSize).arrayBuffer(),
      );
      if (this.prefix.length) {
        const joined = new Uint8Array(this.prefix.length + page.length);
        joined.set(this.prefix);
        joined.set(page, this.prefix.length);
        this.prefix = new Uint8Array();
        this.consume(joined);
      } else this.consume(page);
    }
  }

  private consume(data: Uint8Array) {
    let at = 0;
    while (at < data.length) {
      if (this.remaining) {
        const step = Math.min(this.remaining, data.length - at);
        at += step;
        this.remaining -= step;
        if (this.remaining === 0 && this.pending) {
          const { track, pts, samples } = this.pending;
          if (this.opus && track === this.audio) {
            if (samples && samples <= 5760) {
              this.audioClockDeltaMs = track.count
                ? pts - track.first - this.audioSamples / 48
                : 0;
              this.peakAudioClockDeltaMs = Math.max(
                this.peakAudioClockDeltaMs ?? 0,
                Math.abs(this.audioClockDeltaMs),
              );
              this.audioSamples += samples;
            } else {
              // Unknown packet timing must never interfere with storage.
              this.opus = false;
              this.audioClockDeltaMs = undefined;
            }
          }
          if (!track.count) track.first = pts;
          else track.maxGap = Math.max(track.maxGap, pts - track.last);
          track.last = pts;
          track.count++;
          this.completeBytes = this.position + at;
          this.pending = undefined;
        }
        continue;
      }
      const h = header(data, at);
      if (!h) break;
      const { id, start, end } = h;
      if (this.stage === "segment" || id === 0x1f43b675) {
        if (end !== Infinity) throw invalid();
        if (this.stage === "segment") {
          if (id !== 0x18538067) throw invalid();
          this.stage = "metadata";
        } else {
          if (!this.tracks.size) throw invalid();
          this.stage = "cluster";
          this.clock = undefined;
        }
        at = start;
        continue;
      }
      if (end === Infinity) throw invalid();
      if (id === 0xec && this.stage !== "header") {
        this.remaining = end - start; // Void
        at = start;
        continue;
      }
      if (this.stage === "cluster" && (id === 0xa3 || id === 0xa0)) {
        if (this.clock === undefined) throw invalid();
        // Chromium emits both SimpleBlock and BlockGroup. A group can
        // contain alpha data and references after its first Block, so count
        // it only when the entire outer element has reached storage.
        const block = id === 0xa0 ? header(data, start) : h;
        if (!block || block.start >= data.length) break;
        if ((id === 0xa0 && block.id !== 0xa1) || block.end > end)
          throw invalid();
        const width = Math.clz32(data[block.start]) - 23;
        const pos = block.start + width;
        if (width > 4 || pos + 3 >= block.end) throw invalid();
        if (pos + 3 > data.length) break;
        const num = integer(data, block.start, pos) - 2 ** (7 * width);
        const track = this.tracks.get(num);
        if (!track || data[pos + 2] & 6) throw invalid(); // no lacing
        const relative = new DataView(
          data.buffer,
          data.byteOffset + pos,
          2,
        ).getInt16(0);
        let samples;
        if (this.opus && track === this.audio) {
          const toc = pos + 3;
          const limit = Math.min(block.end, toc + 2);
          if (limit > data.length) break;
          samples = opusSamples(data.subarray(toc, limit));
        }
        this.pending = {
          track,
          pts: (this.clock + relative) * this.scale,
          samples,
        };
        this.remaining = end - start;
        at = start;
        continue;
      }
      if (end - start > 65536) throw invalid();
      if (end > data.length) break;
      if (this.stage === "header") {
        if (id !== 0x1a45dfa3) throw invalid();
        const doc = [...fields(data, start, end)].find((f) => f.id === 0x4282);
        if (!doc || integer(data, doc.start, doc.end) !== 0x7765626d)
          throw invalid();
        this.stage = "segment";
      } else if (this.stage === "metadata" && id === 0x114d9b74) {
        // Firefox reserves an empty SeekHead and all-zero Duration.
        // Count packets for live diagnostics only. Recovery still rejects
        // any index or duration rather than attempting to rewrite offsets.
        if (!this.diagnostics || start !== end) throw invalid();
      } else if (this.stage === "metadata" && id === 0x1549a966) {
        for (const f of fields(data, start, end)) {
          if (f.id === 0xbf) throw invalid();
          if (
            f.id === 0x4489 &&
            (!this.diagnostics ||
              ![4, 8].includes(f.end - f.start) ||
              data.subarray(f.start, f.end).some((n) => n !== 0))
          )
            throw invalid();
          if (f.id === 0x2ad7b1)
            this.scale = integer(data, f.start, f.end) / 1e6;
        }
        if (!this.scale) throw invalid();
      } else if (this.stage === "metadata" && id === 0x1654ae6b) {
        for (const entry of fields(data, start, end)) {
          if (entry.id !== 0xae) throw invalid();
          let num = 0,
            type = 0,
            opus = false;
          for (const f of fields(data, entry.start, entry.end)) {
            if (this.diagnostics && f.id === 0x86 && f.end - f.start === 6)
              opus = integer(data, f.start, f.end) === 0x415f4f505553; // A_OPUS
            if (f.id === 0xd7) num = integer(data, f.start, f.end);
            if (f.id === 0x83) type = integer(data, f.start, f.end);
          }
          const track =
            type === 1 ? this.video : type === 2 ? this.audio : undefined;
          if (
            !num ||
            !track ||
            this.tracks.has(num) ||
            [...this.tracks.values()].includes(track)
          )
            throw invalid();
          if (track === this.audio) this.opus = opus;
          this.tracks.set(num, track);
        }
      } else if (this.stage === "cluster" && id === 0xe7) {
        this.clock = integer(data, start, end);
      } else throw invalid();
      at = end;
    }
    this.position += at;
    if (at < data.length) this.prefix = data.slice(at);
  }
}
