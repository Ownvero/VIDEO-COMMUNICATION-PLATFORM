// Private staging for fragments sent while a recording is still running.
// No route ever serves staged bytes. Publishing copies the final container
// into an ordinary upload, which then needs the usual explicit completion.
import { createReadStream } from "node:fs";
import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { check, randomId } from "./auth.mjs";
import { append, BlockDigest, CHUNK, MIME } from "./media.mjs";

const absent = [404, "Not found."];
const limit = 20 * 2 ** 30;
const day = 86400000;

export async function ensureStaging(query, postgres) {
  const big = postgres ? "BIGINT" : "INTEGER";
  await query(`CREATE TABLE IF NOT EXISTS staging (
    id TEXT PRIMARY KEY, workspace TEXT NOT NULL, actor TEXT NOT NULL,
    mime TEXT NOT NULL, received ${big} NOT NULL DEFAULT 0,
    touched ${big} NOT NULL, sealed TEXT
  )`).run();
}

const cursor = ({ id, received, sealed }) => ({
  id,
  offset: received,
  sealed: !!sealed,
});

export class Staging {
  constructor(store) {
    this.store = store;
  }
  path(id) {
    return resolve(this.store.media, id + ".staging");
  }
  async create(user, body) {
    const mime =
      typeof body.mime === "string"
        ? body.mime.split(";")[0].trim().toLowerCase()
        : "";
    check(MIME.test(mime), 415, "Expected WebM or MP4.");
    const id = randomId();
    await this.store.atomic(async (query) => {
      await query(
        "INSERT INTO staging(id,workspace,actor,mime,received,touched) VALUES(?,?,?,?,?,?)",
      ).run(id, user.workspace, user.actor, mime, 0, Date.now());
      await this.store.audit(user, "staging.created", id, query);
    });
    return { id, offset: 0, sealed: false };
  }
  async owned(user, id) {
    const row = await this.store
      .query("SELECT * FROM staging WHERE workspace=? AND id=?")
      .get(user.workspace, id);
    check(
      row && (user.role === "owner" || row.actor === user.actor),
      ...absent,
    );
    return row;
  }
  async status(user, id) {
    return cursor(await this.owned(user, id));
  }
  write(user, id, offset, bytes) {
    return this.store.exclusive("staging:" + id, async () => {
      const row = await this.owned(user, id);
      check(!row.sealed, 409, "Staging is sealed.");
      check(
        row.received === offset,
        409,
        "Offset conflict. Read the current offset and retry.",
      );
      check(
        bytes.length > 0 && offset + bytes.length <= limit,
        400,
        "Invalid part size.",
      );
      const { used } = await this.store
        .query(
          `SELECT (SELECT coalesce(sum(size),0) FROM uploads WHERE workspace=?) +
          (SELECT coalesce(sum(received),0) FROM staging WHERE workspace=?) AS used`,
        )
        .get(user.workspace, user.workspace);
      check(
        Number(used) + bytes.length <= this.store.options.quota,
        507,
        "Workspace storage quota reached.",
      );
      await this.store.space(bytes.length);
      await append(this.path(id), offset, bytes);
      await this.store
        .query("UPDATE staging SET received=?, touched=? WHERE id=?")
        .run(offset + bytes.length, Date.now(), id);
      return { id, offset: offset + bytes.length, sealed: false };
    });
  }
  async #digest(row, head = Buffer.alloc(0), skip = 0) {
    const hash = new BlockDigest().update(head);
    if (skip < row.received)
      for await (const part of createReadStream(this.path(row.id), {
        start: skip,
        end: row.received - 1,
      }))
        hash.update(part);
    return hash.digest();
  }
  // The client compares the server's bytes with its own local journal.
  seal(user, id, body) {
    return this.store.exclusive("staging:" + id, async () => {
      const row = await this.owned(user, id);
      check(
        Number.isSafeInteger(body.size) &&
          typeof body.digest === "string" &&
          /^[0-9a-f]{64}$/.test(body.digest),
      );
      if (row.sealed) {
        check(
          row.sealed === body.digest && row.received === body.size,
          409,
          "Staged bytes differ.",
        );
        return cursor(row);
      }
      check(
        row.received === body.size && row.received > 0,
        409,
        "Staged size differs. Read the current offset.",
      );
      check(
        (await this.#digest(row)) === body.digest,
        409,
        "Staged bytes differ.",
      );
      await this.store.atomic(async (query) => {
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
  // The final container may replace a short prefix, for example a WebM
  // header that gained its duration. Its digest must match the result.
  async publish(user, id, body) {
    const key = "staging_" + id;
    const row = await this.store
      .query("SELECT * FROM staging WHERE workspace=? AND id=?")
      .get(user.workspace, id);
    // A retry after a lost response finds the upload made from this staging.
    if (!row) {
      check(
        await this.store
          .query("SELECT 1 FROM uploads WHERE workspace=? AND idempotency=?")
          .get(user.workspace, key),
        ...absent,
      );
      return this.store.begin(user, body, key);
    }
    await this.owned(user, id);
    check(row.sealed, 409, "Finish the staging upload first.");
    const { skip, head, digest } = body.source ?? {};
    check(
      Number.isSafeInteger(skip) &&
        skip >= 0 &&
        skip <= row.received &&
        typeof head === "string" &&
        head.length <= 350000 &&
        typeof digest === "string" &&
        /^[0-9a-f]{64}$/.test(digest),
    );
    const prefix = Buffer.from(head, "base64");
    check(prefix.toString("base64") === head, 400, "Invalid prefix.");
    check(
      body.size === prefix.length + row.received - skip,
      409,
      "Final size does not match the staged recording.",
    );
    return this.store.exclusive("staging:" + id, async () => {
      check(
        (await this.#digest(row, prefix, skip)) === digest,
        409,
        "Final recording differs from the staged bytes.",
      );
      const upload = await this.store.begin(user, body, key);
      let offset = upload.offset;
      while (offset < body.size) {
        const end = Math.min(offset + CHUNK, body.size);
        const parts = [];
        if (offset < prefix.length)
          parts.push(prefix.subarray(offset, Math.min(end, prefix.length)));
        if (end > prefix.length) {
          const from = skip + Math.max(0, offset - prefix.length);
          for await (const part of createReadStream(this.path(id), {
            start: from,
            end: skip + (end - prefix.length) - 1,
          }))
            parts.push(part);
        }
        offset = (
          await this.store.write(user, upload.id, offset, Buffer.concat(parts))
        ).offset;
      }
      await this.#delete(user, row, "staging.published");
      return { id: upload.id, offset };
    });
  }
  async #delete(user, row, event) {
    await this.store.atomic(async (query) => {
      await query("DELETE FROM staging WHERE id=?").run(row.id);
      await this.store.audit(user, event, row.id, query);
    });
    await rm(this.path(row.id), { force: true });
  }
  remove(user, id) {
    return this.store.exclusive("staging:" + id, async () => {
      await this.#delete(user, await this.owned(user, id), "staging.deleted");
      return { deleted: true };
    });
  }
  async sweep(now) {
    const stale = await this.store
      .query("SELECT id,workspace FROM staging WHERE touched<=?")
      .all(now - 7 * day);
    for (const row of stale) {
      if (this.store.busy.has("staging:" + row.id)) continue;
      await this.#delete(
        { workspace: row.workspace, actor: "system" },
        row,
        "retention.deleted",
      );
    }
  }
}
