import { check } from "./auth.mjs";
import { clean } from "./media.mjs";

// Extend the v1 catalogue without rewriting any original publication or
// changing the metadata against which a retried upload is checked.
export async function ensureReviews(query) {
  await query(`CREATE TABLE IF NOT EXISTS review_settings (
    upload TEXT PRIMARY KEY REFERENCES uploads(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL, settings TEXT NOT NULL
 )`).run();
  await query(`CREATE TABLE IF NOT EXISTS review_reactions (
    upload TEXT REFERENCES uploads(id) ON DELETE CASCADE,
    guest TEXT NOT NULL, reaction TEXT NOT NULL, PRIMARY KEY(upload,guest)
 )`).run();
}

export const reviewFields = "uploads.*, s.settings, s.revision";
export const reviewFrom =
  "uploads LEFT JOIN review_settings s ON s.upload=uploads.id";

export function applyReview(row) {
  if (!row) return;
  return { ...row, ...(row.settings ? JSON.parse(row.settings) : {}) };
}

export function reviewDetails(row) {
  return {
    revision: row.revision ?? 0,
    description: row.description ?? "",
    chapters: row.chapters ?? [],
    allowComments: row.allowComments ?? true,
    published: row.touched,
    locked: !!row.password,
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
  check(
    Array.isArray(chapters) && chapters.length <= 80,
    400,
    "Use up to 80 chapters.",
  );
  let previous = -1;
  const list = chapters.map((entry) => {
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
  return {
    title: clean(title, 256),
    description: description.trim(),
    download,
    allowComments,
    chapters: list,
  };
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
    await query(`INSERT INTO review_settings(upload,revision,settings) VALUES(?,?,?)
     ON CONFLICT(upload) DO UPDATE SET revision=excluded.revision, settings=excluded.settings`).run(
      row.id,
      input.revision + 1,
      JSON.stringify(settings),
    );
    await store.audit(user, "share.updated", row.id, query);
    return { ...latest, ...settings, revision: input.revision + 1 };
  });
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
