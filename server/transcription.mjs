import { spawn } from "node:child_process";
import { constants } from "node:fs";
import {
  access,
  lstat,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { modelLibrary } from "./whisperModels.mjs";
import { check, RequestError } from "./auth.mjs";

const maxAudio = 44 + 600 * 32000;
const maxCaptions = 1024 ** 2;
const loopback = ["127.0.0.1", "::1"];
const invalid = "Expected 16 kHz mono PCM16 WAV from Studio.";

// Accept exactly one uncompressed layout. Never pass arbitrary media, archives,
// URLs, filenames, arbitrary flags or metadata supplied by the browser to a CLI.
export function validateSpeechAudio(b) {
  check(b.length <= maxAudio, 413, "Choose a cut of ten minutes or less.");
  check(
    b.length >= 44 &&
      b.length % 2 === 0 &&
      b.toString("latin1", 0, 4) === "RIFF" &&
      b.readUInt32LE(4) === b.length - 8 &&
      b.toString("latin1", 8, 16) === "WAVEfmt " &&
      b.readUInt32LE(16) === 16 &&
      b.readUInt16LE(20) === 1 &&
      b.readUInt16LE(22) === 1 &&
      b.readUInt32LE(24) === 16000 &&
      b.readUInt32LE(28) === 32000 &&
      b.readUInt16LE(32) === 2 &&
      b.readUInt16LE(34) === 16 &&
      b.toString("latin1", 36, 40) === "data" &&
      b.readUInt32LE(40) === b.length - 44,
    415,
    invalid,
  );
  check(b.length >= 8044, 422, "Choose a longer section with speech.");
  for (let i = 44; i < b.length; i += 2)
    if (Math.abs(b.readInt16LE(i)) > 32) return;
  throw new RequestError(
    422,
    "Audio is silent or too quiet. Check the mix and volume.",
  );
}

async function ready(path, mode) {
  if (!path || !isAbsolute(path)) return false;
  try {
    const file = await stat(path);
    if (!file.isFile() || !file.size) return false;
    await access(path, mode);
    return true;
  } catch {
    return false;
  }
}

async function recognise({ cli, model, language }, audio, signal) {
  signal.throwIfAborted();
  const dir = await mkdtemp(join(tmpdir(), "ownvero-speech-"));
  try {
    const wav = join(dir, "audio.wav"),
      prefix = join(dir, "captions");
    await writeFile(wav, audio, { flag: "wx", mode: 0o600, signal });
    signal.throwIfAborted();
    const code = await new Promise((resolve, reject) => {
      const child = spawn(
        cli,
        [
          "-m",
          model,
          "-l",
          language,
          "-f",
          wav,
          "-of",
          prefix,
          "-osrt",
          "-ml",
          "64",
          "-sow",
        ],
        {
          cwd: dir,
          stdio: "ignore",
          windowsHide: true,
          // Do not forward server credentials or environment-based CLI options.
          env: {
            // Let OpenMP workers sleep while other encoders need the CPU.
            OMP_WAIT_POLICY: "PASSIVE",
            TMPDIR: dir,
            TEMP: dir,
            TMP: dir,
            ...(process.platform === "win32"
              ? { SystemRoot: process.env.SystemRoot }
              : {}),
          },
        },
      );
      const stop = () => child.kill("SIGKILL");
      signal.addEventListener("abort", stop, { once: true });
      child.once("error", reject);
      child.once("close", (status) => {
        signal.removeEventListener("abort", stop);
        resolve(status);
      });
    });
    signal.throwIfAborted();
    check(
      code === 0,
      502,
      "Recognition failed. Check the local model and whisper-cli.",
    );
    const output = prefix + ".srt";
    const file = await lstat(output);
    check(
      file.isFile() && file.size <= maxCaptions,
      502,
      "Invalid local recognition output.",
    );
    const captions = await readFile(output, { encoding: "utf8", signal });
    check(
      captions.trim(),
      422,
      "No speech found. Check the language and audio level.",
    );
    return { captions };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function localTranscription(options, env = process.env) {
  const cli = env.OWNVERO_WHISPER_CLI,
    configuredModel = env.OWNVERO_WHISPER_MODEL,
    directory = env.OWNVERO_WHISPER_DIR;
  const language = env.OWNVERO_WHISPER_LANGUAGE || "auto";
  const inspect = modelLibrary(directory, language);
  let busy = false;
  return async (req, res, bytes, user) => {
    check(
      !options.publicOrigin &&
        [...loopback, "localhost"].includes(options.host) &&
        loopback.includes(req.socket.remoteAddress) &&
        loopback.includes(req.socket.localAddress),
      403,
      "Local captions require a direct loopback connection.",
    );
    const configured =
      /^(auto|[a-z]{2,3})$/.test(language) &&
      (await ready(cli, constants.X_OK));
    // A directory takes precedence so a failed digest cannot fall back to
    // unverified weights. The original single-path deployment still works.
    const models = !configured
      ? []
      : directory
        ? await inspect()
        : (await ready(configuredModel, constants.R_OK))
          ? [{ id: undefined, path: configuredModel, language }]
          : [];
    if (req.method === "GET") {
      if (!models.length) return { available: false };
      return {
        available: true,
        language: models[0].language,
        ...(directory
          ? { models: models.map(({ id, language }) => ({ id, language })) }
          : {}),
      };
    }
    check(models.length, 503, "Local transcription is not configured.");
    const selected = models.find(
      ({ id }) => id === req.headers["x-ownvero-model"],
    );
    check(
      selected,
      400,
      "Choose an installed model. Reopen Captions to refresh.",
    );
    check(
      req.headers.origin === "http://" + req.headers.host,
      403,
      "Use the local Studio origin.",
    );
    const spoken = req.headers["x-ownvero-language"] ?? selected.language;
    check(
      /^(auto|[a-z]{2,3})$/.test(spoken) &&
        (selected.language === "auto" || spoken === selected.language),
      400,
      "Check the spoken language.",
    );
    check(!req.headers["content-encoding"], 415, invalid);
    check(req.headers["content-length"], 411, "Specify audio size.");
    check(
      !busy,
      429,
      "Another recording is being transcribed. Please retry shortly.",
    );
    busy = true;
    const disconnected = new AbortController();
    const cancel = () => disconnected.abort();
    res.once("close", cancel);
    try {
      const audio = await bytes(req, "audio/wav", maxAudio);
      validateSpeechAudio(audio);
      check(user(), 401, "Sign in again to generate captions.");
      if (res.destroyed) cancel();
      const timeout = AbortSignal.timeout(300000);
      const signal = AbortSignal.any([timeout, disconnected.signal]);
      try {
        const result = await recognise(
          { cli, model: selected.path, language: spoken },
          audio,
          signal,
        );
        check(user(), 401, "Your session ended during transcription.");
        return result;
      } catch (error) {
        if (timeout.aborted)
          throw new RequestError(
            504,
            "Recognition timed out. Try a shorter cut.",
          );
        if (error instanceof RequestError) throw error;
        throw new RequestError(
          502,
          "Could not run local recognition. Check the CLI, model and free space.",
        );
      }
    } finally {
      res.off("close", cancel);
      busy = false;
    }
  };
}
