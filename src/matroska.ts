// Streaming WebM writer for VP8/VP9 video with Opus audio.
// https://www.matroska.org/technical/elements.html
// https://www.webmproject.org/docs/container/
//
// Clusters are buffered one at a time and passed to `write`. The head
// (segment, seek head, info, tracks) and the cue index are produced at the
// end, when every size and position is known, and placed around the payload.
type Bytes = Uint8Array<ArrayBuffer>;

function join(parts: Bytes[]) {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
function idBytes(id: number) {
  const out: number[] = [];
  for (let v = id; v > 0; v = Math.floor(v / 256)) out.unshift(v & 0xff);
  return Uint8Array.from(out);
}
function sizeBytes(n: number, width = 0) {
  let w = width || 1;
  while (!width && n >= 2 ** (7 * w) - 1) w++;
  if (w > 8 || n >= 2 ** (7 * w) - 1) throw Error("Element too large.");
  const out = new Uint8Array(w);
  let v = n;
  for (let i = w - 1; i >= 0; i--) {
    out[i] = v % 256;
    v = Math.floor(v / 256);
  }
  out[0] |= 0x80 >> (w - 1);
  return out;
}
export function element(id: number, body: Bytes | Bytes[], width = 0) {
  const data = Array.isArray(body) ? join(body) : body;
  return join([idBytes(id), sizeBytes(data.length, width), data]);
}
function uint(id: number, v: number, width = 0) {
  let w = width || 1;
  while (!width && v >= 2 ** (8 * w)) w++;
  const out = new Uint8Array(w);
  for (let i = w - 1, x = v; i >= 0; i--, x = Math.floor(x / 256))
    out[i] = x % 256;
  return element(id, out);
}
function float(id: number, v: number) {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setFloat64(0, v);
  return element(id, out);
}
const string = (id: number, v: string) =>
  element(id, new TextEncoder().encode(v));

export type WebmSpec = {
  width: number;
  height: number;
  codec: "V_VP9" | "V_VP8";
  videoPrivate?: Bytes;
  sound?: { head: Bytes; channels: number; priming: number };
};

type Block = { track: number; ms: number; key: boolean; data: Bytes };

export class WebmWriter {
  private readonly spec: WebmSpec;
  private readonly write: (b: Bytes) => void;
  private cluster: Block[] = [];
  private clusterMs = 0;
  private bytes = 0;
  private cues: { ms: number; position: number }[] = [];
  frames = 0;
  packets = 0;
  constructor(spec: WebmSpec, write: (b: Bytes) => void) {
    this.spec = spec;
    this.write = write;
  }
  get size() {
    return this.bytes;
  }
  private close() {
    if (!this.cluster.length) return;
    const blocks = this.cluster.map((b) => {
      const head = new Uint8Array(4);
      head[0] = 0x80 | b.track;
      new DataView(head.buffer).setInt16(1, b.ms - this.clusterMs);
      head[3] = b.key ? 0x80 : 0;
      return element(0xa3, [head, b.data]);
    });
    const cluster = element(0x1f43b675, [
      uint(0xe7, this.clusterMs),
      ...blocks,
    ]);
    if (this.cluster.some((b) => b.track === 1 && b.key))
      this.cues.push({ ms: this.clusterMs, position: this.bytes });
    this.bytes += cluster.length;
    this.write(cluster);
    this.cluster = [];
  }
  private add(block: Block) {
    const rel = block.ms - this.clusterMs;
    const keyframe = block.track === 1 && block.key;
    if (
      !this.cluster.length ||
      (keyframe && this.cluster.length) ||
      rel > 30000 ||
      rel < -30000
    ) {
      this.close();
      this.clusterMs = block.ms;
    }
    this.cluster.push(block);
  }
  video(data: Bytes, us: number, key: boolean) {
    if (!this.frames && !key) throw Error("Missing initial keyframe.");
    this.frames++;
    this.add({ track: 1, ms: Math.round(us / 1000), key, data });
  }
  audio(data: Bytes, us: number) {
    if (!this.spec.sound) throw Error("No audio track.");
    this.packets++;
    this.add({ track: 2, ms: Math.round(us / 1000), key: true, data });
  }
  // Flushes the last cluster and returns the bytes that go before and after
  // the payload written so far.
  finish(durationMs: number) {
    this.close();
    const { spec } = this;
    const video = element(0xae, [
      uint(0xd7, 1),
      uint(0x73c5, 1),
      uint(0x83, 1),
      uint(0x9c, 0),
      string(0x86, spec.codec),
      ...(spec.videoPrivate ? [element(0x63a2, spec.videoPrivate)] : []),
      element(0xe0, [uint(0xb0, spec.width), uint(0xba, spec.height)]),
    ]);
    const tracks = [video];
    if (spec.sound) {
      const s = spec.sound;
      tracks.push(
        element(0xae, [
          uint(0xd7, 2),
          uint(0x73c5, 2),
          uint(0x83, 2),
          uint(0x9c, 0),
          string(0x86, "A_OPUS"),
          element(0x63a2, s.head),
          uint(0x56aa, Math.round((s.priming * 1e9) / 48000)),
          uint(0x56bb, 80000000),
          element(0xe1, [float(0xb5, 48000), uint(0x9f, s.channels)]),
        ]),
      );
    }
    const info = element(0x1549a966, [
      uint(0x2ad7b1, 1000000),
      string(0x4d80, "Ownvero"),
      string(0x5741, "Ownvero"),
      float(0x4489, durationMs),
    ]);
    const trackList = element(0x1654ae6b, tracks);
    // Positions are relative to the first byte of segment data. A fixed
    // width keeps the seek head size independent of the values.
    const seek = (id: number, at: number) =>
      element(0x4dbb, [element(0x53ab, idBytes(id)), uint(0x53ac, at, 8)]);
    const lead = element(0x114d9b74, [
      seek(0x1549a966, 0),
      seek(0x1654ae6b, 0),
      seek(0x1c53bb6b, 0),
    ]).length;
    const start = lead + info.length + trackList.length;
    const cues = element(
      0x1c53bb6b,
      this.cues.map((c) =>
        element(0xbb, [
          uint(0xb3, c.ms),
          element(0xb7, [uint(0xf7, 1), uint(0xf1, start + c.position)]),
        ]),
      ),
    );
    const head = join([
      element(0x114d9b74, [
        seek(0x1549a966, lead),
        seek(0x1654ae6b, lead + info.length),
        seek(0x1c53bb6b, start + this.bytes),
      ]),
      info,
      trackList,
    ]);
    const segmentSize = head.length + this.bytes + cues.length;
    const ebml = element(0x1a45dfa3, [
      uint(0x4286, 1),
      uint(0x42f7, 1),
      uint(0x42f2, 4),
      uint(0x42f3, 8),
      string(0x4282, "webm"),
      uint(0x4287, 4),
      uint(0x4285, 2),
    ]);
    const segment = join([idBytes(0x18538067), sizeBytes(segmentSize, 8)]);
    return { head: join([ebml, segment, head]), tail: cues };
  }
}
