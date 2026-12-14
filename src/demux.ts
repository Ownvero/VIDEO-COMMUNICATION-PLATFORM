// Audio packet indexes for WebM/Matroska and ISO BMFF files, read through a
// bounded window so that multi-gigabyte recordings never enter memory whole.
// https://www.matroska.org/technical/elements.html
// https://www.webmproject.org/docs/container/
// ISO/IEC 14496-12 sample tables; Opus in ISO BMFF: https://opus-codec.org/docs/opus_in_isobmff.html

export type AudioIndex = {
  codec: string; // WebCodecs codec string
  sampleRate: number;
  channels: number;
  description?: Uint8Array<ArrayBuffer>;
  // Samples at sampleRate to discard from the decoded start (Opus pre-skip).
  // Applied by the reader, since decoders differ in whether they trim it.
  skip: number;
  // Container timestamp resolution in microseconds (e.g. 1000 for 1 ms WebM).
  tickUs: number;
  times: Float64Array; // presentation start of each packet in seconds
  offsets: Float64Array;
  sizes: Uint32Array;
  keys: Uint8Array; // 1 for a random access point
  count: number;
};

// Exact 48 kHz sample count of an Opus packet from its TOC byte (RFC 6716 §3.1).
export function opusSamples(packet: Uint8Array): number | undefined {
  if (!packet.length) return undefined;
  const toc = packet[0];
  const cfg = toc >> 3;
  const code = toc & 3;
  const frameSize =
    cfg < 12
      ? [480, 960, 1920, 2880][cfg & 3]
      : cfg < 16
        ? [480, 960][cfg & 1]
        : [120, 240, 480, 960][cfg & 3];
  const frames =
    code === 0
      ? 1
      : code === 1 || code === 2
        ? 2
        : packet.length >= 2
          ? packet[1] & 0x3f
          : 0;
  return frames > 0 ? frames * frameSize : undefined;
}

const window = 4 * 1024 * 1024;
export class BlobReader {
  private start = 0;
  private data = new Uint8Array(0);
  readonly blob: Blob;
  private readonly readAhead: number;
  constructor(blob: Blob, readAhead = window) {
    this.readAhead = readAhead;
    this.blob = blob;
  }
  release() {
    this.data = new Uint8Array(0);
  }
  get size() {
    return this.blob.size;
  }
  async bytes(at: number, length: number) {
    if (at < 0 || at + length > this.blob.size)
      throw RangeError("Read beyond the end of the file.");
    if (at < this.start || at + length > this.start + this.data.length) {
      this.start = at;
      const end = Math.min(
        this.blob.size,
        at + Math.max(length, this.readAhead),
      );
      this.data = new Uint8Array(await this.blob.slice(at, end).arrayBuffer());
    }
    return this.data.subarray(at - this.start, at - this.start + length);
  }
}

class Growable {
  times = new Float64Array(1024);
  offsets = new Float64Array(1024);
  sizes = new Uint32Array(1024);
  keys = new Uint8Array(1024);
  count = 0;
  push(time: number, offset: number, size: number, key = true) {
    if (this.count === this.times.length) {
      const grow = <T extends Float64Array | Uint32Array | Uint8Array>(
        a: T,
      ) => {
        const b = new (a.constructor as { new (n: number): T })(a.length * 2);
        b.set(a);
        return b;
      };
      this.times = grow(this.times);
      this.offsets = grow(this.offsets);
      this.sizes = grow(this.sizes);
      this.keys = grow(this.keys);
    }
    this.keys[this.count] = key ? 1 : 0;
    this.times[this.count] = time;
    this.offsets[this.count] = offset;
    this.sizes[this.count++] = size;
  }
}

// WebCodecs codec strings for video tracks we can decode sequentially.
export function videoCodec(id: string, priv?: Uint8Array) {
  const hex = (n: number) => n.toString(16).padStart(2, "0");
  if (id === "V_VP8") return "vp8";
  if (id === "V_VP9") return "vp09.00.10.08";
  if (id === "V_AV1" && priv && priv.length >= 4) {
    const profile = priv[1] >> 5,
      level = priv[1] & 31,
      tier = priv[2] >> 7,
      depth = priv[2] & 0x40 ? (priv[2] & 0x20 ? 12 : 10) : 8;
    return (
      "av01." +
      profile +
      "." +
      String(level).padStart(2, "0") +
      (tier ? "H" : "M") +
      "." +
      String(depth).padStart(2, "0")
    );
  }
  if (id === "V_MPEG4/ISO/AVC" && priv && priv.length >= 4)
    return "avc1." + hex(priv[1]) + hex(priv[2]) + hex(priv[3]);
  return id;
}

// ---------------------------------------------------------------- Matroska

const ID = {
  Segment: 0x18538067,
  Info: 0x1549a966,
  TimestampScale: 0x2ad7b1,
  Tracks: 0x1654ae6b,
  TrackEntry: 0xae,
  TrackNumber: 0xd7,
  TrackType: 0x83,
  CodecID: 0x86,
  CodecPrivate: 0x63a2,
  CodecDelay: 0x56aa,
  Audio: 0xe1,
  SamplingFrequency: 0xb5,
  Channels: 0x9f,
  Cluster: 0x1f43b675,
  Timestamp: 0xe7,
  SimpleBlock: 0xa3,
  BlockGroup: 0xa0,
  Block: 0xa1,
};
const segmentChildren = new Set([
  0x114d9b74, 0x1549a966, 0x1654ae6b, 0x1f43b675, 0x1c53bb6b, 0x1254c367,
  0x1043a770, 0x1941a469, 0xec,
]);
const unknownSize = -1;

function vint(data: Uint8Array, at: number, keepMarker: boolean) {
  const first = data[at];
  if (!first) throw Error("Invalid EBML length.");
  const length = Math.clz32(first) - 23;
  let value = keepMarker ? first : first & (0xff >> length);
  let ones = value === 0xff >> length;
  for (let i = 1; i < length; i++) {
    value = value * 256 + data[at + i];
    if (data[at + i] !== 0xff) ones = false;
  }
  return { value: !keepMarker && ones ? unknownSize : value, length };
}
function uintOf(data: Uint8Array) {
  let v = 0;
  for (const b of data) v = v * 256 + b;
  return v;
}
function floatOf(data: Uint8Array) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return data.length === 4 ? view.getFloat32(0) : view.getFloat64(0);
}
type Header = { id: number; size: number; body: number };
async function header(r: BlobReader, at: number): Promise<Header | undefined> {
  if (at + 2 > r.size) return;
  const head = await r.bytes(at, Math.min(12, r.size - at));
  const id = vint(head, 0, true);
  const size = vint(head, id.length, false);
  return { id: id.value, size: size.value, body: at + id.length + size.length };
}
function children(data: Uint8Array) {
  const out: { id: number; data: Uint8Array }[] = [];
  let at = 0;
  while (at < data.length) {
    const id = vint(data, at, true);
    const size = vint(data, at + id.length, false);
    const body = at + id.length + size.length;
    if (size.value === unknownSize || body + size.value > data.length) break;
    out.push({ id: id.value, data: data.subarray(body, body + size.value) });
    at = body + size.value;
  }
  return out;
}

export async function matroskaAudio(blob: Blob, type = 2): Promise<AudioIndex> {
  const r = new BlobReader(blob);
  const ebml = await header(r, 0);
  if (!ebml || ebml.id !== 0x1a45dfa3) throw Error("Not a Matroska file.");
  const segment = await header(r, ebml.body + ebml.size);
  if (!segment || segment.id !== ID.Segment) throw Error("Missing segment.");
  const end =
    segment.size === unknownSize
      ? r.size
      : Math.min(r.size, segment.body + segment.size);
  let scale = 1e6,
    track = 0,
    found:
      | Omit<AudioIndex, "times" | "offsets" | "sizes" | "keys" | "count">
      | undefined;
  const trackDelays = new Map<number, number>(); // trackNumber -> delay in seconds
  let earliest = Infinity;
  const list = new Growable();
  let at = segment.body;
  while (at < end) {
    const h = await header(r, at);
    if (!h) break;
    if (h.id === ID.Info && h.size !== unknownSize) {
      for (const c of children(await r.bytes(h.body, h.size)))
        if (c.id === ID.TimestampScale) scale = uintOf(c.data);
    } else if (h.id === ID.Tracks && h.size !== unknownSize) {
      for (const entry of children(await r.bytes(h.body, h.size))) {
        if (entry.id !== ID.TrackEntry) continue;
        const fields = children(entry.data);
        const get = (id: number) => fields.find((f) => f.id === id)?.data;
        const num = uintOf(get(ID.TrackNumber) ?? new Uint8Array());
        const delayBytes = get(ID.CodecDelay);
        const delayNs = delayBytes ? uintOf(delayBytes) : 0;
        const priv0 = get(ID.CodecPrivate);
        const codecId = new TextDecoder().decode(get(ID.CodecID));
        const trackDelaySec =
          delayNs > 0
            ? delayNs / 1e9
            : codecId === "A_OPUS" && priv0 && priv0.length >= 12
              ? (priv0[10] | (priv0[11] << 8)) / 48000
              : 0;
        if (num) trackDelays.set(num, trackDelaySec);
        if (found || uintOf(get(ID.TrackType) ?? new Uint8Array()) !== type)
          continue;
        const codec =
          type !== 2
            ? videoCodec(codecId, priv0)
            : codecId === "A_OPUS"
              ? "opus"
              : codecId === "A_VORBIS"
                ? "vorbis"
                : undefined;
        if (!codec) throw Error("Unsupported audio codec " + codecId + ".");
        const audio = children(get(ID.Audio) ?? new Uint8Array());
        const rate = audio.find((a) => a.id === ID.SamplingFrequency);
        const channels = audio.find((a) => a.id === ID.Channels);
        const description = priv0 ? new Uint8Array(priv0) : undefined;
        // Opus always decodes at 48 kHz; CodecDelay / OpusHead carry pre-skip.
        const sampleRate =
          codec === "opus" ? 48000 : rate ? floatOf(rate.data) : 48000;
        const skip =
          codec === "opus" ? Math.round(trackDelaySec * sampleRate) : 0;
        track = num;
        found = {
          codec,
          sampleRate,
          channels: channels ? uintOf(channels.data) : 2,
          description,
          skip,
          tickUs: Math.max(1, Math.round(scale / 1000)),
        };
      }
    } else if (h.id === ID.Cluster) {
      const stop =
        h.size === unknownSize ? end : Math.min(end, h.body + h.size);
      let base = 0,
        c = h.body;
      while (c < stop) {
        const e = await header(r, c);
        if (!e || e.size === unknownSize) break;
        if (h.size === unknownSize && segmentChildren.has(e.id)) break;
        if (e.body + e.size > r.size) {
          c = r.size; // Truncated recording: keep the packets already found.
          break;
        }
        if (e.id === ID.Timestamp) base = uintOf(await r.bytes(e.body, e.size));
        else if (e.id === ID.SimpleBlock || e.id === ID.BlockGroup) {
          let block = e,
            groupKey = true;
          if (e.id === ID.BlockGroup) {
            let g = e.body,
              inner: Header | undefined;
            groupKey = true;
            while (g < e.body + e.size) {
              const x = await header(r, g);
              if (!x || x.size === unknownSize) break;
              if (x.id === ID.Block) inner = x;
              if (x.id === 0xfb) groupKey = false; // ReferenceBlock
              g = x.body + x.size;
            }
            if (!inner) {
              c = e.body + e.size;
              continue;
            }
            block = inner;
          }
          const head = await r.bytes(block.body, Math.min(12, block.size));
          const number = vint(head, 0, false);
          if (head.length >= number.length + 3) {
            const rel = new DataView(
              head.buffer,
              head.byteOffset + number.length,
              2,
            ).getInt16(0);
            const rawSec = ((base + rel) * scale) / 1e9;
            const ptsSec = rawSec - (trackDelays.get(number.value) ?? 0);
            if (ptsSec < earliest) earliest = ptsSec;
            if (number.value === track && found) {
              const flags = head[number.length + 2];
              if (flags & 0x06 && type === 2)
                throw Error("Laced Matroska audio is not supported.");
              const offset = block.body + number.length + 3;
              list.push(
                rawSec,
                offset,
                block.body + block.size - offset,
                e.id === ID.SimpleBlock ? !!(flags & 0x80) : groupKey,
              );
            }
          }
        }
        c = e.body + e.size;
      }
      at = c;
      continue;
    }
    if (h.size === unknownSize) break;
    at = h.body + h.size;
  }
  if (!found) throw Error(type === 2 ? "No audio track." : "No video track.");
  // Normalize non-zero stream-copied container origins across all tracks so
  // relative A/V offsets are preserved while the timeline begins at 0.
  const origin = Number.isFinite(earliest) && earliest > 0.05 ? earliest : 0;
  if (origin > 0) {
    for (let i = 0; i < list.count; i++) list.times[i] -= origin;
  }
  return { ...found, ...list };
}

// ---------------------------------------------------------------- ISO BMFF

function boxes(data: Uint8Array, from = 0, to = data.length) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const out: { type: string; body: Uint8Array; start: number }[] = [];
  let at = from;
  while (at + 8 <= to) {
    let size = view.getUint32(at),
      head = 8;
    const type = String.fromCharCode(...data.subarray(at + 4, at + 8));
    if (size === 1) {
      size = Number(view.getBigUint64(at + 8));
      head = 16;
    } else if (size === 0) size = to - at;
    if (size < head || at + size > to) break;
    out.push({ type, body: data.subarray(at + head, at + size), start: at });
    at += size;
  }
  return out;
}
function find(data: Uint8Array, path: string) {
  let body: Uint8Array | undefined = data;
  for (const type of path.split(".")) {
    body = body && boxes(body).find((b) => b.type === type)?.body;
  }
  return body;
}
const dv = (b: Uint8Array) =>
  new DataView(b.buffer, b.byteOffset, b.byteLength);

function esdsConfig(esds: Uint8Array) {
  // Walk descriptors after the 4-byte full box header looking for tag 5.
  let at = 4;
  const length = () => {
    let n = 0;
    for (let i = 0; i < 4; i++) {
      const b = esds[at++];
      n = (n << 7) | (b & 0x7f);
      if (!(b & 0x80)) break;
    }
    return n;
  };
  let object = 0x40;
  while (at < esds.length) {
    const tag = esds[at++];
    const size = length();
    if (tag === 3) {
      const flags = esds[at + 2];
      at += 3 + (flags & 0x80 ? 2 : 0);
      if (flags & 0x40) at += 1 + esds[at];
      if (flags & 0x20) at += 2;
    } else if (tag === 4) {
      object = esds[at];
      at += 13;
    } else if (tag === 5) return { object, config: esds.slice(at, at + size) };
    else at += size;
  }
  return { object, config: undefined };
}

async function movieBox(blob: Blob) {
  const r = new BlobReader(blob, 65536);
  let at = 0;
  while (at + 8 <= r.size) {
    const head = dv(await r.bytes(at, Math.min(16, r.size - at)));
    let size = head.getUint32(0);
    const type = String.fromCharCode(
      head.getUint8(4),
      head.getUint8(5),
      head.getUint8(6),
      head.getUint8(7),
    );
    let skip = 8;
    if (size === 1) {
      size = Number(head.getBigUint64(8));
      skip = 16;
    } else if (size === 0) size = r.size - at;
    if (size < skip || size > r.size - at) break;
    if (type === "moov") {
      if (size > 256 * 1024 * 1024) throw Error("Movie index is too large.");
      return blob.slice(at + skip, at + size);
    }
    at += size;
  }
  throw Error("Missing movie index.");
}

// Firefox can initially expose only the first elst segment of a paused Mac
// recording as duration. Trust a longer movie clock only when confirmed by a
// matching edit list. Read a bounded prefix and skip mdat via the box size.
export async function editedDuration(blob: Blob, reported: number) {
  if (!/mp4|quicktime|x-m4[av]/i.test(blob.type)) return reported;
  const moov = await movieBox(blob);
  const prefix = new Uint8Array(await moov.slice(0, 65536).arrayBuffer());
  const header = find(prefix, "mvhd");
  if (!header) return reported;
  const wide = header[0] === 1;
  const clock = dv(header);
  const scale = clock.getUint32(wide ? 20 : 12);
  const ticks = wide ? Number(clock.getBigUint64(24)) : clock.getUint32(16);
  if (!scale || !Number.isSafeInteger(ticks) || ticks <= reported * scale + 1)
    return reported;
  const data =
    prefix.length === moov.size
      ? prefix
      : new Uint8Array(await moov.arrayBuffer());
  for (const track of boxes(data)) {
    if (track.type !== "trak") continue;
    const edits = find(track.body, "edts.elst");
    if (!edits) continue;
    const view = dv(edits),
      wide = edits[0] === 1;
    const count = view.getUint32(4),
      stride = wide ? 20 : 12;
    if (count < 2 || count * stride + 8 > edits.length) continue;
    const length = (at: number) =>
      wide ? Number(view.getBigUint64(at)) : view.getUint32(at);
    if (Math.abs(length(8) - reported * scale) > 1) continue;
    let sum = 0;
    for (let i = 0; i < count; i++) sum += length(8 + i * stride);
    if (sum === ticks) return ticks / scale;
  }
  return reported;
}

export async function mp4Audio(
  blob: Blob,
  handler = "soun",
): Promise<AudioIndex> {
  const moov = new Uint8Array(await (await movieBox(blob)).arrayBuffer());
  const mvhd = find(moov, "mvhd");
  const movieScale =
    (mvhd
      ? mvhd[0] === 1
        ? dv(mvhd).getUint32(20)
        : dv(mvhd).getUint32(12)
      : 1000) || 1000;
  for (const trak of boxes(moov).filter((b) => b.type === "trak")) {
    const hdlr = find(trak.body, "mdia.hdlr");
    if (!hdlr || String.fromCharCode(...hdlr.subarray(8, 12)) !== handler)
      continue;
    const mdhd = find(trak.body, "mdia.mdhd")!;
    const scale =
      mdhd[0] === 1 ? dv(mdhd).getUint32(20) : dv(mdhd).getUint32(12);
    const stbl = find(trak.body, "mdia.minf.stbl");
    const stsd = stbl && find(stbl, "stsd");
    if (!stbl || !stsd) continue;
    const entry = boxes(stsd, 8)[0];
    if (!entry) continue;
    const e = dv(entry.body);
    let channels = e.getUint16(16),
      sampleRate = e.getUint32(24) >>> 16;
    const inner = boxes(entry.body, 28);
    let codec: string,
      description: Uint8Array<ArrayBuffer> | undefined,
      skip = 0;
    if (handler !== "soun") {
      const config = boxes(entry.body, 78);
      const avcC = config.find((b) => b.type === "avcC")?.body;
      const vpcC = config.find((b) => b.type === "vpcC")?.body;
      const av1C = config.find((b) => b.type === "av1C")?.body;
      if ((entry.type === "avc1" || entry.type === "avc3") && avcC) {
        codec = videoCodec("V_MPEG4/ISO/AVC", avcC);
        description = new Uint8Array(avcC);
      } else if (entry.type === "vp09" && vpcC && vpcC.length >= 7)
        codec =
          "vp09." +
          [vpcC[4], vpcC[5], vpcC[6] >> 4]
            .map((n) => String(n).padStart(2, "0"))
            .join(".");
      else if (entry.type === "av01" && av1C) {
        codec = videoCodec("V_AV1", av1C);
        description = new Uint8Array(av1C);
      } else codec = entry.type;
      channels = 0;
      sampleRate = scale;
    } else if (entry.type === "mp4a") {
      const esds = inner.find((b) => b.type === "esds");
      const { object, config } = esdsConfig(esds?.body ?? new Uint8Array());
      if (object === 0x6b || object === 0x69) codec = "mp3";
      else {
        if (!config || config.length < 2) throw Error("Missing AAC config.");
        codec = "mp4a.40." + (config[0] >> 3);
        description = config;
      }
    } else if (entry.type === "Opus") {
      const d = inner.find((b) => b.type === "dOps")?.body;
      if (!d) throw Error("Missing Opus config.");
      const v = dv(d);
      channels = d[1];
      skip = v.getUint16(2);
      sampleRate = 48000;
      const head = new Uint8Array(19);
      head.set(new TextEncoder().encode("OpusHead"));
      const h = new DataView(head.buffer);
      head[8] = 1;
      head[9] = channels;
      h.setUint16(10, skip, true);
      h.setUint32(12, v.getUint32(4), true);
      h.setInt16(16, v.getInt16(8), true);
      head[18] = d[10];
      if (d[10]) throw Error("Multichannel Opus is not supported.");
      description = head;
      codec = "opus";
    } else throw Error("Unsupported audio sample entry " + entry.type + ".");
    // Parse ISO BMFF edit list, including leading/mid empty edits (media_time == -1).
    type EditSeg = { outStart: number; outEnd: number; mediaStart: number };
    const edits: EditSeg[] = [];
    const elst = find(trak.body, "edts.elst");
    if (elst) {
      const v = dv(elst),
        wide = elst[0] === 1,
        n = v.getUint32(4);
      let timeline = 0;
      for (let i = 0, p = 8; i < n; i++, p += wide ? 20 : 12) {
        const segDurRaw = wide ? Number(v.getBigUint64(p)) : v.getUint32(p);
        const media = wide ? Number(v.getBigInt64(p + 8)) : v.getInt32(p + 4);
        const segDur = segDurRaw > 0 ? segDurRaw / movieScale : Infinity;
        if (media < 0) {
          if (Number.isFinite(segDur)) timeline += segDur;
        } else {
          edits.push({
            outStart: timeline,
            outEnd: timeline + segDur,
            mediaStart: media,
          });
          if (Number.isFinite(segDur)) timeline += segDur;
        }
      }
    }
    const mapTime = (mediaTicks: number) => {
      if (!edits.length) return mediaTicks / scale;
      if (edits.length === 1)
        return edits[0].outStart + (mediaTicks - edits[0].mediaStart) / scale;
      for (const seg of edits) {
        const rel = (mediaTicks - seg.mediaStart) / scale;
        if (rel >= -1e-6 && seg.outStart + rel < seg.outEnd - 1e-6)
          return seg.outStart + rel;
      }
      const fallback =
        mediaTicks < edits[0].mediaStart ? edits[0] : edits[edits.length - 1];
      return fallback.outStart + (mediaTicks - fallback.mediaStart) / scale;
    };
    // Opus pre-skip is applied by the edit list in ISO BMFF when an edit list exists.
    if (codec === "opus" && edits.length > 0) skip = 0;
    const table = (t: string) => find(stbl, t);
    const stts = table("stts"),
      stsc = table("stsc"),
      stsz = table("stsz"),
      stco = table("stco") ?? table("co64");
    if (!stts || !stsc || !stsz || !stco)
      throw Error("Incomplete sample table.");
    const wide = !table("stco");
    const sz = dv(stsz),
      fixed = sz.getUint32(4),
      count = sz.getUint32(8);
    // Validate the declared packet count before allocating a composition
    // offset for every sample or expanding a fixed-size run.
    if (fixed ? fixed * count > blob.size : 12 + count * 4 > stsz.length)
      throw Error("Invalid sample count.");
    const list = new Growable();
    const stss = table("stss");
    const syncs = stss ? new Set<number>() : undefined;
    if (stss)
      for (let i = 0, n = dv(stss).getUint32(4); i < n; i++)
        syncs!.add(dv(stss).getUint32(8 + i * 4) - 1);
    // Composition offsets give presentation times for reordered pictures.
    const ctts = table("ctts");
    const shifts = ctts ? new Int32Array(sz.getUint32(8)) : undefined;
    if (ctts) {
      const cv2 = dv(ctts);
      let k = 0;
      for (let i = 0, n = cv2.getUint32(4); i < n; i++) {
        const runCount = cv2.getUint32(8 + i * 8);
        const shift =
          ctts[0] === 1 ? cv2.getInt32(12 + i * 8) : cv2.getUint32(12 + i * 8);
        for (let j = 0; j < runCount && k < shifts!.length; j++)
          shifts![k++] = shift;
      }
    }
    const tv = dv(stts),
      cv = dv(stsc),
      ov = dv(stco);
    const runs = cv.getUint32(4),
      chunks = ov.getUint32(4);
    let sample = 0,
      dts = 0,
      sttsEntry = 0,
      sttsLeft = tv.getUint32(4) ? tv.getUint32(8) : 0;
    for (let run = 0; run < runs && sample < count; run++) {
      const first = cv.getUint32(8 + run * 12) - 1;
      const per = cv.getUint32(12 + run * 12);
      const next =
        run + 1 < runs ? cv.getUint32(8 + (run + 1) * 12) - 1 : chunks;
      for (let chunk = first; chunk < next && sample < count; chunk++) {
        let offset = wide
          ? Number(ov.getBigUint64(8 + chunk * 8))
          : ov.getUint32(8 + chunk * 4);
        for (let k = 0; k < per && sample < count; k++, sample++) {
          const size = fixed || sz.getUint32(12 + sample * 4);
          while (!sttsLeft && sttsEntry + 1 < tv.getUint32(4))
            sttsLeft = tv.getUint32(8 + ++sttsEntry * 8);
          list.push(
            mapTime(dts + (shifts?.[sample] ?? 0)),
            offset,
            size,
            !syncs || syncs.has(sample),
          );
          dts += tv.getUint32(12 + sttsEntry * 8);
          sttsLeft--;
          offset += size;
        }
      }
    }
    return {
      codec,
      sampleRate,
      channels,
      description,
      skip,
      tickUs: Math.max(1, Math.round(1e6 / scale)),
      ...list,
    };
  }
  throw Error(handler === "soun" ? "No audio track." : "No video track.");
}

function matroska(head: Uint8Array) {
  return (
    head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3
  );
}
// A picture reader needs only the video index. Avoid scanning a large
// WebM a second time, or allocating an unused table for its audio packets.
export async function videoIndex(blob: Blob) {
  const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
  return matroska(head) ? matroskaAudio(blob, 1) : mp4Audio(blob, "vide");
}

// Packet tables of both tracks, for checking a finished export.
export async function packetCounts(blob: Blob) {
  const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  const mkv = matroska(head);
  const video = await (mkv ? matroskaAudio(blob, 1) : mp4Audio(blob, "vide"));
  const audio = await (mkv ? matroskaAudio(blob, 2) : mp4Audio(blob)).catch(
    () => undefined,
  );
  return { video, audio };
}

export async function audioIndex(blob: Blob, mime: string) {
  const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  if (matroska(head)) return matroskaAudio(blob);
  if (
    String.fromCharCode(...head.subarray(4, 8)) === "ftyp" ||
    /mp4|quicktime/.test(mime)
  )
    return mp4Audio(blob);
  throw Error("Unsupported container.");
}

// Some WebKit builds crash on VP8 BlockAdditional alpha packets, even though
// canPlayType advertises VP8. Only recognise a complete indexed capture with
// the layout we can repack. Keep the time base and track set unambiguous.
export async function alphaCapture(blob: Blob) {
  if (!matroska(new Uint8Array(await blob.slice(0, 4).arrayBuffer()))) return;
  const r = new BlobReader(blob, 65536);
  const ebml = await header(r, 0);
  if (ebml?.id !== 0x1a45dfa3 || ebml.size < 0) return;
  const segment = await header(r, ebml.body + ebml.size);
  if (segment?.id !== ID.Segment || segment.body + segment.size !== r.size)
    return;
  let ms = 0;
  for (let at = segment.body; at < Math.min(r.size, 65536);) {
    const h = await header(r, at);
    if (!h || h.size < 0 || h.body + h.size > 65536) return;
    const fields =
      h.id === ID.Info || h.id === ID.Tracks
        ? children(await r.bytes(h.body, h.size))
        : [];
    if (h.id === ID.Info) {
      const scale = fields.find((f) => f.id === ID.TimestampScale)?.data;
      if (scale && uintOf(scale) !== 1000000) return;
      const ticks = fields.find((f) => f.id === 0x4489)?.data;
      if (ticks) ms = floatOf(ticks);
    } else if (h.id === ID.Tracks) {
      if (!Number.isFinite(ms) || ms <= 0) return;
      const tracks = fields
        .filter((f) => f.id === ID.TrackEntry)
        .map((t) => children(t.data));
      const codec = (i: number) =>
        new TextDecoder().decode(
          tracks[i]?.find((f) => f.id === ID.CodecID)?.data,
        );
      if (tracks.length !== 2 || codec(0) !== "V_VP8" || codec(1) !== "A_OPUS")
        return;
      const video = tracks[0].find((f) => f.id === 0xe0);
      if (!video) return;
      const props = children(video.data);
      const attr = (id: number) =>
        uintOf(props.find((f) => f.id === id)?.data ?? new Uint8Array());
      const width = attr(0xb0),
        height = attr(0xba);
      if (
        attr(0x53c0) === 1 &&
        width > 0 &&
        width <= 8192 &&
        height > 0 &&
        height <= 8192
      )
        return { width, height, ms };
      return;
    }
    at = h.body + h.size;
  }
}
