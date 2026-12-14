import { check } from "./auth.mjs";
import { clean } from "./media.mjs";

// Directory membership is fixed at upload. A metadata edit can never list
// an existing bearer URL, including links published by older clients.
export async function ensureAudience(query) {
  await query(`CREATE TABLE IF NOT EXISTS share_directory (
    upload TEXT PRIMARY KEY REFERENCES uploads(id) ON DELETE CASCADE,
    audience TEXT NOT NULL CHECK (audience IN ('public','team'))
  )`).run();
  await query(`CREATE TABLE IF NOT EXISTS playback (
    upload TEXT PRIMARY KEY REFERENCES uploads(id) ON DELETE CASCADE,
    plays INTEGER DEFAULT 0, finishes INTEGER DEFAULT 0, clicks INTEGER DEFAULT 0
  )`).run();
}

export function validateAudience(body, options) {
  const { audience = "unlisted" } = body;
  check(
    ["unlisted", "public", "team"].includes(audience),
    400,
    "Unknown audience.",
  );
  check(
    audience === "unlisted" || !body.password,
    400,
    "Use an unlisted link for password protection.",
  );
  check(
    audience !== "team" || options.keys.size,
    400,
    "Configure workspace credentials before sharing privately.",
  );
}

// Use a non-scrypt password marker as an additional fail-closed guard.
// Older binaries will reject it on rollback, even if the URL is known.
export const teamMarker = "workspace-only";
export function authorize(row, user, options) {
  if (row.audience === "team" || row.password === teamMarker) {
    check(
      user && options.keys.size,
      403,
      "Sign in to your workspace to watch.",
    );
    check(user.workspace === row.workspace, 404, "Not found.");
  }
}

export function appearance(body) {
  const { brand = "", action = null } = body;
  const result = { brand: brand === "" ? "" : clean(brand, 64), action: null };
  if (action !== null) {
    const label = clean(action.label, 60);
    const target = URL.parse(clean(action.url, 2048));
    check(
      target?.protocol === "https:" &&
        !target.username &&
        !target.password &&
        target.href.length <= 2048,
      400,
      "Use an HTTPS link without credentials.",
    );
    result.action = { label, url: target.href };
  }
  return result;
}

export async function directory(store, audience, user, search) {
  if (audience === "team") {
    check(user && store.options.keys.size, 401, "Sign in to your workspace.");
  }
  const offset = Number(new URLSearchParams(search).get("offset") || 0);
  check(Number.isSafeInteger(offset) && offset >= 0);
  const rows = await store
    .query(
      `
    SELECT u.title,u.token,u.duration,u.touched,s.settings FROM uploads u
    JOIN share_directory d ON u.id=d.upload
    LEFT JOIN review_settings s ON u.id=s.upload
    WHERE d.audience=? AND (?='public' OR u.workspace=?) AND u.token IS NOT NULL
    AND (u."expiresAt" IS NULL OR u."expiresAt">?) AND (u.password IS NULL OR d.audience='team')
    ORDER BY u.touched DESC, u.id LIMIT 51 OFFSET ?`,
    )
    .all(audience, audience, user?.workspace ?? "", Date.now(), offset);
  return {
    items: rows
      .slice(0, 50)
      .map(({ title, token, duration, touched, settings }) => {
        const detail = JSON.parse(settings || "{}");
        return {
          title: detail.title ?? title,
          token,
          duration,
          published: touched,
          brand: detail.brand ?? "",
        };
      }),
    next: rows.length > 50 ? offset + 50 : null,
  };
}

export async function recordEvent(store, row, event) {
  check(
    event === "play" || event === "finish" || (event === "click" && row.action),
    400,
    "Invalid playback event.",
  );
  if (store.options.views)
    await store
      .query(
        `INSERT INTO playback(upload,plays,finishes,clicks)
      SELECT id,?,?,? FROM uploads WHERE id=? AND ("expiresAt" IS NULL OR "expiresAt">?)
      ON CONFLICT(upload) DO UPDATE SET plays=playback.plays+excluded.plays,
      finishes=playback.finishes+excluded.finishes, clicks=playback.clicks+excluded.clicks`,
      )
      .run(
        +(event === "play"),
        +(event === "finish"),
        +(event === "click"),
        row.id,
        Date.now(),
      );
  return { counted: store.options.views };
}

function escapeHtml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

// Never relax frame protections on the application shell. Only this minimal,
// script-free player can be framed, with no sign-in forms or mutation UI.
export function embed(req, res, row) {
  check(row.audience === "public" && !row.password, 404, "Not found.");
  const title = escapeHtml(row.title);
  const action = row.action
    ? `<a target="_blank" rel="noreferrer" href="${escapeHtml(row.action.url)}">${escapeHtml(row.action.label)} ↗</a>`
    : "";
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
  <style>body{margin:0;background:#151519;color:white;font:14px system-ui;display:flex;flex-direction:column;height:100dvh}
  video{width:100%;min-height:0;flex:1;background:black}footer{display:flex;justify-content:space-between;gap:1rem;padding:.6rem 1rem}
  a{color:inherit;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}a+a{color:#ffaf9f}</style>
  <video playsinline controls${row.download ? "" : ' controlslist="nodownload"'} aria-label="${title}" src="/api/shares/${row.token}/media">${JSON.parse(row.cues).length ? `<track kind="captions" label="Captions" src="/api/shares/${row.token}/captions" default>` : ""}</video>
  <footer><a target="_blank" rel="noreferrer" href="/s/${row.token}">${escapeHtml(row.brand || "Ownvero")} · ${title}</a>${action}</footer></html>`;
  res.removeHeader("X-Frame-Options");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; media-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors *",
  );
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  res.setHeader(
    "Permissions-Policy",
    "camera=(), microphone=(), display-capture=(), geolocation=()",
  );
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(req.method === "HEAD" ? undefined : html);
}
