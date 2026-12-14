import { ensureAudience, teamMarker, appearance } from "./audience.mjs";
import { check, digest } from "./auth.mjs";
import { clean } from "./media.mjs";

// Extend the v1 catalogue without rewriting any original publication or
// changing the metadata against which a retried upload is checked.
export async function ensureReviews(query) {
  await ensureAudience(query);
  await query(`CREATE TABLE IF NOT EXISTS review_seed (
    upload TEXT PRIMARY KEY REFERENCES uploads(id) ON DELETE CASCADE,
    fingerprint TEXT NOT NULL
  )`).run();
  await query(`CREATE TABLE IF NOT EXISTS review_archive (
    upload TEXT REFERENCES uploads(id) ON DELETE CASCADE,
    number INTEGER NOT NULL, record TEXT NOT NULL, PRIMARY KEY(upload, number)
  )`).run();
  await query(`CREATE TABLE IF NOT EXISTS review_marks (
    entry TEXT PRIMARY KEY REFERENCES comments(id) ON DELETE CASCADE,
    mark TEXT NOT NULL
  )`).run();
  await query(`CREATE TABLE IF NOT EXISTS review_settings (
    upload TEXT PRIMARY KEY REFERENCES uploads(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL, settings TEXT NOT NULL
 )`).run();
  await query(`CREATE TABLE IF NOT EXISTS review_reactions (
    upload TEXT REFERENCES uploads(id) ON DELETE CASCADE,
    guest TEXT NOT NULL, reaction TEXT NOT NULL, PRIMARY KEY(upload,guest)
 )`).run();
}

export const reviewFields = "uploads.*, s.settings, s.revision, d.audience";
export const reviewFrom =
  "uploads LEFT JOIN review_settings s ON s.upload=uploads.id LEFT JOIN share_directory d ON d.upload=uploads.id";

export function applyReview(row) {
  if (!row) return;
  return { ...row, ...(row.settings ? JSON.parse(row.settings) : {}) };
}

export function reviewDetails(row) {
  return {
    revision: row.revision ?? 0,
    description: row.description ?? "",
    chapters: row.chapters ?? [],
    decision: row.decision ?? null,
    allowComments: row.allowComments ?? true,
    published: row.touched,
    locked: !!row.password && row.password !== teamMarker,
    audience: row.audience ?? "unlisted",
    brand: row.brand ?? "",
    action: row.action ?? null,
    audioOnly: row.mime.startsWith("audio/"),
  };
}

function validate(input, duration) {
  const { title, description, download, allowComments, chapters, revision } =
    input;
  check(Number.isSafeInteger(revision) && revision >= 0);
  check(
    typeof description === "string" &&
      description.length <= 1500 &&
      !description.includes("\0"),
  );
  check(typeof download === "boolean" && typeof allowComments === "boolean");
  return {
    title: clean(title, 256),
    description: description.trim(),
    download,
    allowComments,
    chapters: chapterList(chapters, duration),
  };
}

function chapterList(chapters, duration) {
  check(
    Array.isArray(chapters) && chapters.length <= 80,
    400,
    "Use up to 80 chapters.",
  );
  let previous = -1;
  return chapters.map((entry) => {
    check(
      entry &&
        Number.isFinite(entry.time) &&
        entry.time >= 0 &&
        entry.time < duration &&
        entry.time > previous,
      400,
      "Chapter times must increase and stay inside the video.",
    );
    previous = entry.time;
    return { time: entry.time, title: clean(entry.title, 120) };
  });
}

// Never keep private local chapter details or add them to a public link.
// The fingerprint belongs to the initial upload, independent of later edits.
export function seedReview(body, duration) {
  const chapters = chapterList(
    body.chapters === undefined ? [] : body.chapters,
    duration,
  );
  const prompt =
    body.requestReview == null ? null : clean(body.requestReview, 300);
  const audience = body.audience ?? "unlisted";
  if (!chapters.length && !prompt && audience === "unlisted") return null;
  // Preserve the existing v1 fingerprint for unlisted upload retries.
  const metadata = {
    chapters,
    prompt,
    ...(audience === "unlisted" ? {} : { audience }),
  };
  return {
    ...metadata,
    fingerprint: digest(JSON.stringify(metadata)),
  };
}

function opened(prompt, number) {
  return {
    number,
    prompt: clean(prompt, 300),
    state: "open",
    requested: Date.now(),
  };
}

export async function initializeReview(query, id, seed) {
  if (!seed) return;
  if (seed.audience)
    await query("INSERT INTO share_directory(upload,audience) VALUES(?,?)").run(
      id,
      seed.audience,
    );
  const settings = { chapters: seed.chapters };
  if (seed.prompt) settings.decision = opened(seed.prompt, 1);
  await query("INSERT INTO review_seed(upload,fingerprint) VALUES(?,?)").run(
    id,
    seed.fingerprint,
  );
  await query(
    "INSERT INTO review_settings(upload,revision,settings) VALUES(?,0,?)",
  ).run(id, JSON.stringify(settings));
}

export function checkMark(value, parent, audio) {
  if (value == null) return;
  check(
    !parent &&
      !audio &&
      Number.isFinite(value.x) &&
      value.x >= 0 &&
      value.x <= 1 &&
      Number.isFinite(value.y) &&
      value.y >= 0 &&
      value.y <= 1,
    400,
    "Pin a point inside a video on a new thread.",
  );
  return { x: value.x, y: value.y };
}

async function current(query, id) {
  const row = await query(`SELECT ${reviewFields} FROM ${reviewFrom}
   WHERE uploads.id=? AND token IS NOT NULL AND ("expiresAt" IS NULL OR "expiresAt">?)`).get(
    id,
    Date.now(),
  );
  check(row, 404, "Link no longer available.");
  return applyReview(row);
}

export async function editReview(store, user, row, input) {
  await store.owned(user, row.id);
  const settings = validate(input, row.duration);
  return store.atomic(async (query) => {
    const latest = await current(query, row.id);
    check(
      (latest.revision ?? 0) === input.revision,
      409,
      "This link was edited elsewhere. Refresh before saving.",
    );
    check(
      input.audience === undefined ||
        input.audience === (latest.audience ?? "unlisted"),
      400,
      "Revoke and republish to change audiences.",
    );
    Object.assign(
      settings,
      appearance({
        brand: input.brand === undefined ? latest.brand : input.brand,
        action: input.action === undefined ? latest.action : input.action,
      }),
    );
    const decision = latest.decision;
    if (input.requestReview === undefined) {
      // v0.2 clients can keep editing unrelated metadata during a request.
      if (decision) settings.decision = decision;
    } else if (input.requestReview === null) {
      check(decision?.state === "open", 409, "There is no open review.");
      settings.decision = {
        ...decision,
        state: "cancelled",
        closed: Date.now(),
      };
      await store.audit(user, "review.cancelled", row.id, query);
    } else {
      check(
        decision?.state !== "open",
        409,
        "Close the current review before starting another.",
      );
      const number = (decision?.number ?? 0) + 1;
      check(
        number <= 100,
        409,
        "This link has reached its limit of 100 reviews.",
      );
      settings.decision = opened(input.requestReview, number);
      if (decision)
        await query(
          "INSERT INTO review_archive(upload,number,record) VALUES(?,?,?)",
        ).run(row.id, decision.number, JSON.stringify(decision));
      await store.audit(user, "review.requested", row.id, query);
    }
    const saved =
      await query(`INSERT INTO review_settings(upload,revision,settings) VALUES(?,?,?)
     ON CONFLICT(upload) DO UPDATE SET revision=excluded.revision, settings=excluded.settings
     WHERE review_settings.revision=? RETURNING revision`).get(
        row.id,
        input.revision + 1,
        JSON.stringify(settings),
        input.revision,
      );
    check(saved, 409, "This link was edited elsewhere. Refresh before saving.");
    await store.audit(user, "share.updated", row.id, query);
    return { ...latest, ...settings, revision: input.revision + 1 };
  });
}

// One response closes a round. Competing viewers cannot replace the first
// response, and a stale tab cannot respond to a new question.
export async function decide(store, row, input) {
  const { state, time, number, revision } = input;
  check(state === "approved" || state === "changes");
  check(Number.isFinite(time) && time >= 0 && time <= row.duration);
  check(
    Number.isSafeInteger(number) &&
      number > 0 &&
      Number.isSafeInteger(revision) &&
      revision >= 0,
  );
  const author = clean(input.author, 100);
  const text = input.note === undefined ? "" : input.note;
  check(typeof text === "string" && text.length <= 2000);
  const note = state === "approved" && !text.trim() ? "" : clean(text, 2000);
  return store.atomic(async (query) => {
    const latest = await current(query, row.id);
    const open = latest.decision;
    check(
      open?.state === "open" &&
        number === open.number &&
        latest.revision === revision,
      409,
      "Review changed. Refresh to see the latest request.",
    );
    const decision = { ...open, state, author, time, note, closed: Date.now() };
    const settings = { ...JSON.parse(latest.settings), decision };
    const saved = await query(
      "UPDATE review_settings SET settings=?, revision=revision+1 WHERE upload=? AND revision=? RETURNING revision",
    ).get(JSON.stringify(settings), row.id, revision);
    check(saved, 409, "This request has already changed.");
    // This is guest feedback. Do not attribute a self-reported name to a publisher.
    return { decision, revision: saved.revision };
  });
}

export async function history(store, user, row) {
  await store.owned(user, row.id);
  const records = await store
    .query(
      "SELECT record FROM review_archive WHERE upload=? ORDER BY number DESC",
    )
    .all(row.id);
  return records.map((item) => JSON.parse(item.record));
}

export async function choice(store, row, guest) {
  if (!guest) return null;
  return (
    (
      await store
        .query(
          "SELECT reaction FROM review_reactions WHERE upload=? AND guest=?",
        )
        .get(row.id, guest)
    )?.reaction ?? null
  );
}

export async function react(store, row, guest, reaction) {
  check(
    ["helpful", "love", "idea", null].includes(reaction),
    400,
    "Choose a valid reaction.",
  );
  return store.atomic(async (query) => {
    await current(query, row.id);
    if (!reaction) {
      if (guest)
        await query(
          "DELETE FROM review_reactions WHERE upload=? AND guest=?",
        ).run(row.id, guest);
    } else {
      const { total } = await query(
        "SELECT count(*) AS total FROM review_reactions WHERE upload=? AND guest<>?",
      ).get(row.id, guest);
      check(total < 10000, 409, "Reaction limit reached.");
      await query(`INSERT INTO review_reactions(upload,guest,reaction) VALUES(?,?,?)
      ON CONFLICT(upload,guest) DO UPDATE SET reaction=excluded.reaction`).run(
        row.id,
        guest,
        reaction,
      );
    }
    return { reaction };
  });
}

// Scope every aggregate to the publisher's managed list. No viewer identifiers
// or guest names leave the database in the activity summary.
export const activityFields = `
 (SELECT plays FROM playback WHERE upload=uploads.id) AS plays,
 (SELECT finishes FROM playback WHERE upload=uploads.id) AS finishes,
 (SELECT clicks FROM playback WHERE upload=uploads.id) AS clicks,
 (SELECT count(*) FROM comments WHERE upload=uploads.id) AS discussions,
 (SELECT count(*) FROM comments WHERE upload=uploads.id AND parent IS NULL AND resolved=0) AS unresolved,
 (SELECT count(*) FROM review_reactions WHERE upload=uploads.id AND reaction='helpful') AS helpful,
 (SELECT count(*) FROM review_reactions WHERE upload=uploads.id AND reaction='idea') AS idea,
 (SELECT count(*) FROM review_reactions WHERE upload=uploads.id AND reaction='love') AS love`;

export const activity = (row) => ({
  comments: Number(row.discussions),
  open: Number(row.unresolved),
  helpful: Number(row.helpful),
  idea: Number(row.idea),
  love: Number(row.love),
});
