// Offline model catalogue. Never derive paths from client data. Hashes are
// SHA-256 LFS object IDs from https://huggingface.co/ggerganov/whisper.cpp.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  chmod,
  copyFile,
  link,
  lstat,
  mkdir,
  mkdtemp,
  rm,
} from "node:fs/promises";
import { isAbsolute, join } from "node:path";

const catalogue = new Map([
  [
    "tiny.en",
    "921e4cf8686fdd993dcd081a5da5b6c365bfde1162e72b08d75ac75289920b1f",
  ],
  ["tiny", "be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21"],
  [
    "base.en",
    "a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002",
  ],
  ["base", "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe"],
  [
    "small.en",
    "c6138d6d58ecc8322097e0f987c32f1be8bb0a18532a3f88f734d1bbf9c41e5d",
  ],
  ["small", "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b"],
]);

function pathFor(dir, id) {
  if (!dir || !isAbsolute(dir))
    throw Error("Set OWNVERO_WHISPER_DIR to an absolute directory.");
  if (!catalogue.has(id))
    throw Error(
      "Choose a supported model: " + [...catalogue.keys()].join(", "),
    );
  return join(dir, "ggml-" + id + ".bin");
}

async function verify(path, id) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, {
    highWaterMark: 1024 ** 2,
  }))
    hash.update(chunk);
  return hash.digest("hex") === catalogue.get(id);
}

// Coalesce concurrent checks. Installing or changing a file invalidates its
// result. Keep the directory writable only by the local operator.
export function modelLibrary(dir, language) {
  const cache = new Map();
  return async function inspect() {
    const models = [];
    for (const id of catalogue.keys()) {
      const english = id.endsWith(".en");
      if (english && !["auto", "en"].includes(language)) continue;
      try {
        const path = pathFor(dir, id);
        const file = await lstat(path, { bigint: true });
        if (!file.isFile()) continue;
        const key = [
          file.dev,
          file.ino,
          file.size,
          file.ctimeNs,
          file.mtimeNs,
        ].join("-");
        if (cache.get(id)?.key !== key)
          cache.set(id, { key, valid: verify(path, id) });
        if (await cache.get(id).valid)
          models.push({ id, path, language: english ? "en" : language });
      } catch {
        cache.delete(id);
      }
    }
    return models;
  };
}

export async function installModel(dir, id, source) {
  const destination = pathFor(dir, id);
  const input = await lstat(source);
  if (!input.isFile()) throw Error("Provide a regular local model file.");
  await mkdir(dir, { mode: 0o700, recursive: true });
  const temp = await mkdtemp(join(dir, ".install-"));
  try {
    const staged = join(temp, "model");
    await copyFile(source, staged);
    await chmod(staged, 0o600);
    if (!(await verify(staged, id)))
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
      for (const [name, hash] of catalogue) {
        const path = pathFor(dir, name);
        let status = "absent";
        try {
          status =
            (await lstat(path)).isFile() && (await verify(path, name))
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
