// Node 22 client for the same server contract used by Studio.
import { FileSource } from "../server/files.mjs";
import { createHash } from "node:crypto";
const chunkSize = 4 * 1024 * 1024;

export function identifier(id) {
  if (typeof id !== "string" || !/^[\w-]{32}$/.test(id))
    throw Error("Expected a 32-character Ownvero identifier.");
  return id;
}
const share = (token) => "shares/" + identifier(token);
const upload = (id) => "uploads/" + identifier(id);

export class Ownvero {
  #origin;
  #session;
  #grants = new Map();
  constructor(origin = "http://127.0.0.1:4173") {
    const url = new URL(origin);
    const local = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
    if (
      (url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
      (url.origin !== origin && url.origin + "/" !== origin)
    ) {
      throw Error("Specify an exact HTTPS origin or a loopback HTTP origin.");
    }
    this.#origin = url.origin;
  }

  viewerURL(token) {
    return this.#origin + "/s/" + identifier(token);
  }

  async #request(path, method = "GET", value, extra = {}) {
    const token = path.startsWith("shares/") ? path.split("/")[1] : undefined;
    const headers = { "X-Ownvero": "1", ...extra };
    const cookies = [this.#session, this.#grants.get(token)].filter(Boolean);
    if (cookies.length) headers.Cookie = cookies.join("; ");
    let body;
    if (value instanceof Blob) {
      headers["Content-Type"] = "application/octet-stream";
      body = value;
    } else if (value !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(value);
    }
    const response = await fetch(this.#origin + "/api/" + path, {
      method,
      headers,
      body,
      redirect: "error",
      signal: AbortSignal.timeout(120000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      const error = Error(
        "Ownvero request failed (HTTP " + response.status + ").",
      );
      error.status = response.status;
      throw error;
    }
    const cookie = response.headers.get("set-cookie")?.split(";")[0];
    if (
      cookie &&
      /^(?:__Host-)?ownvero=[\w-]{32}$/.test(cookie) &&
      path === "session"
    )
      this.#session = cookie;
    if (cookie && /^ownvero_view=[\w-]{32}$/.test(cookie) && token)
      this.#grants.set(token, cookie);
    return path.endsWith("/media?download=1") ? response : response.json();
  }

  session() {
    return this.#request("session");
  }
  login(key) {
    return this.#request("session", "POST", { key });
  }
  async logout() {
    try {
      if (this.#session) await this.#request("session", "DELETE");
    } finally {
      this.#session = undefined;
      this.#grants.clear();
    }
  }
  list() {
    return this.#request("shares");
  }
  get(token) {
    return this.#request(share(token));
  }
  unlock(token, password) {
    return this.#request(share(token) + "/unlock", "POST", { password });
  }
  download(token) {
    return this.#request(share(token) + "/media?download=1");
  }
  comments(token) {
    return this.#request(share(token) + "/comments");
  }
  comment(token, discussion) {
    return this.#request(share(token) + "/comments", "POST", discussion);
  }
  resolve(token, id, resolved) {
    return this.#request(
      share(token) + "/comments/" + identifier(id),
      "PATCH",
      { resolved },
    );
  }
  revoke(token) {
    return this.#request(share(token), "DELETE");
  }
  audit() {
    return this.#request("audit");
  }
  status(id) {
    return this.#request(upload(id));
  }
  cancel(id) {
    return this.#request(upload(id), "DELETE");
  }
  complete(id) {
    return this.#request(upload(id) + "/complete", "POST", {});
  }
  queuePublication(id) {
    return this.#request(
      upload(id) + "/complete",
      "POST",
      {},
      { Prefer: "respond-async" },
    );
  }
  publication(id) {
    return this.#request(upload(id) + "/publication");
  }

  // With a job name, bind the resume key to the actual bytes so a different
  // same-size file cannot append to an earlier interrupted upload.
  async stage(blob, publication, { job, onProgress, signal } = {}) {
    const file = blob instanceof FileSource;
    if (!file && !(blob instanceof Blob))
      throw Error("Expected a media Blob or local file.");
    if (blob.size > 20 * 2 ** 30) throw Error("Maximum upload size is 20 GiB.");
    const headers = {};
    if (job !== undefined) {
      if (typeof job !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(job))
        throw Error("Invalid upload job name.");
      const hash = createHash("sha256").update(String(job)).update("\0");
      for await (const part of blob.stream()) {
        signal?.throwIfAborted();
        hash.update(part);
      }
      headers["Idempotency-Key"] = hash.digest("hex");
    }
    signal?.throwIfAborted();
    const { id, offset: start } = await this.#request(
      "uploads",
      "POST",
      {
        cues: [],
        download: false,
        ...publication,
        mime: blob.type,
        size: blob.size,
      },
      headers,
    );
    const path = upload(id);
    if (!Number.isSafeInteger(start) || start < 0 || start > blob.size)
      throw Error("Invalid upload offset.");
    let offset = start;
    while (offset < blob.size) {
      signal?.throwIfAborted();
      const part = file
        ? new Blob([
            await blob.read(offset, Math.min(blob.size - offset, chunkSize)),
          ])
        : blob.slice(offset, offset + chunkSize);
      signal?.throwIfAborted();
      const checksum = createHash("sha256")
        .update(await part.bytes())
        .digest("base64");
      signal?.throwIfAborted();
      const next = await this.#request(path, "PATCH", part, {
        "Upload-Offset": String(offset),
        "Upload-Checksum": "sha256 " + checksum,
      });
      if (next.offset !== offset + part.size)
        throw Error("Unexpected upload offset.");
      offset = next.offset;
      await onProgress?.({ id, offset, size: blob.size });
    }
    return { id, offset };
  }
}
