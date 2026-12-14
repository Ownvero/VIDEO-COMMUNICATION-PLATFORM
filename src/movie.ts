// Fast-start ISO BMFF for the WebCodecs AVC, AAC and Opus registrations.
// https://www.w3.org/TR/webcodecs-avc-codec-registration/
// https://www.w3.org/TR/webcodecs-aac-codec-registration/
// https://opus-codec.org/docs/opus_in_isobmff.html
// https://mp4ra.org/registered-types/boxes
// https://developer.apple.com/documentation/quicktime-file-format/edit_list_atom
//
// MovieWriter streams samples to a caller-supplied writer and keeps only the
// sample tables, so the payload can live on disk. The index is placed ahead
// of the payload once every sample size is known.
type Bytes = Uint8Array<ArrayBuffer>;
export type Movie = {
  width: number;
  height: number;
  avc: Bytes;
  video: Bytes[];
  keys: number[]; // One-based indices in decoding order. Baseline AVC has no B frames.
  aac?: Bytes;
  audio?: Bytes[];
  priming: number; // AAC samples before the first audible sample.
  ticks: number; // Timeline length in 1/44100 s.
};
export type SoundTrack = {
  codec: "aac" | "opus";
  config: Bytes; // AudioSpecificConfig, or OpusHead for Opus
  channels: number;
  priming: number; // samples skipped by the edit list
};
export type MovieSpec = {
  width: number;
  height: number;
  avc: Bytes;
  fps: number;
  rate: number; // movie and audio timescale
  sound?: SoundTrack;
};

const max = 0xffffffff;
function requireMP4(ok: unknown, detail: string): asserts ok {
  if (!ok) throw Error("Cannot create MP4. " + detail);
}
const zero = (n: number) => new Uint8Array(n);
const text = (value: string) => new TextEncoder().encode(value);
function words(values: ArrayLike<number>, size = 4) {
  const bytes = zero(values.length * size),
    view = new DataView(bytes.buffer);
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    requireMP4(
      Number.isInteger(v) && v >= 0 && v < 2 ** (8 * size),
      "Integer out of range.",
    );
    if (size === 8) view.setBigUint64(i * size, BigInt(v));
    else if (size === 4) view.setUint32(i * size, v);
    else view.setUint16(i * size, v);
  }
  return bytes;
}
const u32 = (...n: number[]) => words(n);
const u16 = (...n: number[]) => words(n, 2);
function join(...parts: Bytes[]) {
  const bytes = zero(parts.reduce((sum, p) => sum + p.byteLength, 0));
  let start = 0;
  for (const p of parts) {
    bytes.set(p, start);
    start += p.byteLength;
  }
  return bytes;
}
function box(type: string, ...contents: Bytes[]) {
  const size = contents.reduce((sum, p) => sum + p.byteLength, 8);
  return join(u32(size), text(type), ...contents);
}
// Version zero and three bytes of flags.
const full = (type: string, flags: number, ...body: Bytes[]) =>
  box(type, u32(flags), ...body);
const identity = u32(65536, 0, 0, 0, 65536, 0, 0, 0, 0x40000000);
const reference = join(zero(6), u16(1));

function picture(s: MovieSpec) {
  return box(
    "avc1",
    reference,
    zero(16),
    u16(s.width, s.height),
    u32(72 * 65536, 72 * 65536, 0),
    u16(1),
    zero(32),
    u16(24, 0xffff),
    box("avcC", s.avc),
  );
}

function aacEntry(asc: Bytes, rate: number, channels: number) {
  // Compact ES descriptors. The ASC bound keeps every length below 128.
  function descriptor(tag: number, ...parts: Bytes[]) {
    const data = join(...parts);
    requireMP4(data.length < 128, "AAC configuration is too large.");
    return join(Uint8Array.of(tag, data.length), data);
  }
  const decoder = descriptor(
    4,
    Uint8Array.of(0x40, 0x15),
    zero(11),
    descriptor(5, asc),
  );
  const es = descriptor(
    3,
    u16(2),
    zero(1),
    decoder,
    descriptor(6, Uint8Array.of(2)),
  );
  return box(
    "mp4a",
    reference,
    zero(8),
    u16(channels, 16, 0, 0),
    u32(rate * 65536),
    full("esds", 0, es),
  );
}

function opusEntry(head: Bytes, channels: number, priming: number) {
  const h = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const dOps = join(
    Uint8Array.of(0, channels),
    u16(priming),
    u32(h.getUint32(12, true)),
    u16(h.getUint16(16, true)),
    Uint8Array.of(0),
  );
  return box(
    "Opus",
    reference,
    zero(8),
    u16(channels, 16, 0, 0),
    u32(48000 * 65536),
    box("dOps", dOps),
  );
}

// Run-length sample durations.
function durations(values: ArrayLike<number>) {
  const runs: number[] = [];
  for (let i = 0; i < values.length; i++) {
    const n = runs.length;
    if (n && runs[n - 1] === values[i]) runs[n - 2]++;
    else runs.push(1, values[i]);
  }
  return full("stts", 0, u32(runs.length / 2), words(runs));
}

class Table {
  sizes: number[] = [];
  offsets: number[] = [];
  lengths: number[] = [];
}

export class MovieWriter {
  readonly spec: MovieSpec;
  private readonly write: (b: Bytes) => void;
  private v = new Table();
  private a = new Table();
  private keys: number[] = [];
  private bytes = 0;
  readonly videoScale: number;
  readonly step: number;
  constructor(spec: MovieSpec, write: (b: Bytes) => void) {
    requireMP4(
      [spec.width, spec.height].every(
        (n) => Number.isInteger(n) && n > 0 && n <= 65535,
      ),
      "Invalid image size.",
    );
    requireMP4(
      spec.avc.length >= 7 &&
        spec.avc.length < 65536 &&
        spec.avc[0] === 1 &&
        spec.avc[1] === 66,
      "Expected a Baseline AVC configuration.",
    );
    requireMP4(
      Number.isInteger(spec.fps) && spec.fps > 0 && spec.fps <= 240,
      "Invalid frame rate.",
    );
    requireMP4(
      Number.isInteger(spec.rate) && spec.rate > 0,
      "Invalid timescale.",
    );
    const s = spec.sound;
    if (s) {
      requireMP4(
        Number.isInteger(s.priming) && s.priming >= 0 && s.priming <= 0xffff,
        "Invalid audio delay.",
      );
      if (s.codec === "aac")
        requireMP4(
          s.config.length >= 2 && s.config.length <= 64,
          "Invalid AAC configuration.",
        );
      else
        requireMP4(
          spec.rate === 48000 &&
            s.config.length >= 19 &&
            new TextDecoder().decode(s.config.subarray(0, 8)) === "OpusHead",
          "Opus needs an OpusHead and a 48 kHz timescale.",
        );
    }
    this.spec = spec;
    this.write = write;
    this.videoScale = spec.rate % spec.fps === 0 ? spec.rate : spec.fps * 1000;
    this.step = this.videoScale / spec.fps;
  }
  get size() {
    return this.bytes;
  }
  get frames() {
    return this.v.sizes.length;
  }
  get packets() {
    return this.a.sizes.length;
  }
  private add(t: Table, b: Bytes, length: number) {
    requireMP4(
      b instanceof Uint8Array && b.byteLength > 0,
      "Empty media sample.",
    );
    t.sizes.push(b.byteLength);
    t.offsets.push(this.bytes);
    t.lengths.push(length);
    this.bytes += b.byteLength;
    this.write(b);
  }
  video(b: Bytes, key: boolean) {
    if (key) this.keys.push(this.v.sizes.length + 1);
    requireMP4(this.keys[0] === 1, "Missing initial keyframe.");
    this.add(this.v, b, this.step);
  }
  audio(b: Bytes, samples: number) {
    requireMP4(this.spec.sound, "No audio track.");
    requireMP4(Number.isInteger(samples) && samples > 0, "Invalid packet.");
    this.add(this.a, b, samples);
  }
  // ftyp, moov and the mdat header, to precede the payload written so far.
  header(ticks: number): Bytes {
    const { spec, v, a } = this;
    const rate = spec.rate;
    requireMP4(
      Number.isInteger(ticks) && ticks > 0 && ticks <= max,
      "Invalid duration.",
    );
    const count = v.sizes.length;
    requireMP4(
      count === Math.ceil((ticks * spec.fps) / rate),
      "Video duration and frame count disagree.",
    );
    const sound = a.sizes.length ? spec.sound : undefined;
    requireMP4(!spec.sound || sound, "Missing audio samples.");
    const audioLength = a.lengths.reduce((s, n) => s + n, 0);
    if (sound)
      requireMP4(
        audioLength > sound.priming && audioLength <= max,
        "Invalid audio duration.",
      );
    const vLength = Math.round((ticks * this.videoScale) / rate);
    const tail = vLength - (count - 1) * this.step;
    requireMP4(tail > 0 && tail <= this.step, "Invalid final frame.");
    v.lengths[count - 1] = tail;
    const ftyp = box("ftyp", text("isom"), u32(512), text("isomiso2avc1mp41"));
    const mvhd = full(
      "mvhd",
      0,
      u32(0, 0, rate, ticks, 65536),
      u16(256),
      zero(10),
      identity,
      zero(24),
      u32(sound ? 3 : 2),
    );
    const track = (video: boolean, base: number, wide: boolean) => {
      const t = video ? v : a;
      const mediaLength = video ? vLength : audioLength;
      const presented = video
        ? ticks
        : Math.min(ticks, audioLength - sound!.priming);
      const tkhd = full(
        "tkhd",
        7,
        u32(0, 0, video ? 1 : 2, 0, presented),
        zero(8),
        u16(0, 0, video ? 0 : 256, 0),
        identity,
        video ? u32(spec.width * 65536, spec.height * 65536) : zero(8),
      );
      // A short audio tail ends naturally. The video track defines length.
      const edts = video
        ? zero(0)
        : box(
            "edts",
            full("elst", 0, u32(1, presented, sound!.priming, 65536)),
          );
      const mdhd = full(
        "mdhd",
        0,
        u32(0, 0, video ? this.videoScale : rate, mediaLength),
        u16(0x55c4, 0),
      );
      const hdlr = full(
        "hdlr",
        0,
        zero(4),
        text(video ? "vide" : "soun"),
        zero(12),
        text(video ? "Video\0" : "Audio\0"),
      );
      const media = video ? full("vmhd", 1, zero(8)) : full("smhd", 0, zero(4));
      const dinf = box("dinf", full("dref", 0, u32(1), full("url ", 1)));
      // Explicit pre-roll. Apple decoders otherwise assume an additional
      // 2112-sample AAC delay on top of the presentation edit. Opus needs
      // 80 ms of decoded audio before a random access point.
      // https://developer.apple.com/documentation/quicktime-file-format/example_representing_encoder_delay_explicitly
      const roll = video
        ? 0
        : sound!.codec === "aac"
          ? 1
          : Math.ceil(3840 / Math.max(1, t.lengths[0]));
      const entry = video
        ? picture(spec)
        : sound!.codec === "aac"
          ? aacEntry(sound!.config, rate, sound!.channels)
          : opusEntry(sound!.config, sound!.channels, sound!.priming);
      const stbl = box(
        "stbl",
        full("stsd", 0, u32(1), entry),
        durations(t.lengths),
        video
          ? zero(0)
          : box(
              "sgpd",
              u32(1 << 24),
              text("roll"),
              u32(2, 1),
              u16(0x10000 - roll),
            ),
        video
          ? zero(0)
          : full("sbgp", 0, text("roll"), u32(1, t.sizes.length, 1)),
        video
          ? full("stss", 0, u32(this.keys.length), words(this.keys))
          : zero(0),
        full("stsc", 0, u32(1, 1, 1, 1)),
        full("stsz", 0, u32(0, t.sizes.length), words(t.sizes)),
        wide
          ? full(
              "co64",
              0,
              u32(t.sizes.length),
              words(
                t.offsets.map((n) => base + n),
                8,
              ),
            )
          : full(
              "stco",
              0,
              u32(t.sizes.length),
              words(t.offsets.map((n) => base + n)),
            ),
      );
      return box(
        "trak",
        tkhd,
        edts,
        box("mdia", mdhd, hdlr, box("minf", media, dinf, stbl)),
      );
    };
    // Offsets have fixed width, so measure the complete index first, then
    // relocate it ahead of the payload.
    const index = (base: number, wide: boolean) =>
      box(
        "moov",
        mvhd,
        track(true, base, wide),
        sound ? track(false, base, wide) : zero(0),
      );
    const large = this.bytes + 8 > max;
    const mdat = large
      ? join(u32(1), text("mdat"), words([this.bytes + 16], 8))
      : join(u32(this.bytes + 8), text("mdat"));
    // Measure with 64-bit offsets (valid for any size), then use 32-bit
    // offsets whenever the whole file still fits below 4 GiB.
    let wide = true;
    let base = ftyp.length + index(0, true).length + mdat.length;
    if (base + this.bytes <= max) {
      wide = false;
      base = ftyp.length + index(0, false).length + mdat.length;
    }
    return join(ftyp, index(base, wide), mdat);
  }
}

// Interleaved in-memory movie with 44.1 kHz AAC at 30 fps (0.3 contract).
export function movie(m: Movie): Blob {
  const { video, keys, aac, priming, ticks } = m;
  const audio = m.audio ?? [];
  const rate = 44100,
    frame = rate / 30,
    packet = 1024;
  requireMP4(
    Number.isInteger(ticks) &&
      ticks > 0 &&
      ticks <= max &&
      video.length === Math.ceil(ticks / frame),
    "Video duration and frame count disagree.",
  );
  requireMP4(
    keys.length <= video.length && keys[0] === 1,
    "Missing initial keyframe.",
  );
  for (let i = 0; i < keys.length; i++)
    requireMP4(
      Number.isInteger(keys[i]) &&
        keys[i] <= video.length &&
        (i === 0 || keys[i] > keys[i - 1]),
      "Invalid keyframe list.",
    );
  requireMP4(
    Number.isInteger(priming) && priming >= 0 && priming <= 0x7fffffff,
    "Invalid AAC delay.",
  );
  if (audio.length) {
    requireMP4(
      aac &&
        aac.length >= 2 &&
        aac.length <= 64 &&
        aac[0] === 0x12 &&
        (aac[1] & 0xfc) === 0x10,
      "Expected stereo AAC-LC at 44.1 kHz.",
    );
    requireMP4(
      audio.length * packet > priming && audio.length * packet <= max,
      "Invalid AAC duration.",
    );
  } else requireMP4(!aac && priming === 0, "Missing AAC samples.");
  const parts: Bytes[] = [];
  const out = new MovieWriter(
    {
      width: m.width,
      height: m.height,
      avc: m.avc,
      fps: 30,
      rate,
      sound: audio.length
        ? { codec: "aac", config: aac!, channels: 2, priming }
        : undefined,
    },
    (b) => parts.push(b),
  );
  const key = new Set(keys);
  let i = 0,
    j = 0;
  while (i < video.length || j < audio.length) {
    const picture =
      i < video.length &&
      (j === audio.length || i * frame <= j * packet - priming);
    if (picture) out.video(video[i], key.has(++i));
    else out.audio(audio[j++], packet);
  }
  return new Blob([out.header(ticks), ...parts], { type: "video/mp4" });
}
