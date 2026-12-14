// Path-style S3 transport for immutable snapshot and published media objects.
// Only the operator may configure an origin. Do not expose it as user input.
import { createHash, createHmac } from "node:crypto";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const sign = (key, data) => createHmac("sha256", key).update(data).digest();
const maxBytes = 16 * 1024 * 1024 + 28;

export function objectKey(key) {
  if (
    typeof key !== "string" ||
    key.length > 1024 ||
    !key.split("/").every((p) => /^[a-zA-Z0-9_-]+$/.test(p))
  )
    throw Error("Invalid storage key.");
  return key;
}

export class S3Storage {
  #endpoint;
  #bucket;
  #region;
  #access;
  #secret;
  #session;

  constructor({
    endpoint,
    bucket,
    region = "us-east-1",
    accessKey,
    secretKey,
    sessionToken,
  }) {
    const url = new URL(endpoint);
    if (
      url.origin !== endpoint ||
      !(
        url.protocol === "https:" ||
        (url.protocol === "http:" &&
          ["127.0.0.1", "[::1]"].includes(url.hostname))
      )
    )
      throw Error(
        "Use an exact HTTPS endpoint origin, or numeric loopback HTTP for local tests.",
      );
    if (
      typeof bucket !== "string" ||
      !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket) ||
      typeof region !== "string" ||
      !/^[a-z0-9-]{1,64}$/.test(region)
    )
      throw Error("Invalid bucket or region.");
    if (
      typeof accessKey !== "string" ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(accessKey) ||
      typeof secretKey !== "string" ||
      !secretKey ||
      (sessionToken !== undefined && !/^[\x21-\x7e]+$/.test(sessionToken))
    )
      throw Error("Missing or invalid S3 credentials.");
    this.#endpoint = url;
    this.#bucket = bucket;
    this.#region = region;
    this.#access = accessKey;
    this.#secret = secretKey;
    this.#session = sessionToken;
  }

  async #request(key, method, { body, range, signal, etag } = {}) {
    const path = "/" + this.#bucket + "/" + objectKey(key);
    const date = new Date().toISOString().replace(/[-:]|\.\d+/g, "");
    const ymd = date.slice(0, 8);
    const digest = hash(body ?? "");
    const headers = {
      host: this.#endpoint.host,
      "x-amz-content-sha256": digest,
      "x-amz-date": date,
    };
    if (this.#session) headers["x-amz-security-token"] = this.#session;
    if (range) headers.range = range;
    if (etag) headers["if-match"] = etag;
    if (body) {
      headers["content-type"] = "application/octet-stream";
      headers["if-none-match"] = "*";
    }
    const names = Object.keys(headers).sort();
    const signed = names.join(";");
    const canonical = [
      method,
      path,
      "",
      names.map((k) => k + ":" + headers[k] + "\n").join(""),
      signed,
      digest,
    ].join("\n");
    const scope = [ymd, this.#region, "s3", "aws4_request"];
    const signingKey = scope.reduce(
      (prev, field) => sign(prev, field),
      "AWS4" + this.#secret,
    );
    const credential = scope.join("/");
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      date,
      credential,
      hash(canonical),
    ].join("\n");
    const signature = sign(signingKey, stringToSign).toString("hex");
    headers.authorization =
      "AWS4-HMAC-SHA256 Credential=" +
      this.#access +
      "/" +
      credential +
      ", SignedHeaders=" +
      signed +
      ", Signature=" +
      signature;
    const response = await fetch(this.#endpoint.origin + path, {
      method,
      headers,
      body,
      redirect: "error",
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(120000)])
        : AbortSignal.timeout(120000),
    });
    if (
      response.status !== (range ? 206 : 200) &&
      !(method === "DELETE" && response.status === 204)
    ) {
      await response.body?.cancel();
      const error = Error(
        "S3 " +
          method +
          " failed (HTTP " +
          response.status +
          "). Check credentials, endpoint, clock and object access.",
      );
      error.s3Status = response.status;
      throw error;
    }
    return response;
  }

  async put(key, bytes) {
    if (!Buffer.isBuffer(bytes) || bytes.length > maxBytes)
      throw Error("Invalid S3 object.");
    const response = await this.#request(key, "PUT", { body: bytes });
    await response.body?.cancel();
  }

  async remove(key) {
    const response = await this.#request(key, "DELETE");
    await response.body?.cancel();
  }

  // A server ignoring Range must not shift bytes or turn a small seek into a
  // full-object download. Sign the range and verify the exact returned interval.
  async *read(key, start, end, size, signal, etag) {
    if (
      ![start, end, size].every(Number.isSafeInteger) ||
      start < 0 ||
      start > end ||
      end >= size ||
      end - start + 1 > maxBytes ||
      size > (etag ? 20 * 2 ** 30 : maxBytes) ||
      (etag !== undefined && !/^"[a-zA-Z0-9._-]{1,256}"$/.test(etag))
    )
      throw Error("Invalid S3 byte range.");
    const response = await this.#request(key, "GET", {
      range: "bytes=" + start + "-" + end,
      etag,
      signal,
    });
    let remaining = end - start + 1;
    if (
      (etag && response.headers.get("etag") !== etag) ||
      response.headers.get("content-range") !==
        "bytes " + start + "-" + end + "/" + size ||
      Number(response.headers.get("content-length")) !== remaining ||
      response.headers.has("content-encoding")
    ) {
      await response.body?.cancel();
      throw Error("Incorrect S3 byte range.");
    }
    for await (const part of response.body) {
      remaining -= part.length;
      if (remaining < 0) throw Error("Oversized S3 range.");
      yield part;
    }
    if (remaining !== 0) throw Error("Truncated S3 range.");
  }

  // Import large single-object recordings via version-pinned, bounded reads.
  // ETags are opaque version identifiers, never interpreted as file hashes.
  async version(key, size) {
    const response = await this.#request(key, "HEAD");
    const etag = response.headers.get("etag");
    if (
      !etag ||
      !/^"[a-zA-Z0-9._-]{1,256}"$/.test(etag) ||
      Number(response.headers.get("content-length")) !== size ||
      response.headers.has("content-encoding")
    )
      throw Error("Legacy media is missing a strong ETag or changed size.");
    return etag;
  }

  async get(key) {
    const response = await this.#request(key, "GET");
    const chunks = [];
    let total = 0;
    for await (const part of response.body) {
      total += part.length;
      if (total > maxBytes) throw Error("Oversized S3 object.");
      chunks.push(part);
    }
    return Buffer.concat(chunks, total);
  }
}
