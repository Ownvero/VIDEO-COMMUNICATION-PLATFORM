import { createHash, randomBytes, timingSafeEqual, scrypt } from "node:crypto";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";
import { S3Storage, objectKey } from "../tools/s3.mjs";

export class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export function check(condition, status = 400, message = "Invalid request.") {
  if (!condition) throw new RequestError(status, message);
}

export const randomId = () => randomBytes(24).toString("base64url");
export const digest = (value) =>
  createHash("sha256").update(value).digest("hex");
const kdf = promisify(scrypt);
let activeKDF = 0;

// scrypt parameters are versioned so existing passwords survive future upgrades.
export async function protect(password, salt = randomId()) {
  check(activeKDF < 2, 503, "Busy checking passwords. Please retry.");
  activeKDF++;
  try {
    const result = await kdf(password, salt, 32, {
      N: 131072,
      r: 8,
      p: 1,
      maxmem: 160 * 1024 * 1024,
    });
    return "s1:" + salt + ":" + result.toString("hex");
  } finally {
    activeKDF--;
  }
}
export async function verify(password, stored) {
  const [version, salt] = stored.split(":");
  check(
    version === "s1" && typeof password === "string" && password.length <= 256,
    401,
    "Invalid password.",
  );
  const attempt = await protect(password, salt);
  check(
    timingSafeEqual(Buffer.from(attempt), Buffer.from(stored)),
    401,
    "Invalid password.",
  );
}

export function config(env = process.env) {
  const port = Number(env.PORT ?? 4173);
  const host = env.HOST || "127.0.0.1";
  const publicOrigin = env.PUBLIC_ORIGIN ? new URL(env.PUBLIC_ORIGIN) : null;
  if (
    publicOrigin &&
    (publicOrigin.protocol !== "https:" ||
      publicOrigin.origin !== env.PUBLIC_ORIGIN)
  ) {
    throw Error(
      "PUBLIC_ORIGIN must be an exact https origin without path or trailing slash.",
    );
  }
  if (!publicOrigin && !["localhost", "127.0.0.1", "::1"].includes(host)) {
    throw Error(
      "Set PUBLIC_ORIGIN and publishing keys before listening externally.",
    );
  }
  const keys = new Map();
  const file = env.WORKSPACES_FILE;
  if (file && env.PUBLISH_KEY)
    throw Error("Choose WORKSPACES_FILE or PUBLISH_KEY.");
  let entries;
  if (file) {
    try {
      entries = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      throw Error("Cannot read workspace credentials JSON.");
    }
    if (!Array.isArray(entries))
      throw Error("Expected a workspace credentials array.");
  }
  if (env.POSTGRES_URL_FILE && env.POSTGRES_URL)
    throw Error("Choose one PostgreSQL credential source.");
  const postgres = env.POSTGRES_URL_FILE
    ? readFileSync(env.POSTGRES_URL_FILE, "utf8").trim()
    : env.POSTGRES_URL;
  if (postgres !== undefined && !postgres.trim())
    throw Error("Empty PostgreSQL credential.");
  const credentials = file
    ? entries
    : env.PUBLISH_KEY
      ? [
          {
            workspace: "default",
            actor: "owner",
            role: "owner",
            key: env.PUBLISH_KEY,
          },
        ]
      : [];
  const validName = (x) =>
    typeof x === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(x);
  for (const { workspace, actor, role, key } of credentials) {
    if (
      !validName(workspace) ||
      !validName(actor) ||
      !["owner", "publisher"].includes(role) ||
      typeof key !== "string" ||
      key.trim().length < 32 ||
      keys.has(digest(key))
    ) {
      throw Error(
        "Check workspace names, actors, roles and unique publishing keys of at least 32 characters.",
      );
    }
    keys.set(digest(key), { workspace, actor, role });
  }
  if ((publicOrigin || file) && !keys.size)
    throw Error("Publishing keys required.");
  const objectStore = mediaStorage(env);
  const quota = Number(env.QUOTA_BYTES || 50 * 2 ** 30);
  const reserve = Number(env.RESERVE_BYTES || 128 * 2 ** 20);
  const retention = Number(env.RETENTION_DAYS || 0);
  if (
    ![port, quota, reserve, retention].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) ||
    port > 65535 ||
    !quota ||
    retention > 36500
  )
    throw Error("Invalid port, storage limits or retention.");
  return {
    port,
    host,
    publicOrigin,
    keys,
    quota,
    reserve,
    retention,
    postgres,
    objectStore,
    downloadDirectory: env.OWNVERO_DOWNLOAD_DIR,
    data: env.DATA_DIR || "data",
    views: env.COUNT_VIEWS !== "0",
  };
}

// Optional S3-compatible storage for published media. Credentials stay in
// the S3Storage private fields so configuration objects can be inspected.
function mediaStorage(env) {
  const names = Object.keys(env).filter((k) => k.startsWith("MEDIA_S3_"));
  const kind = env.MEDIA_STORAGE || "filesystem";
  if (!["filesystem", "s3"].includes(kind))
    throw Error("MEDIA_STORAGE must be filesystem or s3.");
  if (kind === "filesystem") {
    if (names.length) throw Error("Set MEDIA_STORAGE=s3 to use MEDIA_S3_*.");
    return null;
  }
  if (env.MEDIA_S3_SECRET_KEY_FILE && env.MEDIA_S3_SECRET_KEY)
    throw Error("Choose one media storage secret source.");
  let secretKey = env.MEDIA_S3_SECRET_KEY;
  if (env.MEDIA_S3_SECRET_KEY_FILE) {
    try {
      secretKey = readFileSync(env.MEDIA_S3_SECRET_KEY_FILE, "utf8").trim();
    } catch {
      throw Error("Cannot read MEDIA_S3_SECRET_KEY_FILE.");
    }
  }
  const prefix = env.MEDIA_S3_PREFIX || "ownvero/media";
  try {
    objectKey(prefix);
  } catch {
    throw Error("MEDIA_S3_PREFIX accepts letters, digits, _ - and /.");
  }
  if (prefix.length > 512) throw Error("MEDIA_S3_PREFIX is too long.");
  try {
    return {
      prefix,
      storage: new S3Storage({
        endpoint: env.MEDIA_S3_ENDPOINT,
        bucket: env.MEDIA_S3_BUCKET,
        region: env.MEDIA_S3_REGION || undefined,
        accessKey: env.MEDIA_S3_ACCESS_KEY,
        secretKey,
        sessionToken: env.MEDIA_S3_SESSION_TOKEN || undefined,
      }),
    };
  } catch (error) {
    // S3Storage messages are fixed text and never include supplied values.
    throw Error("Check MEDIA_S3 settings. " + error.message);
  }
}

function cookieValue(req, key) {
  for (const part of req.headers.cookie?.split(";") || []) {
    const [name, value] = part.trim().split("=");
    if (key === name && value) return value;
  }
}

// A restart invalidates grants. Store only digests in bounded, expiring tables.
export function accessControl(options) {
  const sessions = new Map();
  const attempts = new Map();
  const secure = !!options.publicOrigin;
  const publisher = secure ? "__Host-ownvero" : "ownvero";
  const viewer = "ownvero_view";
  function rateLimit(req, operation, max) {
    const key = operation + ":" + req.socket.remoteAddress;
    const now = Date.now();
    const bucket = attempts.get(key);
    if (!bucket || bucket.until <= now) {
      if (attempts.size >= 10000) attempts.delete(attempts.keys().next().value);
      attempts.set(key, { until: now + 60000, count: 1 });
      return;
    }
    check(
      ++bucket.count <= max,
      429,
      "Too many attempts. Please wait a minute.",
    );
  }
  function get(req, name) {
    const key = cookieValue(req, name);
    if (!key) return;
    const entry = sessions.get(digest(key));
    if (entry?.until > Date.now()) return entry;
  }
  function issue(res, entry) {
    const token = randomId();
    const ttl = entry ? 43200 : 0;
    if (entry) {
      if (sessions.size >= 20000) sessions.delete(sessions.keys().next().value);
      sessions.set(digest(token), { ...entry, until: Date.now() + ttl * 1000 });
    }
    const name = entry?.share ? viewer : publisher;
    const path = entry?.share ? "/api/shares/" + entry.share : "/";
    res.setHeader(
      "Set-Cookie",
      name +
        "=" +
        token +
        "; HttpOnly; Path=" +
        path +
        "; SameSite=Strict; Max-Age=" +
        ttl +
        (secure ? "; Secure" : ""),
    );
  }
  return {
    rateLimit,
    validate(req) {
      const host = req.headers.host;
      const origin = options.publicOrigin;
      if (origin) {
        check(host === origin.host, 403, "Unexpected host.");
      } else {
        const localPort = req.socket.localPort;
        check(
          ["localhost", "127.0.0.1", "[::1]"].some(
            (h) => host === h + (localPort === 80 ? "" : ":" + localPort),
          ),
          403,
          "Unexpected host.",
        );
        check(
          !Object.keys(req.headers).some(
            (h) => h === "forwarded" || h.startsWith("x-forwarded-"),
          ),
          403,
          "Proxy disabled.",
        );
      }
      const read = req.method === "GET" || req.method === "HEAD";
      const expected = origin?.origin || "http://" + host;
      check(
        !req.headers.origin || req.headers.origin === expected,
        403,
        "Unexpected origin.",
      );
      if (!read)
        check(
          req.headers["x-ownvero"] === "1",
          403,
          "Missing X-Ownvero header.",
        );
      if (req.url.startsWith("/api/") && req.headers["sec-fetch-site"]) {
        check(
          ["none", "same-origin"].includes(req.headers["sec-fetch-site"]),
          403,
          "Cross-site access denied.",
        );
      }
    },
    user(req) {
      if (!options.keys.size)
        return { workspace: "local", actor: "local", role: "owner" };
      return get(req, publisher)?.user;
    },
    login(req, res, key) {
      const user = typeof key === "string" && options.keys.get(digest(key));
      check(user, 401, "Invalid publishing key.");
      issue(res, { user });
      return user;
    },
    logout(req, res) {
      sessions.delete(digest(cookieValue(req, publisher) || ""));
      issue(res, null);
    },
    guest(req, res, share, create = false) {
      let id = cookieValue(req, "ownvero_reaction");
      if (!id || !/^[a-zA-Z0-9_-]{32}$/.test(id)) {
        if (!create) return null;
        id = randomId();
        res.setHeader(
          "Set-Cookie",
          "ownvero_reaction=" +
            id +
            "; HttpOnly; Path=/api/shares/" +
            share +
            "; SameSite=Strict; Max-Age=2592000" +
            (secure ? "; Secure" : ""),
        );
      }
      return digest(share + ":" + id);
    },
    unlock(res, share) {
      issue(res, { share });
    },
    unlocked(req, share) {
      return get(req, viewer)?.share === share;
    },
  };
}
