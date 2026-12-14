// Published media backends. The filesystem stays the default. The optional
// S3-compatible backend keeps the same resumable upload contract: a client
// cursor counts bytes that are durable either in the local spool or in
// recorded multipart parts. Viewers only ever receive bytes through the
// Node process. Bucket credentials and object URLs never reach a browser.
import { createReadStream } from "node:fs";
import { open, readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { Readable } from "node:stream";
import { check, RequestError } from "./auth.mjs";
import { append, CHUNK, validateFile, validateReader } from "./media.mjs";

// S3 requires at least 5 MiB for every part except the last.
export const PART = 2 * CHUNK;

// Additive tables. Rows outlive their upload until the object is purged.
export async function ensureMedia(query, postgres) {
  const big = postgres ? "BIGINT" : "INTEGER";
  await query(`CREATE TABLE IF NOT EXISTS media_objects (
    upload TEXT PRIMARY KEY, location TEXT NOT NULL, multipart TEXT,
    parts INTEGER NOT NULL DEFAULT 0, flushed ${big} NOT NULL DEFAULT 0,
    assembled INTEGER NOT NULL DEFAULT 0
  )`).run();
  await query(`CREATE TABLE IF NOT EXISTS media_parts (
    upload TEXT NOT NULL, number INTEGER NOT NULL, etag TEXT NOT NULL,
    size ${big} NOT NULL, PRIMARY KEY(upload, number)
  )`).run();
}

export class FileMedia {
  constructor(directory) {
    this.directory = directory;
  }
  path(id) {
    return resolve(this.directory, id + ".bin");
  }
  local(size) {
    return size;
  }
  async write(row, offset, bytes) {
    await append(this.path(row.id), offset, bytes);
  }
  async seal(row) {
    await validateFile(this.path(row.id), row);
  }
  async open(row, start, end) {
    return createReadStream(this.path(row.id), { start, end });
  }
  async purge(id) {
    await rm(this.path(id), { force: true });
  }
}

async function readSpool(path, length) {
  const bytes = Buffer.alloc(length);
  let file;
  try {
    file = await open(path, "r");
  } catch (error) {
    check(error.code !== "ENOENT", 409, "Incomplete upload on disk.");
    throw error;
  }
  try {
    let read = 0;
    while (read < length) {
      const { bytesRead } = await file.read(bytes, read, length - read, read);
      check(bytesRead > 0, 409, "Incomplete upload on disk.");
      read += bytesRead;
    }
    return bytes;
  } finally {
    await file.close();
  }
}

export class S3Media {
  #s3;
  constructor(directory, { storage, prefix }, store) {
    this.directory = directory;
    this.#s3 = storage;
    this.prefix = prefix;
    this.store = store;
  }
  location(id) {
    return this.prefix + "/" + id;
  }
  spool(id, part) {
    return resolve(this.directory, id + "." + part + ".part");
  }
  local(size) {
    return Math.min(size, PART + CHUNK);
  }
  // Report only that the store failed. Responses and logs never include
  // request headers, signatures or the configured credentials.
  async #remote(action) {
    try {
      return await action();
    } catch (error) {
      if (error instanceof RequestError) throw error;
      console.warn(
        "Object storage request failed:",
        error.status ? "HTTP " + error.status : "no response",
      );
      throw new RequestError(503, "Media storage unavailable. Retry shortly.");
    }
  }
  async write(row, offset, bytes, state) {
    let local = offset - state.flushed;
    check(local >= 0, 409, "Offset conflict. Read the current offset.");
    if (local >= PART) {
      state = await this.#flush(row.id, state, local);
      local = 0;
    }
    await append(this.spool(row.id, state.parts + 1), local, bytes);
  }
  // A part is recorded only after the store acknowledged it. Re-sending the
  // same part number after a crash replaces it on the store.
  async #flush(id, state, length) {
    const number = state.parts + 1;
    const bytes = await readSpool(this.spool(id, number), length);
    let multipart = state.multipart;
    if (!multipart) {
      multipart = await this.#remote(() =>
        this.#s3.createMultipart(state.location),
      );
      await this.store
        .query("UPDATE media_objects SET multipart=? WHERE upload=?")
        .run(multipart, id);
    }
    const etag = await this.#remote(() =>
      this.#s3.uploadPart(state.location, multipart, number, bytes),
    );
    await this.store.atomic(async (query) => {
      await query(
        "INSERT INTO media_parts(upload,number,etag,size) VALUES(?,?,?,?)",
      ).run(id, number, etag, length);
      await query(
        "UPDATE media_objects SET parts=?, flushed=? WHERE upload=?",
      ).run(number, state.flushed + length, id);
    });
    await rm(this.spool(id, number), { force: true });
    return {
      ...state,
      multipart,
      parts: number,
      flushed: state.flushed + length,
    };
  }
  async seal(row, state) {
    if (!state.assembled) {
      const local = row.size - state.flushed;
      if (!state.multipart) {
        const bytes = await readSpool(this.spool(row.id, 1), local);
        await this.#remote(() => this.#s3.replace(state.location, bytes));
      } else {
        if (local > 0) state = await this.#flush(row.id, state, local);
        const parts = await this.store
          .query(
            "SELECT number, etag FROM media_parts WHERE upload=? ORDER BY number",
          )
          .all(row.id);
        // False means an earlier attempt completed it. The size check below
        // establishes whether the assembled object exists.
        await this.#remote(() =>
          this.#s3.completeMultipart(state.location, state.multipart, parts),
        );
      }
      await this.store
        .query("UPDATE media_objects SET assembled=1 WHERE upload=?")
        .run(row.id);
      await this.#clean(row.id);
    }
    const size = await this.#remote(() => this.#s3.size(state.location));
    check(
      size === row.size,
      409,
      "Stored media is incomplete. Cancel and start a new upload.",
    );
    await validateReader(this.#reader(state.location, size), size, row);
  }
  // Container checks read box and element headers through cached ranges.
  #reader(location, size) {
    const block = 64 * 1024;
    let cached, at;
    const fetchBlock = async (start) => {
      const end = Math.min(start + block, size) - 1;
      const body = await this.#remote(() =>
        this.#s3.range(location, start, end),
      );
      const parts = [];
      for await (const part of body) parts.push(part);
      const bytes = Buffer.concat(parts);
      check(bytes.length === end - start + 1, 409, "Stored media changed.");
      return bytes;
    };
    return {
      read: async (buffer, offset, length, position) => {
        let copied = 0;
        while (copied < length && position + copied < size) {
          const p = position + copied,
            start = p - (p % block);
          if (at !== start) {
            cached = await fetchBlock(start);
            at = start;
          }
          copied += cached.copy(
            buffer,
            offset + copied,
            p - start,
            Math.min(cached.length, p - start + length - copied),
          );
        }
        return { bytesRead: copied };
      },
    };
  }
  // Ranged reads are proxied. The stream errors if the store returns fewer
  // or more bytes than the declared range so a viewer never gets silent gaps.
  async open(row, start, end, state) {
    const controller = new AbortController();
    const body = await this.#remote(() =>
      this.#s3.range(state.location, start, end, controller.signal),
    );
    const expected = end - start + 1;
    async function* bytes() {
      let sent = 0;
      for await (const part of body) {
        sent += part.length;
        if (sent > expected) throw Error("Media range overrun.");
        yield part;
      }
      if (sent !== expected) throw Error("Media range ended early.");
    }
    const stream = Readable.from(bytes(), { objectMode: false });
    stream.once("close", () => controller.abort());
    return stream;
  }
  async #clean(id) {
    for (const name of await readdir(this.directory))
      if (name.startsWith(id + ".") && name.endsWith(".part"))
        await rm(resolve(this.directory, name), { force: true });
  }
  async purge(id, state) {
    if (state) {
      if (state.multipart && !state.assembled)
        await this.#s3.abortMultipart(state.location, state.multipart);
      await this.#s3.remove(state.location);
    }
    await this.#clean(id);
    await this.store.atomic(async (query) => {
      await query("DELETE FROM media_parts WHERE upload=?").run(id);
      await query("DELETE FROM media_objects WHERE upload=?").run(id);
    });
  }
}
