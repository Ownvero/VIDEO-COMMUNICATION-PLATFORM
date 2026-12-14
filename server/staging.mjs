// Private journal fragments never have a read URL. Adoption creates a
// normal, still unpublished upload, with the normal validation and checksums.
import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { check, randomId } from "./auth.mjs";
import { FileSource } from "./files.mjs";
import { append, BlockDigest, checksum, CHUNK, MIME } from "./media.mjs";

const absent = [404, "Not found."];
const limit = 20 * 2 ** 30;
const lifetime = 7 * 86400000;
const validDigest = (value) =>
  typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const cursor = ({ id, received, sealed }) => ({
  id,
  offset: received,
  sealed: !!sealed,
});

export async function ensureStaging(query) {
  // Keep the original staging schema so interrupted sessions survive upgrade.
  await query(`CREATE TABLE IF NOT EXISTS staging (
    id TEXT PRIMARY KEY, workspace TEXT NOT NULL, actor TEXT NOT NULL,
    mime TEXT NOT NULL, received BIGINT NOT NULL DEFAULT 0,
    touched BIGINT NOT NULL, sealed TEXT
  )`).run();
  await query(
    "CREATE INDEX IF NOT EXISTS staging_workspace ON staging(workspace)",
  ).run();
  await query(`CREATE TABLE IF NOT EXISTS staging_keys (
    stage TEXT PRIMARY KEY REFERENCES staging(id) ON DELETE CASCADE,
    workspace TEXT NOT NULL, actor TEXT NOT NULL, request TEXT NOT NULL,
    UNIQUE(workspace,actor,request)
  )`).run();
  await query(
    "CREATE TABLE IF NOT EXISTS staging_purge (id TEXT PRIMARY KEY)",
  ).run();
}

export class Staging {
  constructor(store) {
    this.store = store;
    this.reserved = 0;
    this.recovering = true;
  }
  path(id) {
    check(/^[\w-]{32}$/.test(id));
    return resolve(this.store.media, id + ".staging");
  }
  async create(user, body, key) {
    const mime =
      typeof body.mime === "string"
        ? body.mime.split(";")[0].trim().toLowerCase()
        : "";
    check(MIME.test(mime), 415, "Expected WebM or MP4.");
    if (key != null) check(/^[A-Za-z0-9_-]{12,128}$/.test(key));
    return this.store.atomic(async (query) => {
      if (key != null) {
        const old = await query(
          `SELECT s.* FROM staging s JOIN staging_keys k ON k.stage=s.id
           WHERE k.workspace=? AND k.actor=? AND k.request=?`,
        ).get(user.workspace, user.actor, key);
        if (old) {
          check(old.mime === mime, 409, "Idempotency key already used.");
          return cursor(old);
        }
      }
      const id = randomId();
      await query(
        "INSERT INTO staging(id,workspace,actor,mime,received,touched) VALUES(?,?,?,?,?,?)",
      ).run(id, user.workspace, user.actor, mime, 0, Date.now());
      if (key != null)
        await query("INSERT INTO staging_keys VALUES(?,?,?,?)").run(
          id,
          user.workspace,
          user.actor,
          key,
        );
      await this.store.audit(user, "staging.created", id, query);
      return { id, offset: 0, sealed: false };
    });
  }
  async owned(user, id) {
    const row = await this.store
      .query("SELECT * FROM staging WHERE workspace=? AND actor=? AND id=?")
      .get(user.workspace, user.actor, id);
    check(row, ...absent);
    return row;
  }
  async status(user, id) {
    return cursor(await this.owned(user, id));
  }
  async #active(user, id, action) {
    // Don't leak a busy recording's existence to other accounts.
    await this.owned(user, id);
    return this.store.exclusive("staging:" + id, () =>
      this.store.withReceiver(async () => action(await this.owned(user, id))),
    );
  }
  write(user, id, offset, expected, receive) {
    return this.#active(user, id, async (row) => {
      check(!row.sealed, 409, "Staging is sealed.");
      check(
        row.received === offset,
        409,
        "Offset conflict. Read the current offset and retry.",
      );
      const bytes = await receive();
      check(
        bytes.length > 0 && offset + bytes.length <= limit,
        413,
        "Invalid part size.",
      );
      if (expected !== undefined)
        check(
          expected === checksum(bytes),
          400,
          "Upload checksum mismatch. Retry this part.",
        );
      // Serialize quota checks with both regular upload declarations and
      // writes to other recordings. Only the fsynced cursor is authoritative.
      return this.store.atomic(async (query) => {
        const used = await this.store.workspaceUsage(query, user.workspace);
        check(
          used + bytes.length <= this.store.options.quota,
          507,
          "Workspace storage quota reached.",
        );
        await this.store.available(query, bytes.length);
        await append(this.path(id), offset, bytes);
        await query("UPDATE staging SET received=?, touched=? WHERE id=?").run(
          offset + bytes.length,
          Date.now(),
          id,
        );
        return { id, offset: offset + bytes.length, sealed: false };
      });
    });
  }
  async #source(row) {
    const source = await FileSource.open(this.path(row.id));
    check(source.size >= row.received, 409, "Staged recording is incomplete.");
    return source;
  }
  seal(user, id, body, authorize) {
    return this.#active(user, id, async (row) => {
      check(Number.isSafeInteger(body.size) && validDigest(body.digest));
      check(
        row.received === body.size && row.received > 0,
        409,
        "Staged size differs. Read the current offset.",
      );
      if (row.sealed) {
        check(row.sealed === body.digest, 409, "Staged bytes differ.");
        return cursor(row);
      }
      const source = await this.#source(row);
      const hash = new BlockDigest();
      for (let at = 0; at < row.received; at += CHUNK)
        hash.update(await source.read(at, Math.min(CHUNK, row.received - at)));
      check(hash.digest() === body.digest, 409, "Staged bytes differ.");
      await this.store.atomic(async (query) => {
        authorize();
        await query("UPDATE staging SET sealed=?, touched=? WHERE id=?").run(
          body.digest,
          Date.now(),
          id,
        );
        await this.store.audit(user, "staging.sealed", id, query);
      });
      return { id, offset: row.received, sealed: true };
    });
  }
  // User edits requiring more than a small container header use the normal
  // browser upload. Hash the very same bytes we write and preserve checksums
  // for the existing publication worker's independent integrity pass.
  async #copy(row, prefix, skip, size, digest, authorize) {
    const source = await this.#source(row);
    const raw = new BlockDigest(),
      final = new BlockDigest(),
      parts = [];
    if (skip) raw.update(await source.read(0, skip));
    for (let at = 0; at < size; at += CHUNK) {
      authorize();
      const start = Math.max(0, at - prefix.length);
      const end = Math.min(size, at + CHUNK) - prefix.length;
      const tail = await source.read(skip + start, end - start);
      raw.update(tail);
      const bytes = !at && prefix.length ? Buffer.concat([prefix, tail]) : tail;
      final.update(bytes);
      parts.push({
        position: at,
        length: bytes.length,
        checksum: checksum(bytes),
      });
      await append(this.store.path(row.id), at, bytes);
    }
    check(
      raw.digest() === row.sealed && final.digest() === digest,
      409,
      "Final recording differs from the staged bytes.",
    );
    return parts;
  }
  async publish(user, id, body, authorize) {
    const { skip, head, digest } = body.source ?? {};
    check(
      Number.isSafeInteger(skip) &&
        skip >= 0 &&
        skip <= 65536 &&
        typeof head === "string" &&
        head.length <= 350000 &&
        validDigest(digest),
    );
    const prefix = Buffer.from(head, "base64");
    check(
      prefix.length <= 262144 && prefix.toString("base64") === head,
      400,
      "Invalid prefix.",
    );
    const row = await this.store
      .query("SELECT * FROM staging WHERE workspace=? AND actor=? AND id=?")
      .get(user.workspace, user.actor, id);
    if (!row) {
      // Retry after a lost reply. A retry never allocates an empty upload.
      check(
        await this.store
          .query("SELECT 1 FROM uploads WHERE workspace=? AND actor=? AND id=?")
          .get(user.workspace, user.actor, id),
        ...absent,
      );
      return this.store.begin(user, body, null, { id, digest });
    }
    return this.#active(user, id, async (current) => {
      check(current.sealed, 409, "Finish the staging upload first.");
      check(
        skip <= current.received &&
          body.size === prefix.length + current.received - skip,
        409,
        "Final size does not match the staged recording.",
      );
      const prepare = async (info) => {
        check(info.mime === current.mime, 409, "Recording type changed.");
        let reserved = 0;
        try {
          await this.store.atomic(async (query) => {
            check(
              !(await query("SELECT 1 FROM uploads WHERE id=?").get(id)),
              409,
              "Upload already exists.",
            );
            await this.store.available(query, info.size);
            reserved = info.size;
            this.reserved += reserved;
          });
          return await this.#copy(
            current,
            prefix,
            skip,
            info.size,
            digest,
            authorize,
          );
        } finally {
          this.reserved -= reserved;
        }
      };
      try {
        const upload = await this.store.begin(user, body, null, {
          id,
          digest,
          prepare,
          credit: current.received,
          authorize,
        });
        await this.#purge(id);
        return upload;
      } catch (error) {
        await this.#discardPartial(id);
        throw error;
      }
    });
  }
  // Called inside the same transaction which creates the upload and review.
  async commit(query, user, { id, parts, authorize }, size) {
    for (const part of parts)
      await query(
        "INSERT INTO upload_parts(upload,position,length,checksum) VALUES(?,?,?,?)",
      ).run(id, part.position, part.length, part.checksum);
    authorize();
    await query('UPDATE uploads SET "offset"=? WHERE id=?').run(size, id);
    await this.#retire(query, user, id, "staging.adopted");
  }
  async #retire(query, user, id, event) {
    await query("DELETE FROM staging WHERE id=?").run(id);
    await query("INSERT INTO staging_purge VALUES(?)").run(id);
    await this.store.audit(user, event, id, query);
  }
  async #purge(id) {
    try {
      await rm(this.path(id), { force: true });
      await this.store.query("DELETE FROM staging_purge WHERE id=?").run(id);
    } catch {
      console.warn("Staging deletion deferred. Check local storage access.");
    }
  }
  async #discardPartial(id) {
    check(/^[\w-]{32}$/.test(id));
    if (!(await this.store.query("SELECT 1 FROM uploads WHERE id=?").get(id)))
      await rm(this.store.path(id), { force: true });
  }
  async #remove(user, id, event) {
    await this.#discardPartial(id);
    await this.store.atomic((query) => this.#retire(query, user, id, event));
    await this.#purge(id);
  }
  async remove(user, id) {
    await this.owned(user, id);
    return this.store.exclusive("staging:" + id, async () => {
      await this.owned(user, id);
      await this.#remove(user, id, "staging.deleted");
      return { deleted: true };
    });
  }
  async sweep(now) {
    for (const { id } of await this.store
      .query("SELECT id FROM staging_purge")
      .all())
      await this.#purge(id);
    // A crash while preparing a final container leaves an uncommitted .bin
    // beside the original journal. The committed upload always wins.
    const rows = await this.store
      .query("SELECT id,workspace,touched FROM staging WHERE touched<=?")
      .all(this.recovering ? now + lifetime : now - lifetime);
    this.recovering = false;
    for (const { id, workspace, touched } of rows) {
      const key = "staging:" + id;
      if (this.store.busy.has(key)) continue;
      await this.store.exclusive(key, async () => {
        const current = await this.store
          .query("SELECT touched FROM staging WHERE id=?")
          .get(id);
        if (!current || current.touched !== touched) return;
        if (touched <= now - lifetime)
          await this.#remove(
            { workspace, actor: "system" },
            id,
            "retention.deleted",
          );
        else await this.#discardPartial(id);
      });
    }
  }
}
