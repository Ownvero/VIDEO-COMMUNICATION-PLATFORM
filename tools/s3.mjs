// Path-style S3 transport for snapshot objects and optional live media.
// Only the operator may configure an origin. Do not expose it as user input.
import { createHash, createHmac } from "node:crypto";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const sign = (key, data) => createHmac("sha256", key).update(data).digest();
const maxBytes = 16 * 1024 * 1024 + 28;
// RFC 3986 unreserved characters stay literal in SigV4 canonical queries.
const encode = (value) =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
  );
const xmlEscape = (value) =>
  value.replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[c],
  );
const field = (xml, name) => {
  const found = new RegExp("<" + name + ">([^<]*)</" + name + ">").exec(xml);
  return found?.[1]
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
};

export class S3Error extends Error {
  constructor(method, status) {
    super(
      status
        ? "S3 " +
            method +
            " failed (HTTP " +
            status +
            "). Check credentials, endpoint, clock and object access."
        : "S3 " + method + " failed to connect. Check the endpoint.",
    );
    this.status = status;
  }
}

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

  // Sign one path-style request with SigV4. Callers choose the accepted
  // statuses. Errors name the method and status only, never the headers.
  async #request(
    method,
    key,
    {
      body,
      query = {},
      headers: extra = {},
      expect = [200],
      signal,
      stream = false,
    } = {},
  ) {
    const path =
      "/" + this.#bucket + (key === null ? "" : "/" + objectKey(key));
    const date = new Date().toISOString().replace(/[-:]|\.\d+/g, "");
    const ymd = date.slice(0, 8);
    const digest = hash(body ?? "");
    const headers = {
      host: this.#endpoint.host,
      "x-amz-content-sha256": digest,
      "x-amz-date": date,
      ...extra,
    };
    if (this.#session) headers["x-amz-security-token"] = this.#session;
    const search = Object.keys(query)
      .sort()
      .map((k) => encode(k) + "=" + encode(String(query[k])))
      .join("&");
    const names = Object.keys(headers).sort();
    const signed = names.join(";");
    const canonical = [
      method,
      path,
      search,
      names.map((k) => k + ":" + String(headers[k]).trim() + "\n").join(""),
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
    // Bounded requests keep the original 120-second total limit. A media
    // stream is only limited until headers arrive, then follows the viewer.
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), 120000);
    let response;
    try {
      response = await fetch(
        this.#endpoint.origin + path + (search ? "?" + search : ""),
        {
          method,
          headers,
          body,
          redirect: "error",
          signal: signal
            ? AbortSignal.any([signal, timeout.signal])
            : timeout.signal,
        },
      );
    } catch {
      clearTimeout(timer);
      throw new S3Error(method, 0);
    }
    if (stream) clearTimeout(timer);
    else response.finished = () => clearTimeout(timer);
    if (!expect.includes(response.status)) {
      clearTimeout(timer);
      await response.body?.cancel().catch(() => {});
      throw new S3Error(method, response.status);
    }
    return response;
  }

  async #text(response) {
    try {
      return await response.text();
    } finally {
      response.finished?.();
    }
  }

  async put(key, bytes) {
    if (!Buffer.isBuffer(bytes) || bytes.length > maxBytes)
      throw Error("Invalid S3 object.");
    const response = await this.#request("PUT", key, {
      body: bytes,
      headers: {
        "content-type": "application/octet-stream",
        "if-none-match": "*",
      },
    });
    await this.#text(response);
  }

  async get(key) {
    const response = await this.#request("GET", key);
    const chunks = [];
    let total = 0;
    try {
      for await (const part of response.body) {
        total += part.length;
        if (total > maxBytes) throw Error("Oversized S3 object.");
        chunks.push(part);
      }
    } finally {
      response.finished?.();
    }
    return Buffer.concat(chunks, total);
  }

  // Live media objects. A retried write replaces the same private object.
  async replace(key, bytes) {
    if (!Buffer.isBuffer(bytes) || bytes.length > maxBytes)
      throw Error("Invalid S3 object.");
    await this.#text(
      await this.#request("PUT", key, {
        body: bytes,
        headers: { "content-type": "application/octet-stream" },
      }),
    );
  }

  async createMultipart(key) {
    const xml = await this.#text(
      await this.#request("POST", key, {
        query: { uploads: "" },
        headers: { "content-type": "application/octet-stream" },
      }),
    );
    const id = field(xml, "UploadId");
    if (!id || id.length > 1024) throw new S3Error("POST", 200);
    return id;
  }

  async uploadPart(key, uploadId, number, bytes) {
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > maxBytes)
      throw Error("Invalid S3 part.");
    const response = await this.#request("PUT", key, {
      body: bytes,
      query: { partNumber: number, uploadId },
    });
    await this.#text(response);
    const etag = response.headers.get("etag");
    if (!etag || etag.length > 256) throw new S3Error("PUT", 200);
    return etag;
  }

  // Returns false when the upload no longer exists, for example because an
  // earlier attempt completed it before its response was lost.
  async completeMultipart(key, uploadId, parts) {
    const body = Buffer.from(
      "<CompleteMultipartUpload>" +
        parts
          .map(
            ({ number, etag }) =>
              "<Part><PartNumber>" +
              number +
              "</PartNumber><ETag>" +
              xmlEscape(etag) +
              "</ETag></Part>",
          )
          .join("") +
        "</CompleteMultipartUpload>",
    );
    const response = await this.#request("POST", key, {
      body,
      query: { uploadId },
      headers: { "content-type": "application/xml" },
      expect: [200, 404],
    });
    const xml = await this.#text(response);
    if (response.status === 404) return false;
    // A 200 response can still carry an error document.
    if (!xml.includes("<CompleteMultipartUploadResult"))
      throw new S3Error("POST", 200);
    return true;
  }

  async abortMultipart(key, uploadId) {
    await this.#text(
      await this.#request("DELETE", key, {
        query: { uploadId },
        expect: [200, 204, 404],
      }),
    );
  }

  /** Object size in bytes, or null when absent. */
  async size(key) {
    const response = await this.#request("HEAD", key, { expect: [200, 404] });
    await this.#text(response);
    if (response.status === 404) return null;
    const length = Number(response.headers.get("content-length"));
    if (!Number.isSafeInteger(length) || length < 0)
      throw new S3Error("HEAD", 200);
    return length;
  }

  async remove(key) {
    await this.#text(
      await this.#request("DELETE", key, { expect: [200, 204, 404] }),
    );
  }

  /** A checked byte range as a web stream. Abort the signal to release it. */
  async range(key, start, end, signal) {
    const response = await this.#request("GET", key, {
      headers: { range: "bytes=" + start + "-" + end },
      expect: [200, 206],
      signal,
      stream: true,
    });
    const length = Number(response.headers.get("content-length"));
    const exact =
      response.status === 206
        ? new RegExp("^bytes " + start + "-" + end + "/\\d+$").test(
            response.headers.get("content-range") ?? "",
          )
        : start === 0;
    if (!exact || length !== end - start + 1) {
      await response.body?.cancel().catch(() => {});
      throw new S3Error("GET", response.status);
    }
    return response.body;
  }

  /** Test helper for disposable local servers. */
  async createBucket() {
    await this.#text(await this.#request("PUT", null));
  }
}
