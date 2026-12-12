#!/usr/bin/env node
import { writeFile } from "node:fs/promises";

const extra = {
  gmail: ["from"],
  outlook: [],
  slack: ["channel"],
  teams: [],
  notion: [],
  jira: ["project", "issueTypeId"],
  linear: ["teamId"],
  github: [],
};

const help = `node tools/handoff.mjs TARGET NEW_FILE < review.json
  Targets: ${Object.keys(extra).join(", ")}
  Input: title, url, optional note and seconds. See docs/handoff.md for target fields.
  Output: .md for Notion, .json for others. Gmail also supports .eml.
  Writes a private local draft only. No login, network requests or delivery.`;

class InputError extends Error {}
function requireValue(ok, message) {
  if (!ok) throw new InputError(message);
}

function text(value, limit) {
  requireValue(
    typeof value === "string" &&
      value.isWellFormed() &&
      value.length <= limit &&
      value.trim() &&
      !/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(value),
    "Use a nonempty single-line title and note within the length limits.",
  );
  requireValue(
    !/(?:[a-z]+:\/\/|www\.|\bBearer\s|\b(?:pass(?:word|code)|secret|token|api[_ -]?key)\s*[:=]|-----BEGIN .*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|xox[baprs]-|sk-[a-z0-9])[a-zA-Z0-9_-]{12,})/i.test(
      value,
    ),
    "Remove links and sensitive fields from the title and note.",
  );
  return value.trim();
}

function viewer(url, seconds) {
  // Validate before URL normalization. Reject userinfo, extra query arguments,
  // fragments, encoded paths and invisible input instead of copying them onward.
  const match =
    typeof url === "string" &&
    url.length <= 400 &&
    /^https:\/\/[A-Za-z0-9.-]+(?::[1-9]\d{0,4})?\/s\/[A-Za-z0-9_-]{32}\/?(?:\?t=(\d{1,5}(?:\.\d{1,3})?))?$/.exec(
      url,
    );
  const error =
    "Use an HTTPS Ownvero viewer link with only an optional ?t= timestamp.";
  requireValue(match && URL.canParse(url), error);
  const parsed = new URL(url);
  requireValue(
    !parsed.username &&
      !parsed.password &&
      parsed.hostname
        .split(".")
        .every((label) =>
          /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(label),
        ),
    error,
  );
  const start = Number(match[1] ?? 0);
  const time = seconds === undefined ? start : seconds;
  requireValue(typeof time === "number", "Provide numeric seconds.");
  const ms = Math.round(time * 1000);
  requireValue(
    time >= 0 &&
      time < 86400 &&
      ms / 1000 === time &&
      (match[1] === undefined || start === time),
    "Use matching seconds below 24 hours with up to three decimals.",
  );
  parsed.searchParams.set("t", String(time));
  const clock = new Date(ms)
    .toISOString()
    .slice(11, 23)
    .replace(/\.000$/, "");
  return { link: parsed.href, label: "Watch at " + clock };
}

// Fold between UTF-8 encoded words. Splitting on character boundaries keeps
// every encoded word independently decodable, even for non-ASCII subjects.
function email(from, title, body) {
  requireValue(
    typeof from === "string" &&
      from.length <= 254 &&
      /^[A-Za-z0-9_+%-]+(?:\.[A-Za-z0-9_+%-]+)*@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(
        from,
      ),
    "Gmail requires one simple sender address in from.",
  );
  const chunks = [""];
  for (const char of title) {
    if (Buffer.byteLength(chunks.at(-1) + char) > 39) chunks.push("");
    chunks[chunks.length - 1] += char;
  }
  const subject = chunks
    .map((s) => "=?UTF-8?B?" + Buffer.from(s).toString("base64") + "?=")
    .join("\r\n ");
  const content = Buffer.from(body.replaceAll("\n", "\r\n"))
    .toString("base64")
    .match(/.{1,76}/g);
  return [
    "From: " + from,
    "Date: " + new Date().toUTCString().replace("GMT", "+0000"),
    "Subject: " + subject,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    ...content,
    "",
  ].join("\r\n");
}

function markdown(value) {
  // Keep the supplied prose inert when pasting into issue trackers.
  return value
    .replace(/[\x5b\x5c\x5d\x60*#_~<>!&@|]/g, (c) => "\\" + c)
    .replace(/^([-+]) /, "\\$1 ")
    .replace(/^(\d+)\. /, "$1\\. ");
}

export function handoff(
  target,
  input,
  extension = target === "notion" ? ".md" : ".json",
) {
  requireValue(Object.hasOwn(extra, target), help);
  requireValue(
    extension === (target === "notion" ? ".md" : ".json") ||
      (target === "gmail" && extension === ".eml"),
    help,
  );
  const allowed = ["title", "note", "url", "seconds", ...extra[target]];
  requireValue(
    input &&
      typeof input === "object" &&
      !Array.isArray(input) &&
      Object.keys(input).every((key) => allowed.includes(key)),
    "Use only the documented handoff fields for this target.",
  );
  const title = text(input.title, 180);
  const note = text(
    input.note === undefined
      ? "Please review this part of the recording."
      : input.note,
    1800,
  );
  const { label, link } = viewer(input.url, input.seconds);
  const body = note + "\n\n" + label + "\n" + link;
  const description = markdown(note) + "\n\n[" + label + "](" + link + ")";
  const json = (data) => JSON.stringify(data, null, 2) + "\n";
  const field = (key, pattern) => {
    requireValue(
      typeof input[key] === "string" && pattern.test(input[key]),
      "Provide a valid " + key + ".",
    );
    return input[key];
  };

  switch (target) {
    case "gmail": {
      const mime = email(input.from, title, body);
      return extension === ".eml"
        ? mime
        : json({ message: { raw: Buffer.from(mime).toString("base64url") } });
    }
    case "outlook":
      return json({
        subject: title,
        body: { contentType: "Text", content: body },
      });
    case "teams":
      return json({
        body: { contentType: "text", content: title + "\n\n" + body },
      });
    case "slack":
      return json({
        channel: field("channel", /^[CGD][A-Z0-9]{7,30}$/),
        text: (title + "\n\n" + body)
          .replaceAll("&", "&amp;")
          .replaceAll("<", "&lt;")
          .replaceAll(">", "&gt;"),
        mrkdwn: false,
        unfurl_links: false,
        unfurl_media: false,
      });
    case "notion":
      return "# " + markdown(title) + "\n\n" + description + "\n";
    case "github":
      return json({ title, body: description });
    case "linear":
      return json({
        query:
          "mutation ReviewIssue($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { id } } }",
        variables: {
          input: {
            teamId: field(
              "teamId",
              /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i,
            ),
            title,
            description,
          },
        },
      });
    case "jira":
      return json({
        fields: {
          project: { key: field("project", /^[A-Z][A-Z0-9_]{1,30}$/) },
          issuetype: { id: field("issueTypeId", /^[1-9]\d{0,18}$/) },
          summary: title,
          description: {
            type: "doc",
            version: 1,
            content: [
              { type: "paragraph", content: [{ type: "text", text: note }] },
              {
                type: "paragraph",
                content: [
                  {
                    type: "text",
                    text: label,
                    marks: [{ type: "link", attrs: { href: link } }],
                  },
                ],
              },
            ],
          },
        },
      });
  }
}

async function readInput() {
  const parts = [];
  let size = 0;
  for await (const part of process.stdin) {
    size += part.length;
    requireValue(size <= 16384, "Input exceeds 16 KiB.");
    parts.push(part);
  }
  try {
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts)),
    );
  } catch {
    throw new InputError("Provide valid UTF-8 JSON on standard input.");
  }
}

if (import.meta.main) {
  try {
    const [target, file, ...rest] = process.argv.slice(2);
    if (!target || target === "--help") console.log(help);
    else {
      requireValue(
        file &&
          !rest.length &&
          Object.hasOwn(extra, target) &&
          !process.stdin.isTTY,
        help,
      );
      const result = handoff(
        target,
        await readInput(),
        file.slice(file.lastIndexOf(".")),
      );
      await writeFile(file, result, { mode: 0o600, flag: "wx" });
      console.log(
        "Local draft saved. Review the link and audience before sharing.",
      );
    }
  } catch (error) {
    console.error(
      error instanceof InputError
        ? error.message
        : error.code === "EEXIST"
          ? "Destination already exists."
          : "Could not create the draft.",
    );
    process.exitCode = 1;
  }
}
