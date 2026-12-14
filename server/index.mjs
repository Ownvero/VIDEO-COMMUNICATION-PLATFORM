import {
  directory,
  embed,
  authorize,
  teamMarker,
  recordEvent,
} from "./audience.mjs";
import { subtitles } from "../src/model.ts";
import { localTranscription } from "./transcription.mjs";
import { react, decide, history, reviewDetails } from "./review.mjs";
import { downloads } from "./downloads.mjs";
import { createServer } from "node:http";
import { once } from "node:events";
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
    ".mp4": "video/mp4",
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
  if (
    path === "/" ||
    path === "/public" ||
    path === "/team" ||
    /^\/s\/[\w-]{32}\/?$/.test(path)
  )
    name = "index.html";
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
  const sendHeaders = () => {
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
    res.writeHead(req.headers.range ? 206 : 200, {
      "Content-Type": row.mime,
      "Content-Length": end - start + 1,
    });
  };
  if (req.method === "HEAD") {
    sendHeaders();
    return res.end();
  }
  if (res.destroyed) return;
  const file = store.storage.stream(row, store.path(row.id), range);
  if (!store.streams.has(row.id)) store.streams.set(row.id, new Set());
  const streams = store.streams.get(row.id);
  streams.add(file);
  const remaining = row.expiresAt - Date.now();
  const timer =
    row.expiresAt && remaining <= 0x7fffffff
      ? setTimeout(
          () => file.destroy(new Error("Link expired")),
          Math.max(0, remaining),
        )
      : null;
  const cancel = () => {
    if (!res.writableFinished) file.destroy(new Error("Viewer disconnected"));
  };
  res.once("close", cancel);
  try {
    if (row.remote) {
      // Do not commit a successful response until the first range has
      // arrived and, for encrypted media, its first GCM tag is verified.
      try {
        await once(file, "readable");
        if (!file.readableLength) throw Error("Empty range.");
      } catch {
        throw new RequestError(
          503,
          "Media storage unavailable. Retry shortly.",
        );
      }
    }
    sendHeaders();
    await pipeline(file, res);
  } finally {
    res.off("close", cancel);
    if (!file.destroyed) file.destroy();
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
  const player = /^\/embed\/([\w-]{32})$/.exec(path);
  if (read && player) return embed(req, res, await store.find(player[1]));
  if (read && !path.startsWith("/api/")) return asset(req, res, path);
  const user = auth.user(req);
  const requirePublisher = () => {
    check(user && auth.user(req), 401, "Enter the publishing key.");
    check(
      user.role === "owner" || user.role === "publisher",
      403,
      "A publishing key is required for this action.",
    );
  };
  if (
    path === "/api/transcription/models" &&
    ["GET", "POST", "DELETE"].includes(method)
  ) {
    requirePublisher();
    if (method === "POST") auth.rateLimit(req, "model-download", 12);
    return json(
      res,
      await speech.models(req, input, () => auth.user(req)),
      method === "POST" ? 202 : 200,
    );
  }
  if (
    path === "/api/transcription" &&
    (method === "GET" || method === "POST")
  ) {
    requirePublisher();
    if (method === "POST") auth.rateLimit(req, "transcription", 12);
    return json(res, await speech(req, res, bytes, () => auth.user(req)));
  }
  if (path === "/api/session") {
    if (method === "GET")
      return json(res, {
        authorized: !!user,
        teamAccess: !!store.options.keys.size,
        ...(user && user.role !== "reviewer"
          ? { backgroundPublishing: store.options.publicationWorker }
          : {}),
        ...user,
      });
    if (method === "POST") {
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
    requirePublisher();
    return json(res, await store.history(user));
  }
  async function patchUpload(target, id) {
    const offset = req.headers["upload-offset"];
    check(
      typeof offset === "string" && /^\d{1,12}$/.test(offset),
      400,
      "Expected Upload-Offset.",
    );
    const result = await target.write(
      user,
      id,
      Number(offset),
      req.headers["upload-checksum"],
      async () => {
        const chunk = await bytes(req, "application/octet-stream", CHUNK);
        requirePublisher();
        return chunk;
      },
    );
    return json(res, result);
  }
  const stage = /^\/api\/staging(?:\/([\w-]{32})(?:\/(seal|publish))?)?$/.exec(
    path,
  );
  function requireRecordingAccount() {
    check(
      req.headers["staging-owner"] === user.workspace + "/" + user.actor,
      403,
      "Recording account changed. Sign in to the original account.",
    );
  }
  if (stage) {
    requirePublisher();
    requireRecordingAccount();
    const [, id, action] = stage;
    if (method === "POST") {
      if (!id || action === "publish") auth.rateLimit(req, "create", 60);
      const body = await input(
        req,
        action === "publish" ? 2 * 1024 * 1024 : undefined,
      );
      requirePublisher();
      if (!id)
        return json(
          res,
          await store.staging.create(
            user,
            body,
            req.headers["idempotency-key"],
          ),
        );
      if (action === "seal")
        return json(
          res,
          await store.staging.seal(user, id, body, requirePublisher),
        );
      if (action === "publish")
        return json(
          res,
          await store.staging.publish(user, id, body, requirePublisher),
        );
    }
    if (id && !action) {
      if (method === "GET")
        return json(res, await store.staging.status(user, id));
      if (method === "PATCH") return patchUpload(store.staging, id);
      if (method === "DELETE")
        return json(res, await store.staging.remove(user, id));
    }
    throw new RequestError(...absent);
  }
  if (method === "POST" && path === "/api/uploads") {
    requirePublisher();
    if (req.headers["staging-owner"] !== undefined) requireRecordingAccount();
    auth.rateLimit(req, "create", 60);
    const body = await input(req, 2 * 1024 * 1024);
    requirePublisher();
    return json(
      res,
      await store.begin(user, body, req.headers["idempotency-key"]),
    );
  }
  const upload =
    /^\/api\/uploads\/([\w-]{32})(\/complete|\/publication)?$/.exec(path);
  if (upload) {
    requirePublisher();
    const [, id, finish] = upload;
    if (finish === "/publication" && method === "GET")
      return json(res, await store.jobs.status(user, id));
    if (finish === "/complete" && method === "POST") {
      if (req.headers.prefer === "respond-async") {
        const job = await store.jobs.enqueue(user, id);
        res.setHeader("Preference-Applied", "respond-async");
        res.setHeader("Location", "/api/uploads/" + id + "/publication");
        return json(res, job, job.state === "published" ? 200 : 202);
      }
      return json(res, await store.complete(user, id));
    }
    check(!finish, ...absent);
    if (method === "GET") return json(res, await store.status(user, id));
    if (method === "PATCH") return patchUpload(store, id);
    if (method === "DELETE") {
      const row = await store.owned(user, id);
      check(!row.token, 409, "Revoke the published link instead.");
      return json(res, await store.remove(user, row, "upload.cancelled"));
    }
  }
  if (method === "GET" && path === "/api/shares") {
    requirePublisher();
    return json(res, await store.list(user));
  }
  if (
    method === "GET" &&
    ["/api/library/public", "/api/library/team"].includes(path)
  )
    return json(
      res,
      await directory(store, path.split("/").at(-1), user, search),
    );
  const share =
    /^\/api\/shares\/([\w-]{32})(?:\/(media|captions|unlock|comments|reaction|decision|event)(?:\/([\w-]{32}))?)?$/.exec(
      path,
    );
  check(share, ...absent);
  const [, token, target, comment] = share;
  if (method === "GET" && target === "decision" && !comment) {
    requirePublisher();
    return json(res, await history(store, user, await store.find(token)));
  }
  if (method === "PATCH" && !target) {
    requirePublisher();
    auth.rateLimit(req, "manage", 60);
    const body = await input(req, 64 * 1024);
    requirePublisher();
    return json(
      res,
      await store.updateReview(user, await store.find(token), body),
    );
  }
  if (method === "DELETE" && !target) {
    requirePublisher();
    const row = await store.find(token);
    await store.owned(user, row.id);
    return json(res, await store.remove(user, row, "share.revoked"));
  }
  if (method === "POST" && target === "unlock" && !comment) {
    auth.rateLimit(req, "unlock", 15);
    const { password } = await input(req);
    const row = await store.find(token);
    authorize(row, auth.user(req), store.options);
    if (row.password && row.password !== teamMarker) {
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
    (target === "comments" ||
      target === "reaction" ||
      target === "decision" ||
      target === "event") &&
    (method === "PATCH" || method === "POST")
  ) {
    auth.rateLimit(
      req,
      target === "event" ? "event" : "discuss",
      target === "event" ? 300 : 60,
    );
    body = await input(req);
  }
  const row = await store.find(token);
  authorize(row, auth.user(req), store.options);
  check(
    !row.password || row.password === teamMarker || auth.unlocked(req, token),
    401,
    "This link requires a password.",
  );
  if (target === "captions" && read && !comment) {
    res.writeHead(200, { "Content-Type": "text/vtt; charset=utf-8" });
    return res.end(
      method === "HEAD" ? undefined : subtitles(JSON.parse(row.cues)),
    );
  }
  if (target === "event" && method === "POST" && !comment)
    return json(res, await recordEvent(store, row, body.event));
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
      requirePublisher();
      return json(res, await store.resolve(user, row, comment, body));
    }
  }
  throw new RequestError(...absent);
}

export async function start(options = config()) {
  const releases = await downloads(options.downloadDirectory);
  const store = new Store(options);
  try {
    await store.open();
    await store.sweep();
  } catch (error) {
    await store.db?.close();
    throw error;
  }
  const auth = accessControl(options);
  const speech = localTranscription(options);
  const inflight = new Set();
  let maintaining;
  const cleanup = setInterval(() => {
    if (maintaining) return;
    maintaining = store
      .sweep()
      .catch(() =>
        console.error("Storage cleanup failed. Check the data directory."),
      )
      .finally(() => {
        maintaining = undefined;
      });
  }, 3600000).unref();
  const server = createServer(
    { requestTimeout: 120000, headersTimeout: 15000 },
    async (req, res) => {
      for (const [key, value] of Object.entries(security))
        res.setHeader(key, value);
      const pending = request(req, res, auth, store, releases, speech);
      inflight.add(pending);
      try {
        await pending;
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
      } finally {
        inflight.delete(pending);
      }
    },
  );
  server.on("close", () => {
    clearInterval(cleanup);
    // HTTP close can precede a disconnected client's in-progress storage
    // commit. Retain the catalogue and volume lock until all writers finish.
    server.closedDatabase = Promise.allSettled([
      store.jobs.stop(),
      speech.close?.(),
      maintaining,
      ...inflight,
    ]).then(() => store.db.close());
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
    await speech.close?.();
    await store.db.close();
    throw error;
  }
  store.jobs.wake();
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
