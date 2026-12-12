import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { statfs, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { check, randomId, digest, protect, verify } from "./auth.mjs";
import { append, clean, publication, validateFile } from "./media.mjs";

const migration = `
  BEGIN IMMEDIATE;
  CREATE TABLE uploads (
    id TEXT PRIMARY KEY, workspace TEXT NOT NULL, actor TEXT NOT NULL, token TEXT UNIQUE,
    size INTEGER NOT NULL, offset INTEGER DEFAULT 0, mime TEXT NOT NULL, title TEXT NOT NULL,
    duration REAL NOT NULL, ttl INTEGER NOT NULL, password TEXT, download INTEGER NOT NULL,
    cues TEXT NOT NULL, views INTEGER DEFAULT 0, touched INTEGER NOT NULL, expiresAt INTEGER,
    idempotency TEXT, UNIQUE(workspace, idempotency)
  ) STRICT;
  CREATE INDEX library ON uploads(workspace, touched);
  CREATE TABLE comments (
    id TEXT PRIMARY KEY, upload TEXT REFERENCES uploads(id) ON DELETE CASCADE,
    parent TEXT, author TEXT NOT NULL, body TEXT NOT NULL, time REAL NOT NULL,
    created INTEGER NOT NULL, resolved INTEGER DEFAULT 0
  ) STRICT;
  CREATE INDEX discussion ON comments(upload, created);
  CREATE TABLE audit (
    created INTEGER NOT NULL, workspace TEXT NOT NULL, actor TEXT NOT NULL,
    event TEXT NOT NULL, objectHash TEXT
  ) STRICT;
  CREATE INDEX auditlog ON audit(workspace, created);
  CREATE TABLE purge (id TEXT PRIMARY KEY) STRICT;
  PRAGMA user_version=1;
  COMMIT;
`;
const absent = [404, "Not found."];
const day = 86400000;
const present = ({
  token,
  title,
  duration,
  download,
  cues,
  expiresAt,
  views,
}) => ({
  token,
  title,
  duration,
  download: !!download,
  cues: JSON.parse(cues),
  expiresAt,
  views,
});
const comment = ({ id, author, body, time, parent, created, resolved }) => ({
  id,
  author,
  body,
  time,
  parent,
  created,
  resolved: !!resolved,
});
const cursor = ({ id, offset }) => ({ id, offset });

export class Store {
  constructor(options) {
    this.options = options;
    this.media = resolve(options.data, "media");
    mkdirSync(this.media, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(resolve(options.data, "catalog.sqlite"));
    this.db.exec(
      "PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;",
    );
    const version = this.db.prepare("PRAGMA user_version").get().user_version;
    if (version === 0) this.db.exec(migration);
    else if (version !== 1)
      throw Error(
        "Database version not supported. Restore the matching application.",
      );
    this.busy = new Set();
    this.streams = new Map();
  }
  query(sql) {
    return this.db.prepare(sql);
  }
  atomic(fn) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }
  audit(user, event, id) {
    this.query("INSERT INTO audit VALUES(?,?,?,?,?)").run(
      Date.now(),
      user.workspace,
      user.actor,
      event,
      id ? digest(id) : null,
    );
  }
  history(user) {
    check(user.role === "owner", 403, "Workspace owner only.");
    return this.query(
      "SELECT * FROM audit WHERE workspace=? ORDER BY created DESC LIMIT 200",
    ).all(user.workspace);
  }
  path(id) {
    return resolve(this.media, id + ".bin");
  }
  async space(bytes) {
    const stats = await statfs(this.media);
    check(
      stats.bavail * stats.bsize - bytes >= this.options.reserve,
      507,
      "Not enough server storage.",
    );
  }
  async begin(user, body, key) {
    const info = publication(body, this.options.retention);
    if (key == null) return this.create(user, info, null, body.password);
    check(/^[A-Za-z0-9_-]{12,128}$/.test(key));
    return this.exclusive(user.workspace + ":" + key, async () => {
      const old = this.query(
        "SELECT * FROM uploads WHERE workspace=? AND idempotency=?",
      ).get(user.workspace, key);
      if (!old) return this.create(user, info, key, body.password);
      const conflict = [409, "Idempotency key already used."];
      check(
        Object.entries(info).every(([k, v]) => old[k] === v) &&
          !!body.password === !!old.password &&
          old.actor === user.actor,
        ...conflict,
      );
      if (old.password) {
        try {
          await verify(body.password, old.password);
        } catch (error) {
          check(error.status !== 401, ...conflict);
          throw error;
        }
      }
      return this.status(user, old.id);
    });
  }
  async create(user, info, key, passphrase) {
    const password = passphrase ? await protect(passphrase) : null;
    await this.space(info.size);
    return this.atomic(() => {
      const { used } = this.query(
        "SELECT coalesce(sum(size),0) AS used FROM uploads WHERE workspace=?",
      ).get(user.workspace);
      check(
        used + info.size <= this.options.quota,
        507,
        "Workspace storage quota reached.",
      );
      const id = randomId();
      this.query(
        `INSERT INTO uploads (id, workspace, actor, size, mime, title, duration, ttl,
                  password, download, cues, touched, idempotency) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        id,
        user.workspace,
        user.actor,
        info.size,
        info.mime,
        info.title,
        info.duration,
        info.ttl,
        password,
        info.download,
        info.cues,
        Date.now(),
        key ?? null,
      );
      this.audit(user, "upload.created", id);
      return { id, offset: 0 };
    });
  }
  owned(user, id) {
    const row = this.query(
      "SELECT * FROM uploads WHERE workspace=? AND id=?",
    ).get(user.workspace, id);
    check(
      row && (user.role === "owner" || row.actor === user.actor),
      ...absent,
    );
    return row;
  }
  status(user, id) {
    return cursor(this.owned(user, id));
  }
  async exclusive(id, fn) {
    check(!this.busy.has(id), 409, "Upload busy. Check its offset and retry.");
    this.busy.add(id);
    try {
      return await fn();
    } finally {
      this.busy.delete(id);
    }
  }
  write(user, id, offset, bytes) {
    return this.exclusive(id, async () => {
      const upload = this.owned(user, id);
      check(
        !upload.token && upload.offset === offset,
        409,
        "Offset conflict. Read the current offset and retry.",
      );
      check(
        bytes.length > 0 && offset + bytes.length <= upload.size,
        400,
        "Invalid part size.",
      );
      await this.space(bytes.length);
      await append(this.path(id), offset, bytes);
      this.query("UPDATE uploads SET offset=?, touched=? WHERE id=?").run(
        offset + bytes.length,
        Date.now(),
        id,
      );
      return { offset: offset + bytes.length };
    });
  }
  complete(user, id) {
    return this.exclusive(id, async () => {
      const row = this.owned(user, id);
      if (row.token) return present(row);
      check(row.size === row.offset, 409, "Missing upload parts.");
      await validateFile(this.path(id), row);
      return this.atomic(() => {
        const now = Date.now();
        row.expiresAt = row.ttl ? now + row.ttl * 1000 : null;
        row.token = randomId();
        this.query(
          "UPDATE uploads SET token=?, touched=?, expiresAt=? WHERE id=?",
        ).run(row.token, now, row.expiresAt, id);
        this.audit(user, "share.published", id);
        return present(row);
      });
    });
  }
  list(user) {
    return this.query(
      `SELECT * FROM uploads WHERE workspace=? AND token IS NOT NULL AND
      (expiresAt IS NULL OR expiresAt>?) AND (?='owner' OR actor=?) ORDER BY touched DESC`,
    )
      .all(user.workspace, Date.now(), user.role, user.actor)
      .map(present);
  }
  find(token) {
    const row = this.query(
      "SELECT * FROM uploads WHERE token=? AND (expiresAt IS NULL OR expiresAt>?)",
    ).get(token, Date.now());
    check(row, ...absent);
    return row;
  }
  view(row) {
    if (this.options.views) {
      this.query("UPDATE uploads SET views=views+1 WHERE id=?").run(row.id);
      row.views++;
    }
    return present(row);
  }
  comments(row) {
    return this.query(
      "SELECT * FROM comments WHERE upload=? ORDER BY created,rowid",
    )
      .all(row.id)
      .map(comment);
  }
  add(row, body) {
    const { time, parent = null } = body;
    check(Number.isFinite(time) && time >= 0 && time <= row.duration);
    if (parent !== null) {
      check(
        typeof parent === "string" &&
          this.query(
            "SELECT 1 FROM comments WHERE upload=? AND id=? AND parent IS NULL",
          ).get(row.id, parent),
        400,
        "Invalid parent comment.",
      );
    }
    const { total } = this.query(
      "SELECT count(*) AS total FROM comments WHERE upload=?",
    ).get(row.id);
    check(total < 2000, 409, "Discussion is full.");
    const next = {
      id: randomId(),
      author: clean(body.author, 100),
      body: clean(body.body, 4000),
      time,
      parent,
      created: Date.now(),
    };
    this.query(
      "INSERT INTO comments(id,upload,parent,author,body,time,created) VALUES(?,?,?,?,?,?,?)",
    ).run(next.id, row.id, parent, next.author, next.body, time, next.created);
    return comment(next);
  }
  resolve(user, row, id, body) {
    this.owned(user, row.id);
    check(typeof body.resolved === "boolean");
    const found = this.query(
      "UPDATE comments SET resolved=? WHERE upload=? AND id=? AND parent IS NULL RETURNING *",
    ).get(+body.resolved, row.id, id);
    check(found, ...absent);
    this.audit(
      user,
      "comment." + (body.resolved ? "resolved" : "reopened"),
      row.id,
    );
    return comment(found);
  }
  async remove(user, row, event) {
    await this.exclusive(row.id, async () => {
      this.atomic(() => {
        this.query("DELETE FROM uploads WHERE id=?").run(row.id);
        this.query("INSERT INTO purge VALUES(?)").run(row.id);
        this.audit(user, event, row.id);
      });
      for (const stream of this.streams.get(row.id) || [])
        stream.destroy(new Error("Share revoked"));
      await this.purge(row.id);
    });
    return { deleted: true };
  }
  async purge(id) {
    try {
      await rm(this.path(id), { force: true });
      this.query("DELETE FROM purge WHERE id=?").run(id);
    } catch {
      console.warn("Media deletion deferred. Check data permissions.");
    }
  }
  async sweep() {
    for (const { id } of this.query("SELECT id FROM purge").all())
      await this.purge(id);
    const now = Date.now();
    const rows = this.query(
      `SELECT id,workspace FROM uploads WHERE expiresAt<=?
      OR (token IS NULL AND touched<=?)`,
    ).all(now, now - 7 * day);
    for (const row of rows) {
      // Other requests can run during each deletion. Re-check before removing.
      if (this.busy.has(row.id)) continue;
      const stale = this.query(
        "SELECT 1 FROM uploads WHERE id=? AND (expiresAt<=? OR (token IS NULL AND touched<=?))",
      ).get(row.id, now, now - 7 * day);
      if (stale)
        await this.remove(
          { workspace: row.workspace, actor: "system" },
          row,
          "retention.deleted",
        );
    }
    this.query("DELETE FROM audit WHERE created<?").run(now - 90 * day);
  }
}
