import { createReadStream, readFileSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { Readable } from "node:stream";
import { FileSource } from "./files.mjs";
import { S3Storage } from "../tools/s3.mjs";
import { digest, RequestError } from "./auth.mjs";

// Persistent wire format. Independent of the HTTP upload part size.
const block = 4 * 1024 * 1024;
const key = (id, i) => "ownvero/live/v1/" + id + "/" + i;

// A separate authenticated record every 64 KiB keeps a small video seek
// bounded. Each record stores a 96-bit random nonce and a 128-bit GCM tag.
const record = 64 * 1024;
const overhead = 12 + 16;
const wire = record + overhead;
const wireSize = (size) => size + Math.ceil(size / record) * overhead;
const aad = (object, size, index) =>
  Buffer.from(object + ":" + size + ":" + index);

function seal(secret, object, size, bytes) {
  const parts = [];
  for (let start = 0; start < bytes.length; start += record) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", secret, iv);
    cipher.setAAD(aad(object, size, start / record));
    parts.push(
      iv,
      cipher.update(bytes.subarray(start, start + record)),
      cipher.final(),
      cipher.getAuthTag(),
    );
  }
  return Buffer.concat(parts);
}

function unseal(secret, object, size, index, bytes) {
  const cipher = createDecipheriv("aes-256-gcm", secret, bytes.subarray(0, 12));
  cipher.setAAD(aad(object, size, index));
  cipher.setAuthTag(bytes.subarray(-16));
  try {
    // No bytes leave this function before final() verifies the complete tag.
    return Buffer.concat([
      cipher.update(bytes.subarray(12, -16)),
      cipher.final(),
    ]);
  } catch {
    throw Error("Stored media authentication failed.");
  }
}

export class MediaStorage {
  #master;
  constructor(file) {
    if (file === undefined) return;
    try {
      const config = JSON.parse(readFileSync(file, "utf8"));
      this.remote = new S3Storage(config);
      this.target = digest(config.endpoint + "/" + config.bucket);
      if (config.encryptionKeyFile !== undefined) {
        if (!isAbsolute(config.encryptionKeyFile))
          throw Error("Expected absolute path.");
        const value = readFileSync(config.encryptionKeyFile, "utf8").trim();
        if (!/^[a-f0-9]{64}$/i.test(value))
          throw Error("Invalid media encryption key.");
        this.#master = Buffer.from(value, "hex");
        // Include the mode and key fingerprint in the catalogue binding.
        // A legacy process or wrong key must fail before serving any files.
        this.target = digest(this.target + ":gcm-v1:" + digest(this.#master));
      }
    } catch {
      throw Error(
        "Check the private MEDIA_S3_FILE JSON, encryption key and storage endpoint.",
      );
    }
  }

  #secret(id) {
    if (this.#master)
      return hkdfSync(
        "sha256",
        this.#master,
        Buffer.from(id),
        "ownvero/live/gcm/v1",
        32,
      );
  }

  async open(query, media) {
    this.query = query;
    // Intentionally outlives uploads, so revoking a share never loses the
    // information needed to finish deleting a partially uploaded object set.
    await query(`CREATE TABLE IF NOT EXISTS remote_media (
      upload TEXT PRIMARY KEY, target TEXT NOT NULL, parts INTEGER NOT NULL,
      committed INTEGER NOT NULL DEFAULT 0, staged INTEGER NOT NULL DEFAULT 1
    )`).run();
    if (
      await query("SELECT 1 FROM remote_media WHERE target<>? LIMIT 1").get(
        this.target ?? "",
      )
    )
      throw Error(
        "Restore the matching MEDIA_S3_FILE endpoint, bucket and encryption key before starting.",
      );
    // Prevent older disk-only snapshot tools silently omitting remote files.
    const marker = join(media, "live-s3");
    if (this.remote) await writeFile(marker, this.target, { mode: 0o600 });
    else await rm(marker, { force: true });
  }

  async publish({ id, size }, path) {
    if (!this.remote) return;
    const secret = this.#secret(id);
    const parts = Math.ceil(size / block);
    await this.query(
      "INSERT INTO remote_media(upload,target,parts) VALUES(?,?,?) ON CONFLICT(upload) DO NOTHING",
    ).run(id, this.target, parts);
    const { committed } = await this.query(
      "SELECT committed FROM remote_media WHERE upload=?",
    ).get(id);
    const source = await FileSource.open(path);
    if (source.size !== size)
      throw Error("Staged media changed during publication.");
    for (let i = committed; i < parts; i++) {
      const bytes = await source.read(
        i * block,
        Math.min(block, size - i * block),
      );
      const object = key(id, i);
      try {
        await this.remote.put(
          object,
          secret ? seal(secret, object, size, bytes) : bytes,
        );
      } catch (error) {
        // A crash can occur between S3 accepting a PUT and committing the
        // cursor. Never overwrite a conflicting immutable object.
        if (
          error.s3Status !== 412 ||
          !(await this.#matches(id, size, i, bytes))
        )
          throw new RequestError(
            503,
            "Media storage unavailable. Retry publication.",
          );
      }
      await this.query(
        "UPDATE remote_media SET committed=? WHERE upload=?",
      ).run(i + 1, id);
    }
  }

  async #matches(id, size, index, expected) {
    const start = index * block;
    const chunks = [];
    try {
      for await (const part of this.read(
        { id, size },
        { start, end: start + expected.length - 1 },
      ))
        chunks.push(part);
      return Buffer.concat(chunks).equals(expected);
    } catch {
      return false;
    }
  }

  // Called only after the catalogue durably publishes a link. Maintenance
  // retries cleanup if the process died or local disk permissions changed.
  async release(id, path) {
    if (!this.remote) return;
    try {
      await rm(path, { force: true });
      await this.query("UPDATE remote_media SET staged=0 WHERE upload=?").run(
        id,
      );
    } catch {
      console.warn("Staged media deletion deferred. Check data permissions.");
    }
  }

  async cleanup(path) {
    if (!this.remote) return;
    for (const { id } of await this.query(
      "SELECT id FROM uploads JOIN remote_media ON upload=id WHERE staged=1 AND token IS NOT NULL",
    ).all())
      await this.release(id, path(id));
  }

  stream(row, path, range) {
    if (!row.remote) return createReadStream(path, range);
    // Readable.from waits on pending next() before calling iterator.return().
    // Abort the HTTP request immediately when the viewer leaves or is revoked.
    const controller = new AbortController();
    const source = this.read(row, range, controller.signal);
    return Readable.from(source, {
      objectMode: false,
      destroy(error, done) {
        controller.abort();
        source.return().then(() => done(error), done);
      },
    });
  }

  async *read({ id, size }, { start, end }, signal) {
    const secret = this.#secret(id);
    for (let i = Math.floor(start / block); i <= Math.floor(end / block); i++) {
      const from = i * block;
      const object = key(id, i);
      const lo = Math.max(0, start - from);
      const hi = Math.min(block - 1, end - from);
      const length = Math.min(block, size - from);
      if (!secret) {
        yield* this.remote.read(object, lo, hi, length, signal);
        continue;
      }
      let index = Math.floor(lo / record);
      const total = wireSize(length);
      const after = Math.min(total, (Math.floor(hi / record) + 1) * wire);
      const input = this.remote.read(
        object,
        index * wire,
        after - 1,
        total,
        signal,
      );
      const buffer = Buffer.allocUnsafe(wire);
      let used = 0;
      for await (const chunk of input) {
        for (let pos = 0; pos < chunk.length;) {
          const expected = Math.min(wire, total - index * wire);
          const take = Math.min(chunk.length - pos, expected - used);
          if (take <= 0) throw Error("Oversized media record.");
          buffer.set(chunk.subarray(pos, pos + take), used);
          pos += take;
          used += take;
          if (used !== expected) continue;
          const bytes = unseal(
            secret,
            object,
            size,
            index,
            buffer.subarray(0, used),
          );
          yield bytes.subarray(
            Math.max(0, lo - index * record),
            hi - index * record + 1,
          );
          used = 0;
          index++;
        }
      }
      if (used || index * wire < after) throw Error("Truncated media record.");
    }
  }

  async purge(id) {
    if (!this.remote) return;
    const row = await this.query(
      "SELECT parts, committed FROM remote_media WHERE upload=?",
    ).get(id);
    if (!row) return;
    // Include the possibly accepted but uncommitted PUT. Persist progress so
    // a failure never requires replaying the entire deletion.
    for (let i = Math.min(row.parts, row.committed + 1) - 1; i >= 0; i--) {
      await this.remote.remove(key(id, i));
      await this.query("UPDATE remote_media SET parts=? WHERE upload=?").run(
        i,
        id,
      );
    }
    await this.query("DELETE FROM remote_media WHERE upload=?").run(id);
  }
}
