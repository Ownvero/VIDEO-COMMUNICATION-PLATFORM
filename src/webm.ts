// Live MediaRecorder WebM often has no Duration. Read only its EBML prefix.
// https://www.rfc-editor.org/rfc/rfc8794.html#section-6
// https://www.matroska.org/technical/elements.html#Duration
// Reference reviewed read-only (MIT). This implementation keeps the existing
// timescale and leaves the media in Blob slices.
// https://github.com/yusitnikov/fix-webm-duration/tree/7bbd85d3d42e29f3c0f7225588cf1b553309550b
const prefixLimit = 32 * 1024;

type Element = {
  id: number;
  sizeAt: number;
  start: number;
  end: number;
  open: boolean;
};

function uint(data: Uint8Array, at: number, end: number) {
  let n = 0;
  for (; at < end; at++) n = n * 256 + data[at];
  return n;
}

// An element ID includes its width marker. Size excludes the marker, with
// all remaining bits set reserved for unknown-size streaming containers.
function element(
  data: Uint8Array,
  at: number,
  limit: number,
): Element | undefined {
  const idWidth = Math.clz32(data[at]) - 23;
  const sizeAt = at + idWidth;
  if (idWidth > 4 || sizeAt >= data.length) return;
  const width = Math.clz32(data[sizeAt]) - 23;
  const start = sizeAt + width;
  if (width > 8 || start > data.length || start > limit) return;
  const mask = 255 >>> width;
  let size = data[sizeAt] & mask;
  let open = size === mask;
  for (let i = sizeAt + 1; i < start; i++) {
    open &&= data[i] === 255;
    size = size * 256 + data[i];
  }
  const end = open ? limit : start + size;
  if (end > limit || !Number.isSafeInteger(end)) return;
  return { id: uint(data, at, sizeAt), sizeAt, start, end, open };
}

function encodedSize(length: number, width: number) {
  while (length >= 2 ** (7 * width) - 1) width++;
  const data = new Uint8Array(width);
  for (let i = width - 1; i >= 0; i--) {
    data[i] = length % 256;
    length = Math.floor(length / 256);
  }
  data[0] |= 1 << (8 - width);
  return data;
}

function liveInfo(data: Uint8Array, size: number) {
  const header = element(data, 0, data.length);
  if (!header || header.id !== 0x1a45dfa3 || header.open) return;
  let webm = false;
  for (let pos = header.start; pos < header.end;) {
    const field = element(data, pos, header.end);
    if (!field || field.open) return;
    if (field.id === 0x4282) {
      if (
        webm ||
        field.end - field.start !== 4 ||
        uint(data, field.start, field.end) !== 0x7765626d
      )
        return;
      webm = true;
    }
    pos = field.end;
  }
  const segment = element(data, header.end, size);
  if (!webm || segment?.id !== 0x18538067 || !segment.open) return;

  // A strict streaming layout avoids moving indexed or checksummed data.
  // Skip SeekHead, Cues, segment CRCs and unfamiliar top-level elements.
  let info: Element | undefined;
  let tracks = false;
  for (let pos = segment.start; pos < data.length;) {
    const child = element(data, pos, size);
    if (!child) return;
    if (child.id === 0x1f43b675) {
      // A known-size cluster with a trailing section might have a seek index.
      if (!tracks || (!child.open && child.end !== size)) return;
      const stamp = element(data, child.start, child.end);
      if (stamp?.id !== 0xe7 || stamp.open || stamp.end - stamp.start > 8)
        return;
      const first = element(data, stamp.end, child.end);
      if (!first || first.open || first.end - first.start < 5) return;
      if (first.id === 0xa3 || first.id === 0xa0) return info;
      return;
    }
    if (child.open || child.end > data.length) return;
    if (child.id === 0x1549a966 && !info) info = child;
    else if (child.id === 0x1654ae6b && !tracks && child.end > child.start) {
      const entry = element(data, child.start, child.end);
      if (entry?.id !== 0xae || entry.open || entry.start === entry.end) return;
      tracks = true;
    } else if (child.id !== 0xec) return;
    pos = child.end;
  }
}

/** Add duration to a completed, unindexed recorder stream, preserving its time base and frame bytes. */
export async function withDuration(
  blob: Blob,
  durationSeconds: number,
): Promise<Blob> {
  if (
    !/^(audio|video)\/webm(?:;|$)/i.test(blob.type) ||
    !Number.isFinite(durationSeconds) ||
    durationSeconds <= 0
  )
    return blob;
  const data = new Uint8Array(await blob.slice(0, prefixLimit).arrayBuffer());
  const info = liveInfo(data, blob.size);
  if (!info || info.start === info.end) return blob;
  let scale: number | undefined;
  for (let pos = info.start; pos < info.end;) {
    const field = element(data, pos, info.end);
    if (!field || field.open || field.id === 0x4489 || field.id === 0xbf)
      return blob;
    if (field.id === 0x2ad7b1) {
      if (scale !== undefined || field.end - field.start > 8) return blob;
      scale = uint(data, field.start, field.end);
      if (!scale || !Number.isSafeInteger(scale)) return blob;
    }
    pos = field.end;
  }

  // TimestampScale is nanoseconds per tick. Its default is one millisecond.
  const ticks = (durationSeconds * 1e9) / (scale ?? 1e6);
  if (!Number.isFinite(ticks) || ticks <= 0) return blob;
  const duration = new Uint8Array(11);
  duration.set([0x44, 0x89, 0x88]);
  new DataView(duration.buffer).setFloat64(3, ticks);
  const length = encodedSize(
    info.end - info.start + duration.length,
    info.start - info.sizeAt,
  );
  return new Blob(
    [
      data.subarray(0, info.sizeAt),
      length,
      data.subarray(info.start, info.end),
      duration,
      blob.slice(info.end),
    ],
    { type: blob.type },
  );
}
