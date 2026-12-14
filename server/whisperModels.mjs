import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  chmod,
  copyFile,
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  rm,
} from "node:fs/promises";
import { isAbsolute, join } from "node:path";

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
export function fileFor(dir, name) {
  if (!dir || !isAbsolute(dir))
    throw Error("Set OWNVERO_WHISPER_DIR to an absolute directory.");
  if (!known(name, catalog))
    throw Error("Choose a supported model: " + Object.keys(catalog).join(", "));
  return join(dir, "ggml-" + name + ".bin");
}
const known = (name, list) =>
  typeof name === "string" && modelName.test(name) && Object.hasOwn(list, name);

export async function digest(path, signal) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, {
    signal,
    highWaterMark: 1024 ** 2,
  }))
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
  if (!dir || !isAbsolute(dir) || !known(name, list)) return null;
  const path = fileFor(dir, name),
    entry = list[name];
  let file;
  try {
    file = await lstat(path, { bigint: true });
  } catch {
    return null;
  }
  if (!file.isFile() || file.size !== BigInt(entry.bytes)) return null;
  const key = identityOf(file, entry.sha256);
  // Collapse simultaneous status requests into one streaming verification.
  let entryCheck = verified.get(path);
  if (entryCheck?.key !== key) {
    entryCheck = {
      key,
      result: digest(path).then((hash) => hash === entry.sha256),
    };
    verified.set(path, entryCheck);
  }
  try {
    if (!(await entryCheck.result)) return null;
    const after = await lstat(path, { bigint: true });
    return identityOf(after, entry.sha256) === key ? path : null;
  } catch {
    if (verified.get(path) === entryCheck) verified.delete(path);
    return null;
  }
}

export function modelLibrary(dir, language) {
  return async function inspect() {
    const models = [];
    // Preserve Studio's existing preference for the English variant first.
    for (const id of Object.keys(catalog).sort((a, b) => {
      const family = (id) => id.split(".")[0];
      return (
        catalog[family(a)].bytes - catalog[family(b)].bytes ||
        b.length - a.length
      );
    })) {
      const english = !catalog[id].multilingual;
      if (english && !["auto", "en"].includes(language)) continue;
      const path = await verifiedModel(dir, id);
      if (path) models.push({ id, path, language: english ? "en" : language });
    }
    return models;
  };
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

// Stream into a private temporary file beside the destination, hash from
// disk and publish only after the size and SHA-256 match.
export async function downloadModel({
  name,
  dir,
  base = source,
  list = catalog,
  signal,
  progress = () => {},
}) {
  if (!known(name, list)) throw new ModelError("Choose a listed model.");
  const entry = list[name];
  const target = fileFor(dir, name);
  const timeout = AbortSignal.timeout(15 * 60 * 1000);
  signal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (await verifiedModel(dir, name, list)) return target;
  let url = new URL("ggml-" + name + ".bin", base);
  const origin = url.origin;
  let response;
  for (let hop = 0; ; hop++) {
    if (!permitted(url)) throw new ModelError("Model downloads require HTTPS.");
    // Mirrors must stay on their origin. Only the pinned upstream may
    // redirect to its HTTPS object storage hosts. Never forward credentials.
    if (
      url.username ||
      url.password ||
      (url.origin !== origin &&
        !(
          base === source &&
          url.protocol === "https:" &&
          !url.port &&
          (url.hostname.endsWith(".hf.co") ||
            url.hostname.endsWith(".huggingface.co"))
        ))
    )
      throw new ModelError("Unexpected model download destination.");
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
  const file = await open(temporary, "wx", 0o600).catch(async (error) => {
    await response.body?.cancel();
    throw error;
  });
  let closed = false;
  try {
    let received = 0;
    progress(0, entry.bytes);
    for await (const chunk of response.body) {
      received += chunk.length;
      if (received > entry.bytes)
        throw new ModelError(
          "The model has an unexpected size. Nothing changed.",
        );
      await file.writeFile(chunk);
      progress(received, entry.bytes);
    }
    signal?.throwIfAborted();
    await file.sync();
    await file.close();
    closed = true;
    // Hash the actual staged file, including the effects of any short writes.
    if (
      received !== entry.bytes ||
      (await digest(temporary, signal)) !== entry.sha256
    )
      throw new ModelError(
        "The downloaded model did not match its pinned SHA-256. Nothing changed.",
      );
    signal.throwIfAborted();
    await link(temporary, target).catch((error) => {
      if (error.code === "EEXIST")
        throw new ModelError(
          "A file already exists for this model. Ask the operator to check it.",
        );
      throw error;
    });
    return target;
  } finally {
    if (!closed) await file.close().catch(() => {});
    await rm(temporary, { force: true });
  }
}

export async function installModel(dir, id, source) {
  const destination = fileFor(dir, id);
  const input = await lstat(source);
  if (!input.isFile()) throw Error("Provide a regular local model file.");
  await mkdir(dir, { mode: 0o700, recursive: true });
  const temp = await mkdtemp(join(dir, ".install-"));
  try {
    const staged = join(temp, "model");
    await copyFile(source, staged);
    await chmod(staged, 0o600);
    if ((await digest(staged)) !== catalog[id].sha256)
      throw Error("Model SHA-256 does not match " + id + ".");
    // Publish only the checked bytes. An existing file is never replaced.
    await link(staged, destination);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const dir = process.env.OWNVERO_WHISPER_DIR;
  const [action, id, source, ...extra] = process.argv.slice(2);
  try {
    if (action === "install" && source && !extra.length) {
      await installModel(dir, id, source);
      console.log("Installed and verified", id);
    } else if (action === "list" && !id) {
      for (const [name, { sha256: hash }] of Object.entries(catalog)) {
        const path = fileFor(dir, name);
        let status = "absent";
        try {
          status =
            (await lstat(path)).isFile() && (await digest(path)) === hash
              ? "verified"
              : "rejected";
        } catch (e) {
          if (e.code !== "ENOENT") status = "unreadable";
        }
        console.log(name, status, hash);
        if (["unreadable", "rejected"].includes(status)) process.exitCode = 1;
      }
    } else
      throw Error(
        "node server/whisperModels.mjs list | install MODEL_ID LOCAL_FILE",
      );
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
