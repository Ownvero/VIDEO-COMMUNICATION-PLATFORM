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
import { isAbsolute, join, resolve } from "node:path";
import { check, RequestError } from "./auth.mjs";
import {
  catalog,
  installModel,
  listModels,
  ModelError,
  modelName,
  source,
  verifiedModel,
} from "./models.mjs";
import { parseWhisperJson } from "./whisper-json.mjs";

const maxAudio = 44 + 600 * 32000;
const maxCaptions = 1024 ** 2;
const maxJson = 16 * 1024 ** 2;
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
          "-ojf",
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
    const read = async (output, limit) => {
      const file = await lstat(output);
      check(
        file.isFile() && file.size <= limit,
        502,
        "Invalid local recognition output.",
      );
      return readFile(output, { encoding: "utf8", signal });
    };
    const captions = await read(prefix + ".srt", maxCaptions);
    check(
      captions.trim(),
      422,
      "No speech found. Check the language and audio level.",
    );
    let detail;
    try {
      detail = parseWhisperJson(await read(prefix + ".json", maxJson), {
        maxCues: 3001,
      });
    } catch (error) {
      if (signal.aborted) throw error;
      // Timed SRT remains usable if confidence details are unavailable.
      return { captions };
    }
    return {
      captions,
      ...(detail.language ? { language: detail.language } : {}),
      // Never send a truncated list. Studio rejects more than 3000 cues.
      ...(detail.cues.length <= 3000 ? { cues: detail.cues } : {}),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const loopbackOnly = (options, req) =>
  check(
    !options.publicOrigin &&
      [...loopback, "localhost"].includes(options.host) &&
      loopback.includes(req.socket.remoteAddress) &&
      loopback.includes(req.socket.localAddress),
    403,
    "Local captions require a direct loopback connection.",
  );
const sameOrigin = (req) =>
  check(
    req.headers.origin === "http://" + req.headers.host,
    403,
    "Use the local Studio origin.",
  );

// Model files live under DATA_DIR/models. Only names from the pinned catalogue
// are accepted, so requests never carry a path or URL.
function modelManager(options, env, list) {
  const dir = options.data ? resolve(options.data, "models") : null;
  // OWNVERO_WHISPER_MODEL_BASE is an operator-only mirror. HTTPS is required,
  // except a loopback HTTP mirror for tests. Digests are verified either way.
  const base = env.OWNVERO_WHISPER_MODEL_BASE || source;
  let job = null;
  const state = () =>
    job && {
      name: job.name,
      state: job.state,
      received: job.received,
      total: job.total,
      ...(job.error ? { error: job.error } : {}),
    };
  return {
    dir,
    list,
    verified: (name) => verifiedModel(dir, name, list),
    installed: async () =>
      dir ? (await listModels(dir, list)).filter((m) => m.installed) : [],
    // Server shutdown: stop a running download so its temporary file is
    // removed instead of left open.
    close() {
      if (job?.state === "downloading") job.controller.abort();
    },
    async handle(req, input) {
      check(dir, 404, "Model storage is not configured.");
      if (req.method === "GET")
        return { models: await listModels(dir, list), job: state() };
      sameOrigin(req);
      if (req.method === "DELETE") {
        if (job?.state === "downloading") job.controller.abort();
        return { job: state() };
      }
      const { name } = await input(req);
      check(
        typeof name === "string" &&
          modelName.test(name) &&
          Object.hasOwn(list, name),
        400,
        "Choose a listed model.",
      );
      check(
        job?.state !== "downloading",
        409,
        "Another model is downloading. Cancel it or wait.",
      );
      const controller = new AbortController();
      const current = {
        name,
        state: "downloading",
        received: 0,
        total: list[name].bytes,
        controller,
      };
      job = current;
      installModel({
        name,
        dir,
        base,
        list,
        signal: controller.signal,
        progress: (received) => {
          current.received = received;
        },
      }).then(
        () => {
          current.received = current.total;
          current.state = "installed";
        },
        (error) => {
          current.state = controller.signal.aborted ? "cancelled" : "failed";
          if (!controller.signal.aborted)
            current.error =
              error instanceof ModelError
                ? error.message
                : error.code === "ENOSPC" || error.code === "EDQUOT"
                  ? "Not enough free space for this model."
                  : "Could not download the model. Check the connection and try again.";
        },
      );
      return { job: state() };
    },
  };
}

export function localTranscription(options, env = process.env, list = catalog) {
  const cli = env.OWNVERO_WHISPER_CLI,
    configured = env.OWNVERO_WHISPER_MODEL;
  const language = env.OWNVERO_WHISPER_LANGUAGE || "auto";
  const models = modelManager(options, env, list);
  let busy = false;
  const handler = async (req, res, bytes, user, input) => {
    loopbackOnly(options, req);
    if (String(req.url ?? "").split("?")[0] === "/api/transcription/models")
      return models.handle(req, input);
    const custom =
      /^(auto|[a-z]{2,3})$/.test(language) &&
      (await ready(cli, constants.X_OK)) &&
      (await ready(configured, constants.R_OK));
    const installed =
      /^(auto|[a-z]{2,3})$/.test(language) && (await ready(cli, constants.X_OK))
        ? await models.installed()
        : [];
    const enabled = custom || installed.length > 0;
    if (req.method === "GET")
      return enabled
        ? {
            available: true,
            language,
            ...(installed.length
              ? {
                  model: custom ? "configured" : installed[0].name,
                  models: [
                    ...(custom ? [{ name: "configured" }] : []),
                    ...installed.map(({ name, multilingual }) => ({
                      name,
                      multilingual,
                    })),
                  ],
                }
              : {}),
          }
        : { available: false };
    check(enabled, 503, "Local transcription is not configured.");
    sameOrigin(req);
    const choice =
      req.headers["x-ownvero-model"] ??
      (custom ? "configured" : installed[0].name);
    const named = choice !== "configured";
    check(
      named ? modelName.test(choice) && Object.hasOwn(list, choice) : custom,
      400,
      "Choose an installed model.",
    );
    const english = named && !list[choice].multilingual;
    let spoken = req.headers["x-ownvero-language"] ?? language;
    check(
      /^(auto|[a-z]{2,3})$/.test(spoken) &&
        (language === "auto" || spoken === language) &&
        (!english || spoken === "auto" || spoken === "en"),
      400,
      "Check the spoken language.",
    );
    if (english) spoken = "en";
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
      // Re-check the digest of a named model immediately before use.
      const model = named ? await models.verified(choice) : configured;
      check(model, 409, "Install the model again before using it.");
      if (res.destroyed) cancel();
      const timeout = AbortSignal.timeout(300000);
      const signal = AbortSignal.any([timeout, disconnected.signal]);
      try {
        const result = await recognise(
          { cli, model, language: spoken },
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
  handler.close = () => models.close();
  return handler;
}
