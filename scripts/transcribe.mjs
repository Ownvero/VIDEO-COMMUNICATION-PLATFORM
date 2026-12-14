#!/usr/bin/env node
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import {
  access,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { parseCues, subtitles } from "../src/model.ts";

const usage = `node scripts/transcribe.mjs MEDIA --model MODEL --whisper WHISPER_CLI
    [--out CAPTIONS.vtt|CAPTIONS.srt] [--language auto|en|…] [--ffmpeg FFMPEG]

Use a local 16 kHz mono PCM16 WAV, or specify a local FFmpeg executable
for e.g. WebM or MP4. Input and output paths are local. No automatic downloads.`;

export function options(args) {
  const { values: v, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      whisper: { type: "string" },
      model: { type: "string" },
      ffmpeg: { type: "string" },
      language: { type: "string", default: "auto" },
      out: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (v.help) return null;
  if (positionals.length !== 1 || !v.model || !v.whisper) throw Error(usage);
  const media = resolve(positionals[0]);
  if (!v.ffmpeg && extname(media).toLowerCase() !== ".wav")
    throw Error("Provide a WAV file or add --ffmpeg with its executable path.");
  if (!/^(auto|[a-z]{2,3})$/.test(v.language))
    throw Error("Specify a Whisper language code or auto.");
  const out = resolve(v.out ?? media + ".vtt");
  if (!/\.(srt|vtt)$/i.test(out))
    throw Error("Use .srt or .vtt for caption output.");
  return {
    media,
    model: resolve(v.model),
    whisper: resolve(v.whisper),
    ffmpeg: v.ffmpeg ? resolve(v.ffmpeg) : undefined,
    language: v.language,
    out,
  };
}

export function jobs(opts, directory) {
  const prefix = join(directory, "captions");
  const wav = opts.ffmpeg ? join(directory, "audio.wav") : opts.media;
  const steps = [];
  if (opts.ffmpeg) {
    steps.push({
      name: "Audio conversion",
      path: opts.ffmpeg,
      args: [
        "-nostdin",
        "-n",
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        "wav,matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,ogg,mp3,flac",
        "-i",
        opts.media,
        "-map",
        "0:a:0",
        "-map_metadata",
        "-1",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
        wav,
      ],
    });
  }
  steps.push({
    name: "Speech recognition",
    path: opts.whisper,
    args: [
      "-m",
      opts.model,
      "-l",
      opts.language,
      "-f",
      wav,
      "-of",
      prefix,
      "-osrt",
      "-ml",
      "64",
      "-sow",
    ],
  });
  return { steps, result: prefix + ".srt" };
}

async function check(path, label, mode = constants.R_OK) {
  if (!(await stat(path)).isFile())
    throw Error(label + " must be a regular file.");
  await access(path, mode);
}

function run({ name, path, args }, cwd, signal) {
  signal?.throwIfAborted();
  return new Promise((done, fail) => {
    // Keep transcripts and raw diagnostics off stdout and out of logs.
    const child = spawn(path, args, {
      cwd,
      env: { OMP_WAIT_POLICY: "PASSIVE", ...process.env },
      windowsHide: true,
      stdio: "ignore",
    });
    const stop = () => child.kill("SIGKILL");
    signal?.addEventListener("abort", stop, { once: true });
    child.once("error", fail);
    child.once("close", (code) => {
      signal?.removeEventListener("abort", stop);
      if (signal?.aborted) fail(Error("Transcription cancelled."));
      else if (code !== 0)
        fail(
          Error(name + " failed. Check the local executable, input and model."),
        );
      else done();
    });
  });
}

export async function transcribe(opts, signal) {
  await check(opts.media, "Media");
  await check(opts.model, "Model");
  await check(opts.whisper, "whisper-cli", constants.X_OK);
  if (opts.ffmpeg) await check(opts.ffmpeg, "FFmpeg", constants.X_OK);
  const dir = await mkdtemp(join(tmpdir(), "ownvero-"));
  try {
    const { steps, result } = jobs(opts, dir);
    for (const step of steps) await run(step, dir, signal);
    const file = await stat(result);
    if (!file.isFile() || file.size > 8 * 1024 * 1024)
      throw Error("Invalid or oversized subtitles.");
    const cues = parseCues(
      await readFile(result, "utf8"),
      Number.POSITIVE_INFINITY,
    );
    signal?.throwIfAborted();
    await writeFile(opts.out, subtitles(cues, /\.srt$/i.test(opts.out)), {
      flag: "wx",
      mode: 0o600,
    });
    return cues.length;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const stop = new AbortController();
  process.once("SIGINT", () => stop.abort());
  process.once("SIGTERM", () => stop.abort());
  try {
    const opts = options(process.argv.slice(2));
    if (!opts) console.log(usage);
    else
      console.log(
        "Wrote",
        await transcribe(opts, stop.signal),
        "cues to",
        opts.out,
      );
  } catch (error) {
    console.error(
      error.code === "EEXIST"
        ? "Output already exists. Choose a different --out path."
        : error.message,
    );
    process.exitCode = 1;
  }
}
