import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { installModel, modelLibrary } from "../server/whisperModels.mjs";
import { localTranscription } from "../server/transcription.mjs";

async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), "ownvero-weights-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const req = {
  method: "GET",
  socket: { localAddress: "127.0.0.1", remoteAddress: "127.0.0.1" },
};
function service(dir, fallback) {
  return localTranscription(
    { host: "127.0.0.1" },
    {
      OWNVERO_WHISPER_CLI: process.execPath,
      OWNVERO_WHISPER_DIR: dir,
      OWNVERO_WHISPER_MODEL: fallback,
    },
  );
}

test("Model staging rejects bad digests, unlisted names, paths and symlinks without enabling the legacy fallback", async (t) => {
  const dir = await workspace(t);
  const input = join(dir, "input");
  await writeFile(input, "invalid");
  await assert.rejects(installModel(dir, "tiny", input), /SHA-256/);
  await assert.rejects(installModel(dir, "../tiny", input), /supported model/);
  await assert.rejects(installModel(".", "tiny", input), /absolute directory/);
  assert.deepEqual(await readdir(dir), ["input"]);
  await writeFile(join(dir, "ggml-tiny.en.bin"), "unverified");
  if (process.platform !== "win32") {
    const link = join(dir, "ggml-tiny.bin");
    await symlink(input, link);
    await assert.rejects(installModel(dir, "tiny", link), /regular local/);
  }
  assert.deepEqual(await service(dir, input)(req), { available: false });
});

if (process.env.TEST_MODEL?.endsWith("ggml-tiny.en.bin")) {
  test("Verified tiny.en is selectable by ID only, restricted to English and invalidated on disk changes", async (t) => {
    const dir = await workspace(t);
    await installModel(dir, "tiny.en", process.env.TEST_MODEL);
    await assert.rejects(installModel(dir, "tiny.en", process.env.TEST_MODEL), {
      code: "EEXIST",
    });
    assert.deepEqual(await modelLibrary(dir, "fr")(), []);
    const serve = service(dir);
    assert.deepEqual(await serve(req), {
      available: true,
      language: "en",
      models: [{ id: "tiny.en", language: "en" }],
    });
    const headers = {
      origin: "http://localhost",
      host: "localhost",
      "x-ownvero-model": "tiny.en",
      "x-ownvero-language": "fr",
    };
    await assert.rejects(serve({ ...req, method: "POST", headers }), {
      status: 400,
      message: "Check the spoken language.",
    });
    await assert.rejects(
      serve({
        ...req,
        method: "POST",
        headers: { "x-ownvero-model": process.env.TEST_MODEL },
      }),
      { status: 400 },
    );
    await writeFile(join(dir, "ggml-tiny.en.bin"), "changed");
    assert.deepEqual(await serve(req), { available: false });
  });
}
