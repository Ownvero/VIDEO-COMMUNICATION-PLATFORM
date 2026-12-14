// Uncompressed ZIP archives for export bundles and image sequences.
//
// Movies and images are already compressed, so entries are stored. Each
// entry's CRC-32 is computed before its header is written, which keeps the
// sizes and checksum in the local header (no data descriptors) for the widest
// reader support. ZIP64 records are added only when an entry, an offset or the
// entry count exceeds the classic limits. Entry names are UTF-8 (bit 11) and
// pass through safeFileName, so they cannot contain folders or "..".
// Format: PKWARE APPNOTE 6.3.10, sections 4.3 and 4.5.3.
import { safeFileName } from "./filename.ts";

// Slicing-by-8 CRC-32 (IEEE 802.3, reflected 0xEDB88320).
const tables = (() => {
  const t = Array.from({ length: 8 }, () => new Uint32Array(256));
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[0][n] = c >>> 0;
  }
  for (let n = 0; n < 256; n++)
    for (let k = 1; k < 8; k++)
      t[k][n] = (t[0][t[k - 1][n] & 0xff] ^ (t[k - 1][n] >>> 8)) >>> 0;
  return t;
})();

export function crc32(data: Uint8Array, crc = 0) {
  const [t0, t1, t2, t3, t4, t5, t6, t7] = tables;
  let c = ~crc >>> 0,
    i = 0;
  const end8 = data.length - (data.length % 8);
  for (; i < end8; i += 8) {
    const a =
      (data[i] |
        (data[i + 1] << 8) |
        (data[i + 2] << 16) |
        (data[i + 3] << 24)) ^
      c;
    c =
      t7[a & 0xff] ^
      t6[(a >>> 8) & 0xff] ^
      t5[(a >>> 16) & 0xff] ^
      t4[a >>> 24] ^
      t3[data[i + 4]] ^
      t2[data[i + 5]] ^
      t1[data[i + 6]] ^
      t0[data[i + 7]];
  }
  for (; i < data.length; i++) c = t0[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

export async function crcOf(
  blob: Blob,
  signal?: AbortSignal,
  progress?: (read: number) => void,
) {
  signal?.throwIfAborted();
  // Small entries (images, captions) are read in one call.
  if (blob.size <= 1 << 20) {
    const crc = crc32(new Uint8Array(await blob.arrayBuffer()));
    signal?.throwIfAborted();
    progress?.(blob.size);
    return crc;
  }
  let crc = 0,
    read = 0;
  const reader = blob.stream().getReader();
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      crc = crc32(value, crc);
      read += value.length;
      progress?.(read);
    }
    if (read !== blob.size) throw Error("An export file changed size.");
  } finally {
    if (read < blob.size) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  return crc;
}

const big = 0xffffffff;
type Entry = {
  name: Uint8Array;
  crc: number;
  size: number;
  offset: number;
  time: number;
  date: number;
};

function dos(d: Date) {
  const year = Math.min(2107, Math.max(1980, d.getFullYear()));
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

class Bytes {
  view: DataView;
  bytes: Uint8Array<ArrayBuffer>;
  at = 0;
  constructor(n: number) {
    this.bytes = new Uint8Array(n);
    this.view = new DataView(this.bytes.buffer);
  }
  u16(v: number) {
    this.view.setUint16(this.at, v, true);
    this.at += 2;
    return this;
  }
  u32(v: number) {
    this.view.setUint32(this.at, v >>> 0, true);
    this.at += 4;
    return this;
  }
  u64(v: number) {
    this.view.setBigUint64(this.at, BigInt(v), true);
    this.at += 8;
    return this;
  }
  raw(b: Uint8Array) {
    this.bytes.set(b, this.at);
    this.at += b.length;
    return this;
  }
}

export type Part = Blob | Uint8Array<ArrayBuffer>;

// Keep UTF-8 components portable when a title includes multibyte characters.
// Leave room for the extension and collision suffix on common file systems.
const encoder = new TextEncoder();
function zipName(name: string) {
  const safe = safeFileName(name);
  const split = safe.lastIndexOf(".");
  const ext = split > 0 && safe.length - split <= 12 ? safe.slice(split) : "";
  const raw = safe.slice(0, safe.length - ext.length);
  const buffer = new Uint8Array(210);
  const { written } = encoder.encodeInto(raw, buffer);
  let stem = new TextDecoder().decode(buffer.subarray(0, written)).trimEnd();
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem))
    stem = "_" + stem;
  return stem + ext;
}

export class ZipWriter {
  private entries: Entry[] = [];
  private names = new Set<string>();
  private out: (part: Part) => void | Promise<void>;
  offset = 0;
  constructor(out: (part: Part) => void | Promise<void>) {
    this.out = out;
  }

  private async emit(part: Part) {
    this.offset += part instanceof Blob ? part.size : part.byteLength;
    await this.out(part);
  }

  // Adds one stored entry. Repeated names get a numeric suffix.
  async add(
    name: string,
    data: Blob,
    options: {
      modified?: Date;
      signal?: AbortSignal;
      progress?: (read: number) => void;
    } = {},
  ) {
    const base = zipName(name),
      dot = base.lastIndexOf(".");
    let clean = base;
    for (let n = 2; this.names.has(clean.toLowerCase()); n++)
      clean =
        dot > 0
          ? base.slice(0, dot) + " " + n + base.slice(dot)
          : base + " " + n;
    this.names.add(clean.toLowerCase());
    if (!Number.isSafeInteger(data.size) || data.size < 0)
      throw Error("Invalid ZIP entry size.");
    const crc = await crcOf(data, options.signal, options.progress);
    options.signal?.throwIfAborted();
    const encoded = encoder.encode(clean);
    const { time, date } = dos(options.modified ?? new Date());
    const wide = data.size >= big;
    const h = new Bytes(30 + encoded.length + (wide ? 20 : 0));
    h.u32(0x04034b50)
      .u16(wide ? 45 : 20)
      .u16(0x0800)
      .u16(0)
      .u16(time)
      .u16(date)
      .u32(crc)
      .u32(wide ? big : data.size)
      .u32(wide ? big : data.size)
      .u16(encoded.length)
      .u16(wide ? 20 : 0)
      .raw(encoded);
    if (wide) h.u16(1).u16(16).u64(data.size).u64(data.size);
    const entry = {
      name: encoded,
      crc,
      size: data.size,
      offset: this.offset,
      time,
      date,
    };
    await this.emit(h.bytes);
    await this.emit(data);
    this.entries.push(entry);
    return clean;
  }

  get count() {
    return this.entries.length;
  }

  // Writes the central directory and end records.
  async finish() {
    const start = this.offset;
    for (const e of this.entries) {
      const wideSize = e.size >= big,
        wideOffset = e.offset >= big;
      const extra = (wideSize ? 16 : 0) + (wideOffset ? 8 : 0);
      const c = new Bytes(46 + e.name.length + (extra ? 4 + extra : 0));
      c.u32(0x02014b50)
        .u16(45)
        .u16(extra ? 45 : 20)
        .u16(0x0800)
        .u16(0)
        .u16(e.time)
        .u16(e.date)
        .u32(e.crc)
        .u32(wideSize ? big : e.size)
        .u32(wideSize ? big : e.size)
        .u16(e.name.length)
        .u16(extra ? 4 + extra : 0)
        .u16(0)
        .u16(0)
        .u16(0)
        .u32(0)
        .u32(wideOffset ? big : e.offset)
        .raw(e.name);
      if (extra) {
        c.u16(1).u16(extra);
        if (wideSize) c.u64(e.size).u64(e.size);
        if (wideOffset) c.u64(e.offset);
      }
      await this.emit(c.bytes);
    }
    const size = this.offset - start,
      count = this.entries.length;
    const wide = count >= 0xffff || start >= big || size >= big;
    if (wide) {
      const record = this.offset;
      const z = new Bytes(56 + 20);
      z.u32(0x06064b50)
        .u64(44)
        .u16(45)
        .u16(45)
        .u32(0)
        .u32(0)
        .u64(count)
        .u64(count)
        .u64(size)
        .u64(start);
      z.u32(0x07064b50).u32(0).u64(record).u32(1);
      await this.emit(z.bytes);
    }
    const end = new Bytes(22);
    end
      .u32(0x06054b50)
      .u16(0)
      .u16(0)
      .u16(wide ? 0xffff : count)
      .u16(wide ? 0xffff : count)
      .u32(wide ? big : size)
      .u32(wide ? big : start)
      .u16(0);
    await this.emit(end.bytes);
  }
}

// Builds an archive from blobs without copying them: the result is a Blob
// made of the headers and the original parts.
export async function zip(
  files: { name: string; data: Blob }[],
  options: {
    signal?: AbortSignal;
    progress?: (done: number) => void;
    modified?: Date;
  } = {},
) {
  const parts: Part[] = [];
  const writer = new ZipWriter((p) => void parts.push(p));
  const total = files.reduce((n, f) => n + f.data.size, 0) || 1;
  let before = 0;
  for (const f of files) {
    await writer.add(f.name, f.data, {
      signal: options.signal,
      modified: options.modified,
      progress: (read) => options.progress?.((before + read) / total),
    });
    before += f.data.size;
  }
  await writer.finish();
  return new Blob(parts, { type: "application/zip" });
}

export type ZipEntry = {
  name: string;
  crc: number;
  size: number;
  method: number;
  offset: number; // of the local header
  // Reads the local header and returns the stored bytes.
  open(): Promise<Blob>;
};

// Reads the central directory of a stored archive, as written above. Entry
// bytes are located only when opened. Used to check a finished archive before
// it is offered for download.
export async function readZip(blob: Blob): Promise<ZipEntry[]> {
  const tailSize = Math.min(blob.size, 22 + 0xffff);
  const tail = new DataView(
    await blob.slice(blob.size - tailSize).arrayBuffer(),
  );
  let eocd = -1;
  for (let i = tailSize - 22; i >= 0; i--)
    if (tail.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  if (eocd < 0) throw Error("The archive has no end record.");
  let count = tail.getUint16(eocd + 10, true);
  let size = tail.getUint32(eocd + 12, true);
  let start = tail.getUint32(eocd + 16, true);
  if (count === 0xffff || size === big || start === big) {
    const at = eocd - 20;
    if (at < 0 || tail.getUint32(at, true) !== 0x07064b50)
      throw Error("The archive's ZIP64 locator is missing.");
    const record = Number(tail.getBigUint64(at + 8, true));
    const z = new DataView(await blob.slice(record, record + 56).arrayBuffer());
    if (z.getUint32(0, true) !== 0x06064b50)
      throw Error("The archive's ZIP64 end record is missing.");
    count = Number(z.getBigUint64(32, true));
    size = Number(z.getBigUint64(40, true));
    start = Number(z.getBigUint64(48, true));
  }
  if (
    !Number.isSafeInteger(start + size) ||
    start + size > blob.size - 22 ||
    size > 128 * 1024 ** 2 ||
    count > size / 46
  )
    throw Error("Invalid archive directory size or offset.");
  const dir = new DataView(await blob.slice(start, start + size).arrayBuffer());
  const entries: ZipEntry[] = [];
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let at = 0;
  for (let n = 0; n < count; n++) {
    if (dir.getUint32(at, true) !== 0x02014b50)
      throw Error("The archive's directory is damaged.");
    const method = dir.getUint16(at + 10, true);
    const crc = dir.getUint32(at + 16, true);
    let compressed = dir.getUint32(at + 20, true);
    let length = dir.getUint32(at + 24, true);
    const nameLength = dir.getUint16(at + 28, true);
    const extraLength = dir.getUint16(at + 30, true);
    const commentLength = dir.getUint16(at + 32, true);
    let offset = dir.getUint32(at + 42, true);
    const name = decoder.decode(
      new Uint8Array(dir.buffer, dir.byteOffset + at + 46, nameLength),
    );
    let x = at + 46 + nameLength;
    const extraEnd = x + extraLength;
    while (x + 4 <= extraEnd) {
      const id = dir.getUint16(x, true),
        len = dir.getUint16(x + 2, true);
      if (id === 1) {
        let y = x + 4;
        if (length === big)
          ((length = Number(dir.getBigUint64(y, true))), (y += 8));
        if (compressed === big)
          ((compressed = Number(dir.getBigUint64(y, true))), (y += 8));
        if (offset === big) offset = Number(dir.getBigUint64(y, true));
      }
      x += 4 + len;
    }
    if (
      method !== 0 ||
      length !== compressed ||
      !Number.isSafeInteger(offset + length) ||
      offset + length + 30 > start
    )
      throw Error("Invalid stored entry: " + name);
    const header = offset,
      stored = compressed,
      directory = start;
    entries.push({
      name,
      crc,
      size: length,
      method,
      offset,
      async open() {
        const local = new DataView(
          await blob.slice(header, header + 30).arrayBuffer(),
        );
        if (local.getUint32(0, true) !== 0x04034b50)
          throw Error("An archive entry is damaged: " + name);
        const start =
          header + 30 + local.getUint16(26, true) + local.getUint16(28, true);
        if (
          start + stored > directory ||
          local.getUint32(14, true) !== crc ||
          local.getUint16(8, true) !== method ||
          local.getUint16(26, true) !== nameLength ||
          decoder.decode(
            await blob
              .slice(header + 30, header + 30 + nameLength)
              .arrayBuffer(),
          ) !== name
        )
          throw Error("Archive header mismatch: " + name);
        return blob.slice(start, start + stored);
      },
    });
    at = extraEnd + commentLength;
  }
  if (at !== size) throw Error("The archive directory is incomplete.");
  return entries;
}
