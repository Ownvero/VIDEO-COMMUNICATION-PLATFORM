import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { check } from "./auth.mjs";
import { dirname } from "node:path";

export const CHUNK = 4 * 1024 * 1024;
export const MIME = /^(video|audio)\/(webm|mp4)$/;

export const checksum = (bytes) =>
  "sha256 " + createHash("sha256").update(bytes).digest("base64");

// Digest the SHA-256 digests of consecutive 4 MiB blocks. This matches the
// browser's incremental Blob reader independently of the PATCH boundaries.
export class BlockDigest {
  #block = createHash("sha256");
  #filled = 0;
  #blocks = createHash("sha256");
  #empty = true;
  update(bytes) {
    for (let at = 0; at < bytes.length;) {
      const take = Math.min(CHUNK - this.#filled, bytes.length - at);
      this.#block.update(bytes.subarray(at, at + take));
      this.#filled += take;
      at += take;
      if (this.#filled === CHUNK) this.#next();
    }
    return this;
  }
  #next() {
    this.#blocks.update(this.#block.digest());
    this.#block = createHash("sha256");
    this.#empty = false;
    this.#filled = 0;
  }
  digest() {
    if (this.#filled || this.#empty) this.#next();
    return this.#blocks.digest("hex");
  }
}

export function clean(value, max) {
  check(
    typeof value === "string" &&
      value.trim() &&
      value.length <= max &&
      !value.includes("\0"),
  );
  return value.trim();
}

export function publication(body, retention) {
  const {
    title,
    mime,
    size,
    duration,
    password,
    expiresIn,
    download,
    cues = [],
  } = body;
  const type = clean(mime, 256).split(";")[0].trim().toLowerCase();
  check(MIME.test(type), 415, "Expected WebM or MP4.");
  check(
    Number.isSafeInteger(size) && size > 0 && size <= 20 * 2 ** 30,
    413,
    "Expected 1 byte to 20 GiB.",
  );
  check(
    Number.isFinite(duration) && duration > 0 && duration <= 86400,
    400,
    "Expected a duration of up to 24 hours.",
  );
  check(typeof download === "boolean");
  check(
    password == null ||
      password === "" ||
      (typeof password === "string" &&
        password.length >= 8 &&
        password.length <= 256),
    400,
    "Use 8 to 256 characters for the password.",
  );
  check(
    expiresIn == null ||
      (Number.isSafeInteger(expiresIn) &&
        expiresIn >= 0 &&
        expiresIn <= 3153600000),
    400,
    "Expiry must be in seconds.",
  );
  const cap = retention * 86400;
  const ttl = expiresIn && cap ? Math.min(expiresIn, cap) : expiresIn || cap;
  check(Array.isArray(cues) && cues.length <= 20000);
  const transcript = cues.map((c) => {
    check(
      c &&
        Number.isFinite(c.start) &&
        Number.isFinite(c.end) &&
        c.start >= 0 &&
        c.start < c.end &&
        c.end <= duration + 0.1,
      400,
      "Caption outside the published timeline.",
    );
    return { start: c.start, end: c.end, text: clean(c.text, 8192) };
  });
  return {
    title: clean(title, 256),
    mime: type,
    size,
    duration,
    ttl,
    download: +download,
    cues: JSON.stringify(transcript),
  };
}

// These checks reject accidental wrong formats. They are not a codec parser.
// Never pass untrusted bytes to a shell, executable or in-process decoder.
async function validMp4(file, size) {
  const header = Buffer.alloc(16);
  let metadata = false,
    media = false,
    offset = 0;
  for (let i = 0; offset < size && i < 32768; i++) {
    const { bytesRead } = await file.read(header, 0, 16, offset);
    if (bytesRead < 8) return false;
    const name = header.toString("latin1", 4, 8);
    if (i === 0 && name !== "ftyp") return false;
    const small = header.readUInt32BE();
    if (small === 1 && bytesRead < 16) return false;
    const length =
      small === 1 ? Number(header.readBigUInt64BE(8)) : small || size - offset;
    if (length < (small === 1 ? 16 : 8) || offset + length > size) return false;
    if (name === "moov" && length > 8) metadata = true;
    if (name === "mdat" && length > 8) media = true;
    offset += length;
  }
  return offset === size && metadata && media;
}
// Read the EBML variable-width size from RFC 8794, including the special
// unknown length emitted by live MediaRecorder streams. Parse top-level
// element boundaries so references in SeekHead cannot impersonate clusters.
function element(data, at, limit) {
  const idBytes = Math.clz32(data[at]) - 23;
  if (idBytes > 4 || at + idBytes > data.length) return null;
  const id = data.readUIntBE(at, idBytes);
  at += idBytes;
  const lengthBytes = Math.clz32(data[at]) - 23;
  if (lengthBytes > 8 || at + lengthBytes > data.length) return null;
  const mask = 255 >>> lengthBytes;
  let size = data[at] & mask;
  let unknown = size === mask;
  for (let i = 1; i < lengthBytes; i++) {
    size = size * 256 + data[at + i];
    unknown &&= data[at + i] === 255;
  }
  const start = at + lengthBytes;
  const end = unknown ? limit : start + size;
  if (end > limit || start > end) return null;
  return { id, start, end };
}
async function validWebm(file, size) {
  const header = Buffer.alloc(Math.min(256 * 1024, size));
  const { bytesRead } = await file.read(header, 0, header.length, 0);
  const data = header.subarray(0, bytesRead);
  const ebml = element(data, 0, size);
  if (ebml?.id !== 0x1a45dfa3 || ebml.end > 4096) return false;
  let type = false;
  for (let pos = ebml.start; pos < ebml.end;) {
    const entry = element(data, pos, ebml.end);
    if (!entry) return false;
    if (entry.id === 0x4282)
      type = data.toString("latin1", entry.start, entry.end) === "webm";
    pos = entry.end;
  }
  const segment = element(data, ebml.end, size);
  if (!type || segment?.id !== 0x18538067 || segment.end !== size) return false;
  let tracks = false;
  for (let pos = segment.start, i = 0; pos < data.length && i < 1024; i++) {
    const entry = element(data, pos, size);
    if (!entry) return false;
    if (entry.id === 0x1654ae6b && entry.end > entry.start) tracks = true;
    if (entry.id === 0x1f43b675) return tracks && entry.end > entry.start;
    pos = entry.end;
  }
  return false;
}
export async function validateFile(path, upload) {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    const validate = upload.mime.endsWith("/mp4") ? validMp4 : validWebm;
    check(
      size === upload.size && (await validate(file, size)),
      415,
      "Unrecognised, unsupported or incomplete media container.",
    );
  } finally {
    await file.close();
  }
}

export async function append(path, offset, bytes) {
  const file = await open(path, offset ? "r+" : "w", 0o600);
  try {
    // A crash may leave bytes after the committed SQLite cursor. Retry from
    // that cursor only. Never pad a missing segment with silently inserted zeros.
    const { size } = await file.stat();
    check(
      size >= offset,
      409,
      "Incomplete upload on disk. Start a new upload.",
    );
    if (size !== offset) await file.truncate(offset);
    let written = 0;
    while (written < bytes.length) {
      const result = await file.write(
        bytes,
        written,
        bytes.length - written,
        offset + written,
      );
      check(result.bytesWritten > 0, 507, "Storage unavailable.");
      written += result.bytesWritten;
    }
    await file.sync();
    // Persist the directory entry before advancing the first durable cursor.
    // Windows does not support opening directories as FileHandles.
    if (!offset && process.platform !== "win32") {
      const directory = await open(dirname(path), "r");
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    }
  } finally {
    await file.close();
  }
}

export function rangeFor(header, size) {
  if (header === undefined) return { start: 0, end: size - 1 };
  const matched = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!matched || (!matched[1] && !matched[2])) return null;
  const start = matched[1]
    ? Number(matched[1])
    : Math.max(0, size - Number(matched[2]));
  const end =
    matched[1] && matched[2]
      ? Math.min(Number(matched[2]), size - 1)
      : size - 1;
  return start <= end && start < size ? { start, end } : null;
}
