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
import { connect } from "./database.mjs";
import { mkdirSync } from "node:fs";
import { statfs } from "node:fs/promises";
import { resolve } from "node:path";
import { check, randomId, digest, protect, verify } from "./auth.mjs";
import { clean, publication } from "./media.mjs";
import { ensureMedia, FileMedia, S3Media } from "./objects.mjs";
import { ensureStaging, Staging } from "./staging.mjs";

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
    this.media = resolve(options.data, "media");
    mkdirSync(this.media, { recursive: true, mode: 0o700 });
    this.busy = new Set();
    this.streams = new Map();
    this.files = new FileMedia(this.media);
    this.objects = options.objectStore
      ? new S3Media(this.media, options.objectStore, this)
      : null;
    this.staging = new Staging(this);
  }
  async open() {
    this.db = await connect(this.options);
    this.query = this.db.query;
    this.atomic = this.db.atomic;
    const postgres = !!this.options.postgres;
    await this.atomic(ensureReviews);
    await this.atomic((query) => ensureMedia(query, postgres));
    await this.atomic((query) => ensureStaging(query, postgres));
  }
  // Recordings published before object storage was enabled stay on disk.
  async backend(id) {
    const state = await this.query(
      "SELECT * FROM media_objects WHERE upload=?",
    ).get(id);
    if (!state) return { media: this.files };
    check(
      this.objects,
      503,
      "Object storage is not configured for this recording.",
    );
    return { media: this.objects, state };
  }
  async stream(row, start, end) {
    const { media, state } = await this.backend(row.id);
    return media.open(row, start, end, state);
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
    const seed = seedReview(body, info.duration);
    if (key == null) return this.create(user, info, null, body.password, seed);
    check(/^[A-Za-z0-9_-]{12,128}$/.test(key));
    return this.exclusive(user.workspace + ":" + key, async () => {
      const old = await this.query(
        "SELECT uploads.*,r.fingerprint FROM uploads LEFT JOIN review_seed r ON uploads.id=r.upload WHERE workspace=? AND idempotency=?",
      ).get(user.workspace, key);
      if (!old) return this.create(user, info, key, body.password, seed);
      const conflict = [409, "Idempotency key already used."];
      check(
        Object.entries(info).every(([k, v]) => old[k] === v) &&
          (seed?.fingerprint ?? null) === old.fingerprint &&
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
  async create(user, info, key, passphrase, seed) {
    const password = passphrase ? await protect(passphrase) : null;
    await this.space((this.objects ?? this.files).local(info.size));
    return await this.atomic(async (query) => {
      const { used } = await query(
        "SELECT coalesce(sum(size),0) AS used FROM uploads WHERE workspace=?",
      ).get(user.workspace);
      check(
        used + info.size <= this.options.quota,
        507,
        "Workspace storage quota reached.",
      );
      const id = randomId();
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
      if (this.objects)
        await query(
          "INSERT INTO media_objects(upload,location) VALUES(?,?)",
        ).run(id, this.objects.location(id));
      await initializeReview(query, id, seed);
      await this.audit(user, "upload.created", id, query);
      return { id, offset: 0 };
    });
  }
  async owned(user, id) {
    const row = await this.query(
      "SELECT * FROM uploads WHERE workspace=? AND id=?",
    ).get(user.workspace, id);
    check(
      row && (user.role === "owner" || row.actor === user.actor),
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
  write(user, id, offset, bytes) {
    return this.exclusive(id, async () => {
      const upload = await this.owned(user, id);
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
      const { media, state } = await this.backend(id);
      await media.write(upload, offset, bytes, state);
      await this.query(
        'UPDATE uploads SET "offset"=?, touched=? WHERE id=?',
      ).run(offset + bytes.length, Date.now(), id);
      return { offset: offset + bytes.length };
    });
  }
  complete(user, id) {
    return this.exclusive(id, async () => {
      const row = await this.owned(user, id);
      if (row.token) return present(await this.find(row.token));
      check(row.size === row.offset, 409, "Missing upload parts.");
      const { media, state } = await this.backend(id);
      await media.seal(row, state);
      return await this.atomic(async (query) => {
        const now = Date.now();
        row.expiresAt = row.ttl ? now + row.ttl * 1000 : null;
        row.token = randomId();
        await query(
          'UPDATE uploads SET token=?, touched=?, "expiresAt"=? WHERE id=?',
        ).run(row.token, now, row.expiresAt, id);
        await this.audit(user, "share.published", id, query);
        const seed = await query(
          "SELECT settings FROM review_settings WHERE upload=?",
        ).get(id);
        // An upload can be paused for days. The request starts at publication.
        const settings = seed && JSON.parse(seed.settings);
        if (settings?.decision) {
          settings.decision.requested = now;
          await query(
            "UPDATE review_settings SET settings=? WHERE upload=?",
          ).run(JSON.stringify(settings), id);
          await this.audit(user, "review.requested", id, query);
        }
        return present(row);
      });
    });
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
        countViews: this.options.views,
      };
    });
  }
  async find(token) {
    const row = await this.query(
      `SELECT ${reviewFields} FROM ${reviewFrom} WHERE token=? AND ("expiresAt" IS NULL OR "expiresAt">?)`,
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
      (user.role === "owner" || user.actor === row.actor);
    return {
      ...present(row),
      ...reviewDetails(row),
      canManage,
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
      const { media, state } = await this.backend(id);
      await media.purge(id, state);
      await this.query("DELETE FROM purge WHERE id=?").run(id);
    } catch {
      console.warn(
        "Media deletion deferred. Check data permissions and object storage.",
      );
    }
  }
  async sweep() {
    for (const { id } of await this.query("SELECT id FROM purge").all())
      await this.purge(id);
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
