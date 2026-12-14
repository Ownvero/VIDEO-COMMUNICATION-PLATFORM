#!/usr/bin/env node
import { FileSource } from "../server/files.mjs";
import { readFile, stat } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { basename, extname } from "node:path";
import { parseArgs, stripVTControlCharacters } from "node:util";
import { Ownvero } from "./sdk.mjs";
import { copyWithCut } from "./project.mjs";
import { parseCues, subtitles, draft } from "../src/model.ts";

const help = `node tools/ownvero.mjs COMMAND [options]
  list [query] | audit | show TOKEN | comments TOKEN | summary TOKEN
  captions TOKEN [--srt] | download TOKEN OUTPUT
  cut INPUT OUTPUT --start N --end N
  stage FILE --duration N --confirm-upload [options]
  publish FILE --duration N --confirm-publish [options]
  status ID | complete ID --confirm-publish [--background] | cancel ID --confirm-cancel
  publication ID
Use --background with publish or complete for durable asynchronous publication.
  revoke TOKEN --confirm-revoke
Options for stage and publish
  --title TEXT --expires SECONDS --captions FILE --password --download --job NAME
Defaults are a 7-day link and downloads disabled. --password reads OWNVERO_PASSWORD.
Use OWNVERO_URL and OWNVERO_KEY to select the host and publishing account.
All times are seconds. Local cuts copy the project including all original media.`;

const requireOption = (options, key) => {
  if (!options[key])
    throw Error("Specify --" + key + " to authorise this operation.");
};

async function main() {
  const string = { type: "string" },
    bool = { type: "boolean" };
  // A base64url ID can begin with a hyphen. Only shield the ID slot of
  // commands expecting a token. Option parsing stays strict everywhere else.
  const args = process.argv.slice(2);
  const tokenCommands = [
    "status",
    "complete",
    "publication",
    "cancel",
    "show",
    "summary",
    "comments",
    "captions",
    "download",
    "revoke",
  ];
  const leadingId =
    tokenCommands.includes(args[0]) && /^-[\w-]{31}$/.test(args[1])
      ? args[1]
      : undefined;
  if (leadingId) args[1] = "token";
  const {
    values: v,
    positionals: [command, parsedArg, target, ...rest],
  } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      help: bool,
      background: bool,
      title: string,
      duration: string,
      expires: string,
      captions: string,
      job: string,
      password: bool,
      download: bool,
      srt: bool,
      start: string,
      end: string,
      "confirm-upload": bool,
      "confirm-publish": bool,
      "confirm-revoke": bool,
      "confirm-cancel": bool,
    },
  });
  const arg = leadingId ?? parsedArg;
  if (v.help || !command) return help;
  const uploadOptions = [
    "title",
    "duration",
    "expires",
    "captions",
    "job",
    "password",
    "download",
  ];
  const commands = {
    audit: [],
    list: [],
    status: [],
    show: ["password"],
    comments: ["password"],
    summary: ["password"],
    captions: ["password", "srt"],
    download: ["password"],
    cut: ["start", "end"],
    stage: [...uploadOptions, "confirm-upload"],
    publish: [...uploadOptions, "confirm-publish", "background"],
    complete: ["confirm-publish", "background"],
    publication: [],
    cancel: ["confirm-cancel"],
    revoke: ["confirm-revoke"],
  };
  if (
    rest.length ||
    !Object.hasOwn(commands, command) ||
    Object.keys(v).some((k) => !commands[command].includes(k)) ||
    ["cut", "download"].includes(command) !== !!target ||
    (!arg && !["audit", "list"].includes(command)) ||
    (arg && command === "audit")
  )
    throw Error(help);
  for (const flag of commands[command].filter((flag) =>
    flag.startsWith("confirm-"),
  ))
    requireOption(v, flag);
  if (command === "cut")
    return copyWithCut(arg, target, Number(v.start), Number(v.end));
  const api = new Ownvero(process.env.OWNVERO_URL);
  const password = process.env.OWNVERO_PASSWORD;
  if (v.password && !password) throw Error("Set OWNVERO_PASSWORD first.");
  try {
    if (process.env.OWNVERO_KEY) await api.login(process.env.OWNVERO_KEY);
    if (command === "audit") return await api.audit();
    if (command === "list")
      return (await api.list())
        .filter((row) =>
          row.title.toLowerCase().includes((arg ?? "").toLowerCase()),
        )
        .map(({ cues, ...row }) => row);
    if (command === "status") return await api.status(arg);
    if (command === "publication") return await api.publication(arg);
    if (command === "cancel") {
      return await api.cancel(arg);
    }
    if (command === "revoke") {
      return await api.revoke(arg);
    }
    if (
      ["show", "summary", "comments", "captions", "download"].includes(command)
    ) {
      if (v.password) await api.unlock(arg, password);
      if (command === "comments") return await api.comments(arg);
      if (command === "download") {
        const response = await api.download(arg);
        await pipeline(
          response.body,
          createWriteStream(target, { flags: "wx", mode: 0o600 }),
        );
        return { saved: target };
      }
      const row = await api.get(arg);
      if (command === "show") return row;
      if (!row.cues.length) throw Error("No captions available.");
      return command === "captions"
        ? subtitles(row.cues, !!v.srt)
        : draft(row.cues, "Summary");
    }
    let id = arg;
    if (command !== "complete") {
      const type = new Map([
        [".mp4", "video/mp4"],
        [".webm", "video/webm"],
        [".m4a", "audio/mp4"],
        [".weba", "audio/webm"],
      ]).get(extname(arg).toLowerCase());
      if (!type) throw Error("Use a local MP4, WebM, M4A or WebA file.");
      const duration = Number(v.duration),
        expiresIn = Number(v.expires ?? 604800);
      if (
        !(duration > 0 && duration <= 86400) ||
        !Number.isSafeInteger(expiresIn) ||
        expiresIn < 0
      )
        throw Error("Specify valid duration and expiry in seconds.");
      if (v.captions && (await stat(v.captions)).size > 8e6)
        throw Error("Caption input exceeds 8 MB.");
      const staged = await api.stage(
        await FileSource.open(arg, type),
        {
          title: v.title ?? basename(arg),
          duration,
          expiresIn,
          download: !!v.download,
          password: v.password ? password : undefined,
          cues: v.captions
            ? parseCues(await readFile(v.captions, "utf8"), duration)
            : [],
        },
        { job: v.job },
      );
      if (command === "stage") return staged;
      id = staged.id;
    }
    if (v.background) return await api.queuePublication(id);
    const result = await api.complete(id);
    return { url: api.viewerURL(result.token), expiresAt: result.expiresAt };
  } finally {
    await api.logout().catch(() => {});
  }
}

try {
  const result = await main();
  console.log(
    stripVTControlCharacters(
      typeof result === "string" ? result : JSON.stringify(result, null, 2),
    ),
  );
} catch (error) {
  console.error(stripVTControlCharacters(error.message));
  process.exitCode = 1;
}
