import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";

// Whisper GGML weights published in ggerganov/whisper.cpp on Hugging Face.
// Sizes and SHA-256 digests were measured from downloaded files and match the
// LFS object IDs of this repository revision. Never add a model without both.
export const revision = "5359861c739e955e79d9a303bcbc70fb988958b1";
export const source = `https://huggingface.co/ggerganov/whisper.cpp/resolve/${revision}/`;
export const catalog = Object.freeze({
  tiny: {
    bytes: 77691713,
    sha256: "be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21",
    multilingual: true,
  },
  "tiny.en": {
    bytes: 77704715,
    sha256: "921e4cf8686fdd993dcd081a5da5b6c365bfde1162e72b08d75ac75289920b1f",
    multilingual: false,
  },
  base: {
    bytes: 147951465,
    sha256: "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe",
    multilingual: true,
  },
  "base.en": {
    bytes: 147964211,
    sha256: "a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002",
    multilingual: false,
  },
  small: {
    bytes: 487601967,
    sha256: "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b",
    multilingual: true,
  },
  "small.en": {
    bytes: 487614201,
    sha256: "c6138d6d58ecc8322097e0f987c32f1be8bb0a18532a3f88f734d1bbf9c41e5d",
    multilingual: false,
  },
});

export const modelName = /^(tiny|base|small)(\.en)?$/;
export const fileFor = (dir, name) => join(dir, "ggml-" + name + ".bin");
const known = (name, list) =>
  typeof name === "string" && modelName.test(name) && Object.hasOwn(list, name);

export async function digest(path, signal) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, { signal }))
    hash.update(chunk);
  return hash.digest("hex");
}

// A model is usable only after its bytes match the pinned digest. Remember a
// verified file by identity so later checks only re-hash a replaced or
// rewritten file. Nanosecond times, and the change time that every write and
// every utimes call moves, catch a same-size overwrite in place.
const verified = new Map();
const identityOf = (file, sha256) =>
  [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs, sha256].join(":");
export async function verifiedModel(dir, name, list = catalog) {
  if (!dir || !known(name, list)) return null;
  const path = fileFor(dir, name),
    entry = list[name];
  let file;
  try {
    file = await stat(path, { bigint: true });
  } catch {
    return null;
  }
  if (!file.isFile() || file.size !== BigInt(entry.bytes)) return null;
  const key = identityOf(file, entry.sha256);
  if (verified.get(path) === key) return path;
  if ((await digest(path)) !== entry.sha256) return null;
  verified.set(path, key);
  return path;
}

export async function listModels(dir, list = catalog) {
  const models = [];
  for (const [name, { bytes, multilingual }] of Object.entries(list))
    models.push({
      name,
      bytes,
      multilingual,
      installed: !!(await verifiedModel(dir, name, list)),
    });
  return models;
}

const loopbackHosts = ["127.0.0.1", "localhost", "[::1]"];
function permitted(url) {
  return (
    url.protocol === "https:" ||
    (url.protocol === "http:" && loopbackHosts.includes(url.hostname))
  );
}

export class ModelError extends Error {}

// Stream into a private temporary file beside the destination, hash while
// writing and rename only after the size and SHA-256 match.
export async function installModel({
  name,
  dir,
  base = source,
  list = catalog,
  signal,
  progress = () => {},
}) {
  if (!known(name, list)) throw new ModelError("Choose a listed model.");
  const entry = list[name];
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const target = fileFor(dir, name);
  if (await verifiedModel(dir, name, list)) return target;
  let url = new URL("ggml-" + name + ".bin", base);
  let response;
  for (let hop = 0; ; hop++) {
    if (!permitted(url)) throw new ModelError("Model downloads require HTTPS.");
    response = await fetch(url, {
      redirect: "manual",
      signal,
      headers: { Accept: "application/octet-stream" },
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (!location || hop >= 5)
      throw new ModelError("The model download redirected too often.");
    url = new URL(location, url);
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new ModelError(
      "The model server responded with status " + response.status + ".",
    );
  }
  const declared = response.headers.get("content-length");
  if (declared !== null && Number(declared) !== entry.bytes) {
    await response.body?.cancel();
    throw new ModelError("The model has an unexpected size. Nothing changed.");
  }
  const temporary = join(dir, ".ggml-" + name + "." + randomUUID() + ".part");
  const file = await open(temporary, "wx", 0o600);
  let closed = false;
  try {
    const hash = createHash("sha256");
    let received = 0;
    progress(0, entry.bytes);
    for await (const chunk of response.body) {
      received += chunk.length;
      if (received > entry.bytes)
        throw new ModelError(
          "The model has an unexpected size. Nothing changed.",
        );
      hash.update(chunk);
      await file.write(chunk);
      progress(received, entry.bytes);
    }
    signal?.throwIfAborted();
    if (received !== entry.bytes || hash.digest("hex") !== entry.sha256)
      throw new ModelError(
        "The downloaded model did not match its pinned SHA-256. Nothing changed.",
      );
    await file.sync();
    await file.close();
    closed = true;
    signal?.throwIfAborted();
    await rename(temporary, target);
    verified.set(
      target,
      identityOf(await stat(target, { bigint: true }), entry.sha256),
    );
    return target;
  } finally {
    if (!closed) await file.close().catch(() => {});
    await rm(temporary, { force: true });
  }
}
