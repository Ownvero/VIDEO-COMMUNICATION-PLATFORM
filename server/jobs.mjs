// Explicit, durable publication requests. A staged upload is private until its
// publisher opts in, and the synchronous completion endpoint stays synchronous.
import { check, digest } from "./auth.mjs";

const attemptsLimit = 10;
const delay = (attempt) => Math.min(300000, 5000 * 2 ** (attempt - 1));

export async function ensureJobs(query) {
  await query(`CREATE TABLE IF NOT EXISTS publication_jobs (
    upload TEXT PRIMARY KEY REFERENCES uploads(id) ON DELETE CASCADE,
    approval TEXT NOT NULL, attempts INTEGER NOT NULL,
    available BIGINT NOT NULL, failure TEXT
  )`).run();
  await query(
    "CREATE INDEX IF NOT EXISTS publication_due ON publication_jobs(available)",
  ).run();
}

// Binding to the specific account, role and key prevents a queued request
// from silently acquiring new permissions after removal or key rotation.
function grants(options) {
  const approvals = new Map();
  for (const [key, user] of options.keys) {
    if (user.role === "reviewer") continue;
    const fingerprint = digest(
      JSON.stringify([user.workspace, user.actor, user.role, key]),
    );
    approvals.set(fingerprint, user);
  }
  if (!options.keys.size)
    approvals.set("loopback", {
      workspace: "local",
      actor: "local",
      role: "owner",
    });
  return approvals;
}

export class PublicationJobs {
  constructor(store) {
    this.store = store;
    this.grants = grants(store.options);
    this.running = new Set();
  }

  async status(user, id) {
    // Read job and token together, so a commit during polling can never
    // falsely return an unpublished job with no row in the queue.
    const row = await this.store.owned(user, id, "job");
    if (row.token) {
      check(!row.expiresAt || row.expiresAt > Date.now(), 404, "Not found.");
      return {
        id,
        state: "published",
        token: row.token,
        expiresAt: row.expiresAt,
      };
    }
    if (row.attempts == null)
      return { id, state: "staged", offset: row.offset };
    const running = this.running.has(id);
    return {
      id,
      state: row.failure
        ? "failed"
        : running
          ? "publishing"
          : row.attempts
            ? "retrying"
            : "queued",
      attempts: row.attempts,
      ...(row.failure
        ? { reason: row.failure }
        : !running && row.attempts
          ? { retryAt: row.available }
          : {}),
    };
  }

  async enqueue(user, id) {
    const row = await this.store.owned(user, id, "job");
    if (row.token || (row.attempts != null && !row.failure))
      return this.status(user, id);
    const approval = this.store.options.keys.size
      ? [...this.grants].find(([, account]) => account === user)?.[0]
      : "loopback";
    check(approval, 403, "Sign in again to publish.");
    return this.store.exclusive(id, async () => {
      const current = await this.store.owned(user, id, "job");
      if (current.token || (current.attempts != null && !current.failure))
        return this.status(user, id);
      check(current.size === current.offset, 409, "Missing upload parts.");
      await this.store.atomic(async (query) => {
        await query(`INSERT INTO publication_jobs(upload,approval,attempts,available,failure)
          VALUES(?,?,0,?,NULL) ON CONFLICT(upload) DO UPDATE SET
          approval=excluded.approval, attempts=0, available=excluded.available, failure=NULL`).run(
          id,
          approval,
          Date.now(),
        );
        await query("UPDATE uploads SET touched=? WHERE id=?").run(
          Date.now(),
          id,
        );
        await this.store.audit(user, "publication.queued", id, query);
      });
      this.wake();
      return { id, state: "queued", attempts: 0 };
    });
  }

  wake(ms = 0) {
    if (!this.store.options.publicationWorker || this.stopping) return;
    // Only startup and enqueue wake an idle worker. If a new job arrives
    // during the final query, rescan before going to sleep.
    if (this.active) {
      this.rescan = true;
      return;
    }
    if (this.soon && ms === 0) return;
    clearTimeout(this.timer);
    this.soon = ms === 0;
    this.timer = setTimeout(() => {
      this.soon = false;
      this.active = this.work()
        .catch(() => {
          console.warn(
            "Publication queue unavailable. Check database and media storage.",
          );
          return 2000;
        })
        .then((wait) => {
          this.active = undefined;
          if (this.rescan) this.wake();
          else if (wait !== undefined) this.wake(wait);
        });
    }, ms).unref();
  }

  async stop() {
    this.stopping = true;
    clearTimeout(this.timer);
    await this.active;
  }

  async work() {
    while (!this.stopping) {
      this.rescan = false;
      const jobs = await this.store
        .query(
          `SELECT upload,available FROM publication_jobs
        WHERE failure IS NULL ORDER BY available,upload LIMIT 16`,
        )
        .all();
      if (!jobs.length || this.stopping) return;
      const now = Date.now();
      const job = jobs.find(
        ({ upload, available }) =>
          available <= now && !this.store.busy.has(upload),
      );
      if (!job)
        return jobs[0].available > now
          ? Math.min(300000, jobs[0].available - now)
          : 2000;
      await this.store.exclusive(job.upload, () => this.run(job.upload));
    }
  }

  async run(id) {
    // A crash before commit leaves the retry deadline in the catalogue.
    // A crash after commit leaves the token and removes the job atomically.
    const job = await this.store
      .query(
        `SELECT attempts, approval FROM publication_jobs
      WHERE upload=? AND failure IS NULL AND available<=?`,
      )
      .get(id, Date.now());
    if (!job) return;
    const user = this.grants.get(job.approval);
    const attempt = job.attempts + 1;
    let failure;
    if (!user) failure = "authorization";
    else if (attempt > attemptsLimit) failure = "storage";
    else {
      this.running.add(id);
      try {
        await this.store
          .query(
            "UPDATE publication_jobs SET attempts=?, available=? WHERE upload=?",
          )
          .run(attempt, Date.now() + delay(attempt), id);
        await this.store.finalize(user, id);
        return;
      } catch (error) {
        if ([401, 403, 404].includes(error.status)) failure = "authorization";
        else if (
          error.status === 415 ||
          error.status === 409 ||
          error.code === "ENOENT"
        )
          failure = "media";
        else if (attempt >= attemptsLimit) failure = "storage";
        else {
          await this.store
            .query("UPDATE publication_jobs SET available=? WHERE upload=?")
            .run(Date.now() + delay(attempt), id);
          return;
        }
      } finally {
        this.running.delete(id);
      }
    }
    await this.store.atomic(async (query) => {
      await query("UPDATE publication_jobs SET failure=? WHERE upload=?").run(
        failure,
        id,
      );
      const owner = await query("SELECT workspace FROM uploads WHERE id=?").get(
        id,
      );
      if (owner)
        await this.store.audit(
          { workspace: owner.workspace, actor: "system" },
          "publication.failed",
          id,
          query,
        );
    });
  }
}
