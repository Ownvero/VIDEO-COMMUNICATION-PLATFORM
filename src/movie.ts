// Non-fragmented ISO BMFF for the WebCodecs AVC and AAC registrations.
// https://www.w3.org/TR/webcodecs-avc-codec-registration/
// https://www.w3.org/TR/webcodecs-aac-codec-registration/
// https://mp4ra.org/registered-types/boxes
// https://developer.apple.com/documentation/quicktime-file-format/edit_list_atom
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

const rate = 44100,
  frame = rate / 30,
  packet = 1024,
  max = 0xffffffff;
function requireMP4(ok: unknown, detail: string): asserts ok {
  if (!ok) throw Error("Cannot create MP4. " + detail);
}
const zero = (n: number) => new Uint8Array(n);
const text = (value: string) => new TextEncoder().encode(value);
function words(values: number[], size = 4) {
  const bytes = zero(values.length * size),
    view = new DataView(bytes.buffer);
  values.forEach((v, i) => {
    requireMP4(
      Number.isInteger(v) && v >= 0 && v < 2 ** (8 * size),
      "Integer out of range.",
    );
    if (size === 4) view.setUint32(i * size, v);
    else view.setUint16(i * size, v);
  });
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

function picture(m: Movie) {
  return box(
    "avc1",
    reference,
    zero(16),
    u16(m.width, m.height),
    u32(72 * 65536, 72 * 65536, 0),
    u16(1),
    zero(32),
    u16(24, 0xffff),
    box("avcC", m.avc),
  );
}

function sound(asc: Bytes) {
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
    u16(2, 16, 0, 0),
    u32(rate * 65536),
    full("esds", 0, es),
  );
}

// A partial last picture occupies the exact remaining timeline interval.
// AAC packets keep their coded duration. The edit list crops priming and padding.
function timing(count: number, step: number, duration: number) {
  const tail = duration - (count - 1) * step;
  return full(
    "stts",
    0,
    tail === step || count === 1
      ? u32(1, count, tail)
      : u32(2, count - 1, step, 1, tail),
  );
}

function track(m: Movie, video: boolean, offsets: number[], base: number) {
  const samples = video ? m.video : m.audio!;
  const mediaLength = video ? m.ticks : samples.length * packet;
  const presented = video
    ? m.ticks
    : Math.min(m.ticks, mediaLength - m.priming);
  const header = full(
    "tkhd",
    7,
    u32(0, 0, video ? 1 : 2, 0, presented),
    zero(8),
    u16(0, 0, video ? 0 : 256, 0),
    identity,
    video ? u32(m.width * 65536, m.height * 65536) : zero(8),
  );
  // A short audio tail ends naturally. The video track defines movie length.
  const edits = video
    ? zero(0)
    : box("edts", full("elst", 0, u32(1, presented, m.priming, 65536)));
  const mdhd = full("mdhd", 0, u32(0, 0, rate, mediaLength), u16(0x55c4, 0));
  const hdlr = full(
    "hdlr",
    0,
    zero(4),
    text(video ? "vide" : "soun"),
    zero(12),
    text(video ? "Video\0" : "Audio\0"),
  );
  const media = video ? full("vmhd", 1, zero(8)) : full("smhd", 0, zero(4));
  const data = box("dinf", full("dref", 0, u32(1), full("url ", 1)));
  // A chunk holds exactly one sample, even across interleaved track changes.
  const table = box(
    "stbl",
    full("stsd", 0, u32(1), video ? picture(m) : sound(m.aac!)),
    timing(samples.length, video ? frame : packet, mediaLength),
    // Explicit AAC roll recovery. Apple decoders otherwise assume an
    // additional 2112-sample delay on top of the presentation edit.
    // https://developer.apple.com/documentation/quicktime-file-format/example_representing_encoder_delay_explicitly
    video
      ? zero(0)
      : box("sgpd", u32(1 << 24), text("roll"), u32(2, 1), u16(0xffff)),
    video ? zero(0) : full("sbgp", 0, text("roll"), u32(1, samples.length, 1)),
    video ? full("stss", 0, u32(m.keys.length), words(m.keys)) : zero(0),
    full("stsc", 0, u32(1, 1, 1, 1)),
    full(
      "stsz",
      0,
      u32(0, samples.length),
      words(samples.map((s) => s.byteLength)),
    ),
    full("stco", 0, u32(samples.length), words(offsets.map((n) => base + n))),
  );
  return box(
    "trak",
    header,
    edits,
    box("mdia", mdhd, hdlr, box("minf", media, data, table)),
  );
}

export function movie(m: Movie): Blob {
  const { width, height, avc, video, keys, aac, priming, ticks } = m;
  const audio = m.audio ?? [];
  requireMP4(
    [width, height].every((n) => Number.isInteger(n) && n > 0 && n <= 65535),
    "Invalid image size.",
  );
  requireMP4(
    Number.isInteger(ticks) &&
      ticks > 0 &&
      ticks <= max &&
      video.length === Math.ceil(ticks / frame),
    "Video duration and frame count disagree.",
  );
  requireMP4(
    avc.length >= 7 && avc.length < 65536 && avc[0] === 1 && avc[1] === 66,
    "Expected a Baseline AVC configuration.",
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

  const ftyp = box("ftyp", text("isom"), u32(512), text("isomiso2avc1mp41"));
  const header = full(
    "mvhd",
    0,
    u32(0, 0, rate, ticks, 65536),
    u16(256),
    zero(10),
    identity,
    zero(24),
    u32(audio.length ? 3 : 2),
  );
  const pictureOffsets: number[] = [],
    soundOffsets: number[] = [],
    payload: Bytes[] = [];
  let size = 0;
  while (
    pictureOffsets.length < video.length ||
    soundOffsets.length < audio.length
  ) {
    const i = pictureOffsets.length,
      j = soundOffsets.length;
    const picture =
      i < video.length &&
      (j === audio.length || i * frame <= j * packet - priming);
    const sample = picture ? video[i] : audio[j];
    requireMP4(
      sample instanceof Uint8Array && sample.byteLength > 0,
      "Empty media sample.",
    );
    (picture ? pictureOffsets : soundOffsets).push(size);
    payload.push(sample);
    size += sample.byteLength;
    requireMP4(size <= max - 8, "Movie exceeds 32-bit offsets.");
  }

  // stco entries have fixed width. Measure the complete index first, then
  // relocate it before mdat without concatenating the compressed payload.
  function index(base: number) {
    return box(
      "moov",
      header,
      track(m, true, pictureOffsets, base),
      audio.length ? track(m, false, soundOffsets, base) : zero(0),
    );
  }
  const base = ftyp.length + index(0).length + 8;
  requireMP4(base + size <= max, "Movie exceeds 32-bit offsets.");
  return new Blob(
    [ftyp, index(base), u32(size + 8), text("mdat"), ...payload],
    { type: "video/mp4" },
  );
}
