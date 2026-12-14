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
import { parseCues, subtitles } from "../src/model.ts";
import {
  catalog,
  downloadModel,
  listModels,
  modelLibrary,
  ModelError,
  source,
  verifiedModel,
} from "./whisperModels.mjs";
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

// Whisper emits subword probabilities and control tokens alongside sensitive
// runtime metadata. Only score tokens aligned with an actual SRT cue, never
// send the original JSON or assume one token corresponds to one word.
export function captionScores(cues, metadata) {
  const segments = metadata?.transcription;
  if (!Array.isArray(segments) || segments.length > 3000) return;
  const language = metadata.result?.language;
  const words = new Intl.Segmenter(
    /^[a-z]{2,3}$/.test(language) ? language : "en",
    { granularity: "word" },
  );
  const byStart = new Map(segments.map((s) => [s?.offsets?.from, s]));
  const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;
  const scores = cues.map((cue) => {
    const segment = byStart.get(Math.round(cue.start * 1000));
    if (
      typeof segment?.text !== "string" ||
      segment.text.trim() !== cue.text ||
      segment.text.length > 1024 ||
      !Array.isArray(segment.tokens) ||
      segment.tokens.length > 512
    )
      return null;
    let text = "";
    const parts = [];
    for (const { id, text: part, p } of segment.tokens) {
      // The last non-special token is 50255 (English) or 50256 (multilingual).
      if (
        !Number.isInteger(id) ||
        id < 0 ||
        id >= (metadata.model?.multilingual ? 50257 : 50256)
      )
        continue;
      if (typeof part !== "string" || !Number.isFinite(p) || p < 0 || p > 1)
        return null;
      const start = text.length;
      text += part;
      parts.push({ start, end: text.length, p });
    }
    if (text !== segment.text) return null;
    const result = [];
    for (const { segment: word, index, isWordLike } of words.segment(text)) {
      if (!isWordLike) continue;
      const tokens = parts.filter(
        ({ start, end }) => end > index && start < index + word.length,
      );
      if (tokens.length)
        result.push({ word, score: mean(tokens.map((t) => t.p)) });
    }
    return result.length
      ? { score: mean(result.map((w) => w.score)), words: result }
      : null;
  });
  return scores.some(Boolean) ? scores : undefined;
}

async function readScores(path, cues, signal) {
  try {
    const file = await lstat(path);
    if (!file.isFile() || file.size > 8 * 1024 ** 2) return;
    return captionScores(
      cues,
      JSON.parse(await readFile(path, { encoding: "utf8", signal })),
    );
  } catch {
    // Missing or malformed optional metadata must not discard usable captions.
    signal.throwIfAborted();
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
    // Model timestamps can extend past the supplied audio. Bound the API
    // response itself so CLI consumers and Studio see the same timings.
    let cues;
    try {
      cues = parseCues(captions, (audio.length - 44) / 32000);
    } catch {
      throw new RequestError(422, "No timed speech found within this cut.");
    }
    const timed = subtitles(cues, true);
    check(
      cues.length <= 3000 && Buffer.byteLength(timed) <= maxCaptions,
      502,
      "Too many captions. Try a shorter cut.",
    );
    const confidence = await readScores(prefix + ".json", cues, signal);
    return { captions: timed, confidence };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function modelManager(options, env, dir, checkLocal) {
  const list = catalog;
  const workspaces = new Set(
    Array.from(options.keys?.values() ?? [], (user) => user.workspace),
  );
  const enabled = env.OWNVERO_WHISPER_DOWNLOADS !== "0";
  let closed = false;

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
    close() {
      closed = true;
      job?.controller.abort();
      return job?.done;
    },
    async handle(req, input, user) {
      checkLocal(req);
      const authorize = () =>
        check(
          !closed && workspaces.size <= 1 && user()?.role === "owner",
          403,
          "Only a local, single-workspace owner can manage models.",
        );
      authorize();
      check(
        dir && isAbsolute(dir),
        404,
        "Set an absolute OWNVERO_WHISPER_DIR to manage models.",
      );
      if (req.method === "GET")
        return {
          models: await listModels(dir),
          job: state(),
          downloads: enabled,
          mirror: base !== source,
        };
      check(enabled, 403, "The operator disabled model downloads.");
      check(
        req.headers.origin === "http://" + req.headers.host,
        403,
        "Use the local Studio origin.",
      );
      if (req.method === "DELETE") {
        if (job?.state === "downloading") job.controller.abort();
        return { job: state() };
      }
      const body = await input(req, 1024);
      authorize();
      const { name } = body;
      check(
        typeof name === "string" &&
          Object.keys(body).length === 1 &&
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
      current.done = downloadModel({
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
                : error.name === "TimeoutError"
                  ? "The model download timed out."
                  : error.code === "ENOSPC" || error.code === "EDQUOT"
                    ? "Not enough free space for this model."
                    : "Could not download the model. Check the connection and try again.";
        },
      );
      return { job: state() };
    },
  };
}

export function localTranscription(options, env = process.env) {
  const cli = env.OWNVERO_WHISPER_CLI,
    configuredModel = env.OWNVERO_WHISPER_MODEL,
    directory =
      env.OWNVERO_WHISPER_DIR ||
      (!configuredModel && options.data
        ? resolve(options.data, "models")
        : null);
  const language = env.OWNVERO_WHISPER_LANGUAGE || "auto";
  const inspect = modelLibrary(directory, language);
  const local =
    !options.publicOrigin && [...loopback, "localhost"].includes(options.host);
  // Verify large weights in the background before Studio needs the list.
  // Status checks share these promises and inspect current file identities.
  if (local && directory && cli) void inspect();
  let busy = false;
  const checkLocal = (req) => {
    check(
      local &&
        loopback.includes(req.socket.remoteAddress) &&
        loopback.includes(req.socket.localAddress),
      403,
      "Local captions require a direct loopback connection.",
    );
  };
  const manager = modelManager(options, env, directory, checkLocal);
  const handler = async (req, res, bytes, user) => {
    checkLocal(req);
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
      if (selected.id)
        check(
          (await verifiedModel(directory, selected.id)) === selected.path,
          409,
          "The speech model changed. Reopen Captions to refresh.",
        );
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
  handler.close = manager.close;
  handler.models = manager.handle;
  return handler;
}
