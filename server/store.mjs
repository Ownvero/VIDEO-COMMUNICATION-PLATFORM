import { validateAudience, teamMarker } from "./audience.mjs";
import {
  ensureReviews,
  seedReview,
  initializeReview,
  checkMark,
  reviewFields,
  reviewFrom,
  reviewDetails,
  applyReview,
  activity,
  activityFields,
  choice,
  editReview,
} from "./review.mjs";
import { MediaStorage } from "./storage.mjs";
import { FileSource } from "./files.mjs";
import { ensureStaging, Staging } from "./staging.mjs";
import { ensureJobs, PublicationJobs } from "./jobs.mjs";
import { connect, legacyMedia } from "./database.mjs";
import { mkdirSync } from "node:fs";
import { statfs, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { check, randomId, digest, protect, verify } from "./auth.mjs";
import {
  append,
  checksum,
  clean,
  publication,
  validateFile,
} from "./media.mjs";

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
const comment = ({
  id,
  author,
  body,
  time,
  parent,
  created,
  resolved,
  mark,
}) => ({
  ...(mark ? { mark: JSON.parse(mark) } : {}),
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
    this.storage = new MediaStorage(options.mediaS3);
    this.media = resolve(options.data, "media");
    mkdirSync(this.media, { recursive: true, mode: 0o700 });
    this.receiving = 0;
    this.busy = new Set();
    this.streams = new Map();
  }
  async open() {
    this.db = await connect(this.options);
    this.query = this.db.query;
    this.atomic = this.db.atomic;
    if (await legacyMedia(this.query, this.options.postgres))
      throw Error(
        "Legacy S3 recordings detected. Stop the service and run tools/import-media.mjs on an offline copy. See docs/rc3-staging.md.",
      );
    await this.atomic(ensureReviews);
    await this.atomic(ensureJobs);
    await this.atomic(ensureStaging);
    this.staging = new Staging(this);
    await this.query(
      `CREATE TABLE IF NOT EXISTS upload_parts (
      upload TEXT REFERENCES uploads(id) ON DELETE CASCADE,
      position BIGINT NOT NULL, length INTEGER NOT NULL, checksum TEXT NOT NULL,
      PRIMARY KEY(upload, position)
    )`,
    ).run();
    this.jobs = new PublicationJobs(this);
    await this.storage.open(this.query, this.media);
  }
  async audit(user, event, id, query = this.query) {
    await query("INSERT INTO audit VALUES(?,?,?,?,?)").run(
      Date.now(),
      user.workspace,
      user.actor,
      event,
      id ? digest(id) : null,
    );
  }
  async history(user) {
    check(user.role === "owner", 403, "Workspace owner only.");
    return await this.query(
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
  async workspaceUsage(query, workspace) {
    const { used } = await query(
      `SELECT (SELECT coalesce(sum(size),0) FROM uploads WHERE workspace=?) +
              (SELECT coalesce(sum(received),0) FROM staging WHERE workspace=?) AS used`,
    ).get(workspace, workspace);
    return used;
  }
  async available(query, bytes) {
    const { total } = await query(
      'SELECT coalesce(sum(size - "offset"),0) AS total FROM uploads WHERE token IS NULL',
    ).get();
    await this.space(total + bytes + this.staging.reserved);
  }
  async begin(user, body, key, adoption) {
    const info = publication(body, this.options.retention);
    validateAudience(body, this.options);
    const seed = seedReview(body, info.duration);
    if (adoption) {
      // Internal only. Never allow a caller-supplied idempotency key to
      // impersonate adoption, including after a lost response.
      key = "stage:" + adoption.id + ":" + adoption.digest;
    } else if (key == null)
      return this.create(user, info, null, body.password, seed);
    else check(/^[A-Za-z0-9_-]{12,128}$/.test(key));
    return this.exclusive(user.workspace + ":" + key, async () => {
      const old = await this.query(
        "SELECT uploads.*,r.fingerprint FROM uploads LEFT JOIN review_seed r ON uploads.id=r.upload WHERE workspace=? AND idempotency=?",
      ).get(user.workspace, key);
      if (!old) {
        if (adoption) {
          check(adoption.prepare, ...absent);
          adoption.parts = await adoption.prepare(info);
        }
        return this.create(user, info, key, body.password, seed, adoption);
      }
      const conflict = [409, "Idempotency key already used."];
      check(
        Object.entries(info).every(([k, v]) => old[k] === v) &&
          (seed?.fingerprint ?? null) === old.fingerprint &&
          !!body.password === (!!old.password && old.password !== teamMarker) &&
          old.actor === user.actor,
        ...conflict,
      );
      if (old.password && old.password !== teamMarker) {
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
  async create(user, info, key, passphrase, seed, adoption) {
    const password =
      seed?.audience === "team"
        ? teamMarker
        : passphrase
          ? await protect(passphrase)
          : null;
    return await this.atomic(async (query) => {
      // Include outstanding staged bytes across all workspaces. Serializing
      // the check with insertion keeps concurrent declarations from consuming
      // the same free space.
      await this.available(query, adoption ? 0 : info.size);
      const used = await this.workspaceUsage(query, user.workspace);
      check(
        used + info.size - (adoption?.credit ?? 0) <= this.options.quota,
        507,
        "Workspace storage quota reached.",
      );
      const id = adoption?.id ?? randomId();
      await query(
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
      await initializeReview(query, id, seed);
      await this.audit(user, "upload.created", id, query);
      if (adoption) {
        await this.staging.commit(query, user, adoption, info.size);
        return { id, offset: info.size };
      }
      return { id, offset: 0 };
    });
  }
  async owned(user, id, detail) {
    // Keep large captions out of offset checks and repeated job polling.
    const fields = 'id,workspace,actor,token,size,"offset","expiresAt",touched';
    const row = await this.query(
      detail === "job"
        ? `SELECT ${fields}, j.attempts, j.available, j.failure FROM uploads
          LEFT JOIN publication_jobs j ON j.upload=uploads.id WHERE workspace=? AND id=?`
        : `SELECT ${detail === "full" ? "*" : fields} FROM uploads WHERE workspace=? AND id=?`,
    ).get(user.workspace, id);
    check(
      row &&
        (user.role === "owner" ||
          (user.role === "publisher" && row.actor === user.actor)),
      ...absent,
    );
    return row;
  }
  async status(user, id) {
    return cursor(await this.owned(user, id));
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
  async withReceiver(action) {
    check(this.receiving < 8, 503, "Busy receiving uploads. Please retry.");
    this.receiving++;
    try {
      return await action();
    } finally {
      this.receiving--;
    }
  }
  async write(user, id, offset, expected, receive) {
    await this.owned(user, id);
    return this.exclusive(id, () =>
      this.withReceiver(async () => {
        const upload = await this.owned(user, id);
        check(
          !upload.token && upload.offset === offset,
          409,
          "Offset conflict. Read the current offset and retry.",
        );
        const bytes = await receive();
        check(
          bytes.length > 0 && offset + bytes.length <= upload.size,
          400,
          "Invalid part size.",
        );
        if (expected !== undefined) {
          check(
            expected === checksum(bytes),
            400,
            "Upload checksum mismatch. Retry this part.",
          );
          const { total } = await this.query(
            "SELECT count(*) AS total FROM upload_parts WHERE upload=?",
          ).get(id);
          check(
            total < 65536,
            413,
            "Too many upload parts. Use larger chunks.",
          );
        }
        await this.space(bytes.length);
        await append(this.path(id), offset, bytes);
        await this.atomic(async (query) => {
          if (expected !== undefined)
            await query(
              "INSERT INTO upload_parts(upload, position, length, checksum) VALUES(?,?,?,?)",
            ).run(id, offset, bytes.length, expected);
          await query(
            'UPDATE uploads SET "offset"=?, touched=? WHERE id=?',
          ).run(offset + bytes.length, Date.now(), id);
        });
        return { offset: offset + bytes.length };
      }),
    );
  }
  async verifyParts(id) {
    const parts = await this.query(
      "SELECT position, length, checksum FROM upload_parts WHERE upload=? ORDER BY position",
    ).all(id);
    if (!parts.length) return;
    const source = await FileSource.open(this.path(id));
    for (const part of parts) {
      const bytes = await source.read(part.position, part.length);
      check(
        checksum(bytes) === part.checksum,
        409,
        "Staged bytes changed. Cancel and upload again.",
      );
    }
  }
  async complete(user, id) {
    await this.owned(user, id);
    return this.exclusive(id, () => this.finalize(user, id));
  }
  async finalize(user, id) {
    const row = await this.owned(user, id, "full");
    if (row.token) return present(await this.find(row.token));
    check(row.size === row.offset, 409, "Missing upload parts.");
    await validateFile(this.path(id), row);
    await this.verifyParts(id);
    await this.storage.publish(row, this.path(id));
    const result = await this.atomic(async (query) => {
      const now = Date.now();
      row.expiresAt = row.ttl ? now + row.ttl * 1000 : null;
      row.token = randomId();
      await query(
        'UPDATE uploads SET token=?, touched=?, "expiresAt"=? WHERE id=?',
      ).run(row.token, now, row.expiresAt, id);
      await query("DELETE FROM publication_jobs WHERE upload=?").run(id);
      await query("DELETE FROM upload_parts WHERE upload=?").run(id);
      await this.audit(user, "share.published", id, query);
      const seed = await query(
        "SELECT settings FROM review_settings WHERE upload=?",
      ).get(id);
      // An upload can be paused for days. The request starts at publication.
      const settings = seed && JSON.parse(seed.settings);
      if (settings?.decision) {
        settings.decision.requested = now;
        await query("UPDATE review_settings SET settings=? WHERE upload=?").run(
          JSON.stringify(settings),
          id,
        );
        await this.audit(user, "review.requested", id, query);
      }
      return present(row);
    });
    await this.storage.release(id, this.path(id));
    return result;
  }
  async list(user) {
    return (
      await this.query(
        `SELECT ${reviewFields}, ${activityFields} FROM ${reviewFrom} WHERE workspace=? AND token IS NOT NULL AND
      ("expiresAt" IS NULL OR "expiresAt">?) AND (?='owner' OR actor=?) ORDER BY touched DESC`,
      ).all(user.workspace, Date.now(), user.role, user.actor)
    ).map((raw) => {
      const row = applyReview(raw);
      return {
        ...present(row),
        ...reviewDetails(row),
        activity: activity(row),
        playback: this.options.views
          ? {
              plays: row.plays ?? 0,
              finishes: row.finishes ?? 0,
              clicks: row.clicks ?? 0,
            }
          : null,
        countViews: this.options.views,
      };
    });
  }
  async find(token) {
    const row = await this.query(
      `SELECT ${reviewFields}, m.target AS remote FROM ${reviewFrom}
       LEFT JOIN remote_media m ON m.upload=uploads.id WHERE token=? AND ("expiresAt" IS NULL OR "expiresAt">?)`,
    ).get(token, Date.now());
    check(row, ...absent);
    return applyReview(row);
  }
  async updateReview(user, row, body) {
    const saved = await editReview(this, user, row, body);
    return { ...present(saved), ...reviewDetails(saved) };
  }
  async view(row, user, guest) {
    if (this.options.views) {
      const counted = await this.query(
        'UPDATE uploads SET views=views+1 WHERE id=? AND ("expiresAt" IS NULL OR "expiresAt">?) RETURNING views',
      ).get(row.id, Date.now());
      check(counted, ...absent);
      row.views = counted.views;
    }
    const canManage =
      !!user &&
      user.workspace === row.workspace &&
      (user.role === "owner" ||
        (user.role === "publisher" && user.actor === row.actor));
    return {
      ...present(row),
      ...reviewDetails(row),
      canManage,
      countViews: this.options.views,
      reaction: await choice(this, row, guest),
    };
  }
  async comments(row) {
    return (
      await this.query(
        "SELECT c.*, m.mark FROM comments c LEFT JOIN review_marks m ON c.id=m.entry WHERE c.upload=? ORDER BY c.created,c.rowid",
      ).all(row.id)
    ).map(comment);
  }
  async add(row, body) {
    return this.atomic(async (query) => {
      const valid = await query(
        `SELECT ${reviewFields} FROM ${reviewFrom} WHERE uploads.id=? AND ("expiresAt" IS NULL OR "expiresAt">?)`,
      ).get(row.id, Date.now());
      check(valid, ...absent);
      check(
        applyReview(valid).allowComments !== false,
        403,
        "New comments are disabled for this link.",
      );
      const { time, parent = null } = body;
      const mark = checkMark(body.mark, parent, row.mime.startsWith("audio/"));
      check(Number.isFinite(time) && time >= 0 && time <= row.duration);
      if (parent !== null) {
        check(
          typeof parent === "string" &&
            (await query(
              "SELECT 1 FROM comments WHERE upload=? AND id=? AND parent IS NULL",
            ).get(row.id, parent)),
          400,
          "Invalid parent comment.",
        );
      }
      const { total } = await query(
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
      await query(
        "INSERT INTO comments(id,upload,parent,author,body,time,created) VALUES(?,?,?,?,?,?,?)",
      ).run(
        next.id,
        row.id,
        parent,
        next.author,
        next.body,
        time,
        next.created,
      );
      if (mark) {
        next.mark = JSON.stringify(mark);
        await query("INSERT INTO review_marks(entry,mark) VALUES(?,?)").run(
          next.id,
          next.mark,
        );
      }
      return comment(next);
    });
  }
  async resolve(user, row, id, body) {
    await this.owned(user, row.id);
    check(typeof body.resolved === "boolean");
    return this.atomic(async (query) => {
      const found = await query(
        "UPDATE comments SET resolved=? WHERE upload=? AND id=? AND parent IS NULL RETURNING *",
      ).get(+body.resolved, row.id, id);
      check(found, ...absent);
      await this.audit(
        user,
        "comment." + (body.resolved ? "resolved" : "reopened"),
        row.id,
        query,
      );
      found.mark = (
        await query("SELECT mark FROM review_marks WHERE entry=?").get(found.id)
      )?.mark;
      return comment(found);
    });
  }
  async remove(user, row, event) {
    await this.exclusive(row.id, async () => {
      await this.atomic(async (query) => {
        const removed = await query(
          "DELETE FROM uploads WHERE id=? AND workspace=? AND touched=? RETURNING id",
        ).get(row.id, user.workspace, row.touched);
        check(removed, 409, "Upload changed. Refresh and try again.");
        await query("INSERT INTO purge VALUES(?)").run(row.id);
        await this.audit(user, event, row.id, query);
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
      await this.storage.purge(id);
      await this.query("DELETE FROM purge WHERE id=?").run(id);
    } catch {
      console.warn(
        "Media deletion deferred. Check local and object storage access.",
      );
    }
  }
  async sweep() {
    await this.storage.cleanup((id) => this.path(id));
    for (const { id } of await this.query("SELECT id FROM purge").all())
      if (!this.busy.has(id)) await this.exclusive(id, () => this.purge(id));
    const now = Date.now();
    const rows = await this.query(
      `SELECT id,workspace,touched FROM uploads WHERE "expiresAt"<=?
      OR (token IS NULL AND touched<=?)`,
    ).all(now, now - 7 * day);
    for (const row of rows) {
      // Other requests can run during each deletion. Re-check before removing.
      if (this.busy.has(row.id)) continue;
      const stale = await this.query(
        `SELECT 1 FROM uploads WHERE id=? AND ("expiresAt"<=? OR (token IS NULL AND touched<=?))`,
      ).get(row.id, now, now - 7 * day);
      if (stale)
        await this.remove(
          { workspace: row.workspace, actor: "system" },
          row,
          "retention.deleted",
        );
    }
    await this.staging.sweep(now);
    await this.query("DELETE FROM audit WHERE created<?").run(now - 90 * day);
  }
}
