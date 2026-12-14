import { createReadStream, openAsBlob, readFileSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { S3Storage } from "../tools/s3.mjs";
import { digest, RequestError } from "./auth.mjs";

// Persistent wire format. Independent of the HTTP upload part size.
const block = 4 * 1024 * 1024;
const key = (id, i) => "ownvero/live/v1/" + id + "/" + i;

export class MediaStorage {
  constructor(file) {
    if (file === undefined) return;
    try {
      const config = JSON.parse(readFileSync(file, "utf8"));
      this.remote = new S3Storage(config);
      this.target = digest(config.endpoint + "/" + config.bucket);
    } catch {
      throw Error("Check the private MEDIA_S3_FILE JSON and storage endpoint.");
    }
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
        "Restore the matching MEDIA_S3_FILE endpoint and bucket before starting.",
      );
    // Prevent older disk-only snapshot tools silently omitting remote files.
    const marker = join(media, "live-s3");
    if (this.remote) await writeFile(marker, this.target, { mode: 0o600 });
    else await rm(marker, { force: true });
  }

  async publish({ id, size }, path) {
    if (!this.remote) return;
    const parts = Math.ceil(size / block);
    await this.query(
      "INSERT INTO remote_media(upload,target,parts) VALUES(?,?,?) ON CONFLICT(upload) DO NOTHING",
    ).run(id, this.target, parts);
    const { committed } = await this.query(
      "SELECT committed FROM remote_media WHERE upload=?",
    ).get(id);
    const source = await openAsBlob(path);
    for (let i = committed; i < parts; i++) {
      const bytes = Buffer.from(
        await source.slice(i * block, (i + 1) * block).arrayBuffer(),
      );
      if (bytes.length !== Math.min(block, size - i * block))
        throw Error("Staged media changed during publication.");
      const object = key(id, i);
      try {
        await this.remote.put(object, bytes);
      } catch (error) {
        // A crash can occur between S3 accepting a PUT and committing the
        // cursor. Never overwrite a conflicting immutable object.
        if (
          error.s3Status !== 412 ||
          !(await this.remote.get(object).catch(() => null))?.equals(bytes)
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
    for (let i = Math.floor(start / block); i <= Math.floor(end / block); i++) {
      const from = i * block;
      yield* this.remote.read(
        key(id, i),
        Math.max(0, start - from),
        Math.min(block - 1, end - from),
        Math.min(block, size - from),
        signal,
      );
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
