#!/usr/bin/env node
import { readDetails, reviewTrack } from "../server/whisperDetails.mjs";
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import {
  access,
  mkdtemp,
  open,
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
    [--out CAPTIONS.vtt|CAPTIONS.srt|CUES.json] [--language auto|en|…] [--ffmpeg FFMPEG]

Use a local 16 kHz mono PCM16 WAV, or specify a local FFmpeg executable
for e.g. WebM or MP4. Input and output paths are local. No automatic downloads.
JSON includes the reported language, word timings and confidence when available.`;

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
  if (!/\.(srt|vtt|json)$/i.test(out))
    throw Error("Use .srt, .vtt or .json for caption output.");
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
      ...(/\.json$/i.test(opts.out) ? ["-ojf"] : []),
      "-ml",
      "64",
      "-sow",
    ],
  });
  return { steps, wav, result: prefix + ".srt", detail: prefix + ".json" };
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

// Read PCM duration without loading the audio or invoking a second tool.
// FFmpeg writes LIST metadata between the format and data chunks.
export async function wavDuration(path) {
  const input = await open(path, "r");
  try {
    const { size } = await input.stat();
    const b = Buffer.alloc(24);
    if (
      (await input.read(b, 0, 12, 0)).bytesRead !== 12 ||
      b.toString("ascii", 0, 4) !== "RIFF" ||
      b.toString("ascii", 8, 12) !== "WAVE"
    )
      return Infinity;
    let offset = 12,
      rate = 0;
    for (let i = 0; i < 256 && offset + 8 <= size; i++) {
      const { bytesRead } = await input.read(b, 0, 24, offset);
      if (bytesRead < 8) break;
      const name = b.toString("ascii", 0, 4),
        length = b.readUInt32LE(4);
      if (
        name === "fmt " &&
        bytesRead >= 24 &&
        length >= 16 &&
        b.readUInt16LE(8) === 1
      )
        rate = b.readUInt32LE(16);
      if (name === "data" && rate)
        return Math.min(length, size - offset - 8) / rate;
      offset += 8 + length + (length % 2);
    }
    // Keep support for CLI-specific containers and non-PCM models.
    return Infinity;
  } finally {
    await input.close();
  }
}

export async function transcribe(opts, signal) {
  await check(opts.media, "Media");
  await check(opts.model, "Model");
  await check(opts.whisper, "whisper-cli", constants.X_OK);
  if (opts.ffmpeg) await check(opts.ffmpeg, "FFmpeg", constants.X_OK);
  const dir = await mkdtemp(join(tmpdir(), "ownvero-"));
  try {
    const { steps, wav, result, detail } = jobs(opts, dir);
    for (const step of steps) await run(step, dir, signal);
    const file = await stat(result);
    if (!file.isFile() || file.size > 8 * 1024 * 1024)
      throw Error("Invalid or oversized subtitles.");
    const cues = parseCues(
      await readFile(result, "utf8"),
      await wavDuration(wav),
    );
    signal?.throwIfAborted();
    const review = /\.json$/i.test(opts.out)
      ? reviewTrack(
          cues,
          await readDetails(detail, cues, signal, { cli: true }),
        )
      : null;
    const output = review
      ? JSON.stringify(review, null, 2) + "\n"
      : subtitles(cues, /\.srt$/i.test(opts.out));
    signal?.throwIfAborted();
    await writeFile(opts.out, output, {
      flag: "wx",
      mode: 0o600,
    });
    return review
      ? {
          count: review.cues.length,
          language: review.language,
          uncertain: review.cues.filter((c) => c.confidence < lowConfidence)
            .length,
        }
      : cues.length;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Match Studio’s cue threshold. Word-level warnings remain separate.
export const lowConfidence = 0.6;

if (import.meta.main) {
  const stop = new AbortController();
  process.once("SIGINT", () => stop.abort());
  process.once("SIGTERM", () => stop.abort());
  try {
    const opts = options(process.argv.slice(2));
    if (!opts) console.log(usage);
    else {
      const result = await transcribe(opts, stop.signal);
      if (typeof result === "number")
        console.log("Wrote", result, "cues to", opts.out);
      else
        console.log(
          "Wrote",
          result.count,
          "cues to",
          opts.out +
            (result.language ? " (language " + result.language + ")" : "") +
            ". " +
            result.uncertain +
            " below " +
            lowConfidence * 100 +
            "% mean word confidence.",
        );
    }
  } catch (error) {
    console.error(
      error.code === "EEXIST"
        ? "Output already exists. Choose a different --out path."
        : error.message,
    );
    process.exitCode = 1;
  }
}
