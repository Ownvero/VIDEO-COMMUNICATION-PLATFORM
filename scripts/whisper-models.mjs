#!/usr/bin/env node
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  catalog,
  fileFor,
  downloadModel,
  listModels,
  revision,
  verifiedModel,
} from "../server/whisperModels.mjs";

const usage = `node scripts/whisper-models.mjs list [--dir DIRECTORY]
node scripts/whisper-models.mjs install NAME [--dir DIRECTORY]
node scripts/whisper-models.mjs path NAME [--dir DIRECTORY]

Lists or explicitly downloads a Whisper GGML model from the pinned
ggerganov/whisper.cpp revision ${revision.slice(0, 12)} on Hugging Face.
NAME is one of: ${Object.keys(catalog).join(", ")}.
The default directory is $OWNVERO_WHISPER_DIR or $DATA_DIR/models (or data/models), the same
directory the local Studio server uses. Every file is checked against a
pinned SHA-256 before it is installed or reported.`;

const mib = (n) => (n / 1024 ** 2).toFixed(1) + " MiB";

export function options(args, env = process.env) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      dir: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help || !positionals.length) return null;
  const [command, name] = positionals;
  if (!["list", "install", "path"].includes(command))
    throw Error("Use list, install or path.");
  if (command === "list" ? positionals.length !== 1 : positionals.length !== 2)
    throw Error(usage);
  if (name !== undefined && !Object.hasOwn(catalog, name))
    throw Error("Choose one of: " + Object.keys(catalog).join(", ") + ".");
  return {
    command,
    name,
    dir: resolve(
      values.dir ??
        env.OWNVERO_WHISPER_DIR ??
        resolve(env.DATA_DIR || "data", "models"),
    ),
  };
}

if (import.meta.main) {
  const stop = new AbortController();
  process.once("SIGINT", () => stop.abort());
  process.once("SIGTERM", () => stop.abort());
  try {
    const opts = options(process.argv.slice(2));
    if (!opts) console.log(usage);
    else if (opts.command === "list") {
      for (const m of await listModels(opts.dir))
        console.log(
          m.name.padEnd(9),
          mib(m.bytes).padStart(10),
          m.multilingual ? "multilingual" : "English only",
          m.installed ? "installed" : "",
        );
    } else if (opts.command === "path") {
      const path = await verifiedModel(opts.dir, opts.name);
      if (!path) throw Error("Model " + opts.name + " is not installed.");
      console.log(path);
    } else {
      let shown = -1;
      await downloadModel({
        name: opts.name,
        dir: opts.dir,
        base: process.env.OWNVERO_WHISPER_MODEL_BASE || undefined,
        signal: stop.signal,
        progress: (received, total) => {
          const percent = Math.floor((received / total) * 100);
          if (percent !== shown && process.stderr.isTTY) {
            shown = percent;
            process.stderr.write(
              "\rDownloading " + opts.name + " " + percent + "%   ",
            );
          }
        },
      });
      if (process.stderr.isTTY) process.stderr.write("\n");
      console.log("Verified and installed", fileFor(opts.dir, opts.name));
    }
  } catch (error) {
    if (process.stderr.isTTY) process.stderr.write("\n");
    console.error(
      stop.signal.aborted
        ? "Download cancelled. Nothing changed."
        : error instanceof TypeError && error.cause
          ? "Could not download the model (" +
            (error.cause.code ?? error.cause.name) +
            "). Check the connection. Behind a proxy, set NODE_USE_ENV_PROXY=1."
          : error.message,
    );
    process.exitCode = 1;
  }
}
