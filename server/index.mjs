import { localTranscription } from "./transcription.mjs";
import { react, decide, history, reviewDetails } from "./review.mjs";
import { downloads } from "./downloads.mjs";
import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { accessControl, check, config, RequestError, verify } from "./auth.mjs";
import { CHUNK, rangeFor } from "./media.mjs";
import { Store } from "./store.mjs";

const staticRoot = fileURLToPath(new URL("../dist/", import.meta.url));
const staticTypes = new Map(
  Object.entries({
    ".html": "text/html; charset=utf-8",
    ".css": "text/css",
    ".js": "text/javascript",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".webm": "video/webm",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".webmanifest": "application/manifest+json",
    ".wasm": "application/wasm",
  }),
);
const security = {
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; img-src 'self' data: blob:; connect-src 'self' blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy":
    "camera=(self), microphone=(self), display-capture=(self), geolocation=()",
  "Cache-Control": "private, no-store",
};
const absent = [404, "Not found."];
const json = (res, value, status = 200) => {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
};

async function bytes(req, type, limit) {
  check(
    req.headers["content-type"]?.split(";")[0].trim().toLowerCase() === type,
    415,
    "Expected " + type + ".",
  );
  check(
    !(Number(req.headers["content-length"]) > limit),
    413,
    "Request too large.",
  );
  const chunks = [];
  let length = 0;
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    length += part.length;
    check(length <= limit, 413, "Request too large.");
    chunks.push(part);
  }
  return Buffer.concat(chunks);
}

async function input(req, limit = 32 * 1024) {
  const body = await bytes(req, "application/json", limit);
  let value;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    throw new RequestError(400, "Invalid JSON.");
  }
  check(value && typeof value === "object" && !Array.isArray(value));
  return value;
}

async function asset(req, res, path) {
  let name = path.slice(1);
  if (path === "/" || /^\/s\/[\w-]{32}\/?$/.test(path)) name = "index.html";
  const type = staticTypes.get(extname(name));
  check(type && /^[a-zA-Z0-9_-][\w.-]*$/.test(name), ...absent);
  const file = resolve(staticRoot, name);
  const info = await stat(file);
  check(info.isFile(), ...absent);
  res.writeHead(200, {
    "Content-Type": type,
    "Content-Length": info.size,
    "Cache-Control": "no-cache",
  });
  if (req.method === "HEAD") return res.end();
  await pipeline(createReadStream(file), res);
}

async function media(req, res, store, row, download) {
  check(!download || row.download, 403, "Downloads disabled.");
  const range = rangeFor(req.headers.range, row.size);
  res.setHeader("Accept-Ranges", "bytes");
  if (!range) {
    res.setHeader("Content-Range", "bytes */" + row.size);
    throw new RequestError(416, "Invalid byte range.");
  }
  const { start, end } = range;
  if (req.headers.range)
    res.setHeader(
      "Content-Range",
      "bytes " + start + "-" + end + "/" + row.size,
    );
  if (download)
    res.setHeader(
      "Content-Disposition",
      'attachment; filename="ownvero.' + row.mime.split("/")[1] + '"',
    );
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; sandbox; frame-ancestors 'none'",
  );
  const head = () =>
    res.writeHead(req.headers.range ? 206 : 200, {
      "Content-Type": row.mime,
      "Content-Length": end - start + 1,
    });
  if (req.method === "HEAD") {
    head();
    return res.end();
  }
  // Open the source before sending headers so a storage outage returns 503.
  const file = await store.stream(row, start, end);
  if (!store.streams.has(row.id)) store.streams.set(row.id, new Set());
  const streams = store.streams.get(row.id);
  streams.add(file);
  // A revocation may have committed while an object request was opening.
  // Once registered, a later revocation destroys this stream.
  if (!(await store.query("SELECT 1 FROM uploads WHERE id=?").get(row.id))) {
    streams.delete(file);
    if (!streams.size) store.streams.delete(row.id);
    file.destroy();
    throw new RequestError(...absent);
  }
  head();
  const remaining = row.expiresAt - Date.now();
  const timer =
    row.expiresAt && remaining <= 0x7fffffff
      ? setTimeout(
          () => file.destroy(new Error("Link expired")),
          Math.max(0, remaining),
        )
      : null;
  try {
    await pipeline(file, res);
  } finally {
    clearTimeout(timer);
    streams.delete(file);
    if (!streams.size) store.streams.delete(row.id);
  }
}

async function request(req, res, auth, store, releases, speech) {
  const method = req.method;
  const read = method === "GET" || method === "HEAD";
  auth.validate(req);
  check(/^\/(?!\/)/.test(req.url));
  const [path, search] = req.url.split("?");
  if (read && path === "/healthz") {
    await store.query("SELECT 1 FROM uploads LIMIT 1").get();
    return json(res, { ok: true });
  }
  if (read && path.startsWith("/downloads/")) {
    const name = path.slice(11),
      file = releases.get(name);
    check(file, ...absent);
    res.writeHead(200, {
      "Content-Type": file.type,
      "Content-Length": file.bytes.length,
      "Content-Disposition": 'attachment; filename="' + name + '"',
    });
    return res.end(method === "HEAD" ? undefined : file.bytes);
  }
  if (read && !path.startsWith("/api/")) return asset(req, res, path);
  const user = auth.user(req);
  const requireUser = () => check(user, 401, "Enter the publishing key.");
  if (
    path === "/api/transcription" &&
    (method === "GET" || method === "POST")
  ) {
    requireUser();
    if (method === "POST") auth.rateLimit(req, "transcription", 12);
    return json(res, await speech(req, res, bytes, () => auth.user(req)));
  }
  if (
    path === "/api/transcription/models" &&
    ["GET", "POST", "DELETE"].includes(method)
  ) {
    requireUser();
    if (method !== "GET") auth.rateLimit(req, "models", 30);
    const result = await speech(req, res, bytes, () => auth.user(req), input);
    return json(res, result, method === "POST" ? 202 : 200);
  }
  if (path === "/api/session") {
    if (method === "GET") return json(res, { authorized: !!user, ...user });
    if (method === "POST") {
      auth.rateLimit(req, "login", 12);
      const logged = auth.login(req, res, (await input(req)).key);
      await store.audit(logged, "session.created");
      return json(res, { authorized: true, ...logged });
    }
    if (method === "DELETE") {
      auth.logout(req, res);
      return json(res, { authorized: !!auth.user(req) });
    }
  }
  if (method === "GET" && path === "/api/audit") {
    requireUser();
    return json(res, await store.history(user));
  }
  if (method === "POST" && path === "/api/uploads") {
    requireUser();
    auth.rateLimit(req, "create", 60);
    const body = await input(req, 2 * 1024 * 1024);
    return json(
      res,
      await store.begin(user, body, req.headers["idempotency-key"]),
    );
  }
  const upload = /^\/api\/uploads\/([\w-]{32})(\/complete)?$/.exec(path);
  if (upload) {
    requireUser();
    const [, id, finish] = upload;
    if (finish && method === "POST")
      return json(res, await store.complete(user, id));
    check(!finish, ...absent);
    if (method === "GET") return json(res, await store.status(user, id));
    if (method === "PATCH") {
      const offset = req.headers["upload-offset"];
      check(
        typeof offset === "string" && /^\d{1,12}$/.test(offset),
        400,
        "Expected Upload-Offset.",
      );
      const chunk = await bytes(req, "application/octet-stream", CHUNK);
      return json(res, await store.write(user, id, Number(offset), chunk));
    }
    if (method === "DELETE") {
      const row = await store.owned(user, id);
      check(!row.token, 409, "Revoke the published link instead.");
      return json(res, await store.remove(user, row, "upload.cancelled"));
    }
  }
  if (method === "POST" && path === "/api/staging") {
    requireUser();
    auth.rateLimit(req, "create", 60);
    return json(res, await store.staging.create(user, await input(req)));
  }
  const staged = /^\/api\/staging\/([\w-]{32})(?:\/(seal|publish))?$/.exec(
    path,
  );
  if (staged) {
    requireUser();
    const [, id, action] = staged;
    if (method === "GET" && !action)
      return json(res, await store.staging.status(user, id));
    if (method === "PATCH" && !action) {
      const offset = req.headers["upload-offset"];
      check(
        typeof offset === "string" && /^\d{1,12}$/.test(offset),
        400,
        "Expected Upload-Offset.",
      );
      const chunk = await bytes(req, "application/octet-stream", CHUNK);
      return json(
        res,
        await store.staging.write(user, id, Number(offset), chunk),
      );
    }
    if (method === "DELETE" && !action)
      return json(res, await store.staging.remove(user, id));
    if (method === "POST" && action === "seal")
      return json(res, await store.staging.seal(user, id, await input(req)));
    if (method === "POST" && action === "publish") {
      auth.rateLimit(req, "create", 60);
      const body = await input(req, 2 * 1024 * 1024);
      return json(res, await store.staging.publish(user, id, body));
    }
    throw new RequestError(...absent);
  }
  if (method === "GET" && path === "/api/shares") {
    requireUser();
    return json(res, await store.list(user));
  }
  const share =
    /^\/api\/shares\/([\w-]{32})(?:\/(media|unlock|comments|reaction|decision)(?:\/([\w-]{32}))?)?$/.exec(
      path,
    );
  check(share, ...absent);
  const [, token, target, comment] = share;
  if (method === "GET" && target === "decision" && !comment) {
    requireUser();
    return json(res, await history(store, user, await store.find(token)));
  }
  if (method === "PATCH" && !target) {
    requireUser();
    auth.rateLimit(req, "manage", 60);
    const body = await input(req, 64 * 1024);
    return json(
      res,
      await store.updateReview(user, await store.find(token), body),
    );
  }
  if (method === "DELETE" && !target) {
    requireUser();
    const row = await store.find(token);
    await store.owned(user, row.id);
    return json(res, await store.remove(user, row, "share.revoked"));
  }
  if (method === "POST" && target === "unlock" && !comment) {
    auth.rateLimit(req, "unlock", 15);
    const { password } = await input(req);
    const row = await store.find(token);
    if (row.password) {
      await verify(password, row.password);
      await store.find(token);
      auth.unlock(res, token);
    }
    return json(res, { unlocked: true });
  }
  // Read the request completely before authorizing mutations. Revocations
  // and expiry can occur while a client is sending a slow request body.
  let body;
  if (
    (target === "comments" || target === "reaction" || target === "decision") &&
    (method === "PATCH" || method === "POST")
  ) {
    auth.rateLimit(req, "discuss", 60);
    body = await input(req);
  }
  const row = await store.find(token);
  check(
    !row.password || auth.unlocked(req, token),
    401,
    "This link requires a password.",
  );
  if (!target && method === "GET")
    return json(res, await store.view(row, user, auth.guest(req, res, token)));
  if (target === "decision" && !comment && method === "POST")
    return json(res, await decide(store, row, body));
  if (target === "reaction" && !comment && method === "POST") {
    return json(
      res,
      await react(
        store,
        row,
        auth.guest(req, res, token, !!body.reaction),
        body.reaction,
      ),
    );
  }
  if (target === "media" && !comment && read) {
    return media(
      req,
      res,
      store,
      row,
      new URLSearchParams(search).get("download") === "1",
    );
  }
  if (target === "comments") {
    if (method === "GET" && !comment) {
      const comments = await store.comments(row);
      if (new URLSearchParams(search).get("review") === "1") {
        return json(res, {
          comments,
          review: {
            ...reviewDetails(row),
            title: row.title,
            download: !!row.download,
          },
        });
      }
      return json(res, comments);
    }
    if (method === "POST" && !comment)
      return json(res, await store.add(row, body));
    if (method === "PATCH" && comment) {
      requireUser();
      return json(res, await store.resolve(user, row, comment, body));
    }
  }
  throw new RequestError(...absent);
}

export async function start(options = config()) {
  const releases = await downloads(options.downloadDirectory);
  const store = new Store(options);
  await store.open();
  try {
    await store.sweep();
  } catch (error) {
    await store.db.close();
    throw error;
  }
  const auth = accessControl(options);
  const speech = localTranscription(options);
  let maintaining = false;
  const cleanup = setInterval(async () => {
    if (maintaining) return;
    maintaining = true;
    try {
      await store.sweep();
    } catch {
      console.error("Storage cleanup failed. Check the data directory.");
    } finally {
      maintaining = false;
    }
  }, 3600000).unref();
  const server = createServer(
    { requestTimeout: 120000, headersTimeout: 15000 },
    async (req, res) => {
      for (const [key, value] of Object.entries(security))
        res.setHeader(key, value);
      try {
        await request(req, res, auth, store, releases, speech);
      } catch (error) {
        if (res.headersSent || res.destroyed) return res.destroy();
        if (!req.complete) req.resume();
        if (error instanceof RequestError)
          return json(res, { error: error.message }, error.status);
        if (error.code === "ENOENT")
          return json(res, { error: "Not found." }, 404);
        if (
          error.code === "ENOSPC" ||
          error.code === "EDQUOT" ||
          error.errcode === 13
        ) {
          return json(res, { error: "Storage full." }, 507);
        }
        console.error("Request failed:", error.code || error.name);
        json(res, { error: "Server error." }, 500);
      }
    },
  );
  server.on("close", () => {
    clearInterval(cleanup);
    speech.close?.();
    server.closedDatabase = store.db.close();
  });
  try {
    await new Promise((ok, fail) => {
      server.once("error", fail);
      server.listen(options.port, options.host, () => {
        server.off("error", fail);
        ok();
      });
    });
  } catch (error) {
    clearInterval(cleanup);
    await store.db.close();
    throw error;
  }
  return server;
}

if (import.meta.main) {
  process.umask(0o077);
  const options = config();
  const server = await start(options);
  console.log("Ownvero listening on", options.host, server.address().port);
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => server.close());
}
