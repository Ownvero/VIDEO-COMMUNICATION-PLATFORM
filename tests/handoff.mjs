import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { handoff } from "../tools/handoff.mjs";

const token = "a_-" + "e".repeat(29);
const url = "https://review.example.invalid/s/" + token;
const input = {
  title: "Review the new device menu",
  note: "Check the microphone list.",
  url,
  seconds: 3662.125,
};
const link = url + "?t=3662.125";
const label = "Watch at 01:01:02.125";
const plain = input.note + "\n\n" + label + "\n" + link;
const md = input.note + "\n\n[" + label + "](" + link + ")";
const draft = (name, more = {}) =>
  JSON.parse(handoff(name, { ...input, ...more }));

test("Gmail MIME and API envelopes preserve Unicode subjects, timestamps and UTF-8 body", () => {
  const mail = {
    ...input,
    from: "review+sender@example.invalid",
    title: "🎬 Vérifier l’écran aujourd’hui ".repeat(4).trim(),
  };
  const text = handoff("gmail", mail, ".eml");
  for (const value of [
    text,
    Buffer.from(draft("gmail", mail).message.raw, "base64url").toString("utf8"),
  ]) {
    const [headers, content] = value.split("\r\n\r\n");
    assert.ok(headers.includes("From: " + mail.from));
    assert.ok(headers.includes("MIME-Version: 1.0"));
    assert.doesNotMatch(headers, /^(?:To|Cc|Bcc):/im);
    const subject = Array.from(
      headers.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g),
      (m) => Buffer.from(m[1], "base64").toString("utf8"),
    ).join("");
    assert.equal(subject, mail.title);
    assert.ok(value.split("\r\n").every((line) => line.length <= 76));
    assert.equal(
      Buffer.from(content, "base64").toString("utf8"),
      plain.replaceAll("\n", "\r\n"),
    );
  }
});

test("Outlook, Teams and Slack use plain text and include the selected timestamp", () => {
  assert.deepEqual(draft("outlook"), {
    subject: input.title,
    body: { contentType: "Text", content: plain },
  });
  assert.deepEqual(draft("teams"), {
    body: { contentType: "text", content: input.title + "\n\n" + plain },
  });
  const channel = "C01234567";
  assert.deepEqual(draft("slack", { channel }), {
    channel,
    text: input.title + "\n\n" + plain,
    mrkdwn: false,
    unfurl_links: false,
    unfurl_media: false,
  });
  assert.ok(
    draft("slack", { channel, note: "<!channel>" }).text.includes(
      "&lt;!channel&gt;",
    ),
  );
});

test("Notion Markdown, GitHub issue, Linear variables and Jira ADF reference the same viewer", () => {
  assert.equal(
    handoff("notion", input),
    "# " + input.title + "\n\n" + md + "\n",
  );
  assert.deepEqual(draft("github"), { title: input.title, body: md });
  assert.ok(
    draft("github", { note: "[test] *literal*" }).body.startsWith(
      "\\[test\\] \\*literal\\*",
    ),
  );
  const teamId = "e512e659-99dc-489e-ad97-d2869d6347b8";
  const linear = draft("linear", { teamId });
  assert.deepEqual(linear.variables.input, {
    teamId,
    title: input.title,
    description: md,
  });
  assert.match(linear.query, /issueCreate/);
  assert.ok(!linear.query.includes(token));
  const { fields } = draft("jira", { project: "OWN", issueTypeId: "10001" });
  assert.equal(fields.summary, input.title);
  assert.equal(fields.project.key, "OWN");
  assert.equal(fields.issuetype.id, "10001");
  assert.equal(fields.description.type, "doc");
  assert.deepEqual(fields.description.content[1].content[0], {
    type: "text",
    text: label,
    marks: [{ type: "link", attrs: { href: link } }],
  });
});

test("Reject credentials, additional parameters, malformed links, unsafe text and mismatched times", () => {
  for (const bad of [
    url.replace("https:", "http:"),
    url.replace("//", "//a:b@"),
    url.replace("//", "//@"),
    url + "?token=test",
    url + "?t=2&k=1",
    url + "#secret",
    url.slice(0, -1),
    url.replace("/s/", "/api/shares/"),
    url.replace("/s/", "/foo/../s/"),
    url + "?t=-1",
    url + "?t=12",
    url + "?t=1&t=1",
    url.replace("/s/", "/%73/"),
    url.replace(".invalid/", ".invalid:99999/"),
  ])
    assert.throws(() => draft("github", { url: bad }));
  for (const seconds of ["1", null, 0.0001, -1, 86400, Infinity, NaN])
    assert.throws(() => draft("teams", { seconds }));
  for (const title of [
    "test\r\nBcc: other",
    "See https://example.invalid",
    "abc\u202e",
    "password=test",
    "Bearer test",
    "",
    "a".repeat(181),
  ])
    assert.throws(() => draft("gmail", { from: "me@example.invalid", title }));
  for (const name of ["slack", "jira", "linear", "gmail", "unknown"])
    assert.throws(() => draft(name));
  assert.throws(() =>
    draft("gmail", { from: "bad@example.invalid\r\nCc: someone" }),
  );
  assert.throws(() => draft("github", { password: "test" }));
  assert.throws(() => handoff("github", input, ".html"));
  assert.ok(
    draft("github", { url: url + "?t=2.5", seconds: undefined }).body.includes(
      "00:00:02.500",
    ),
  );
  assert.ok(
    draft("outlook", { seconds: undefined }).body.content.endsWith("?t=0"),
  );
});

test("CLI writes a new private file and keeps input bytes and tokens out of logs", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "ownvero-handoff-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const script = fileURLToPath(
    new URL("../tools/handoff.mjs", import.meta.url),
  );
  const run = (value, file = "review.md") => {
    const result = spawnSync(process.execPath, [script, "notion", file], {
      cwd,
      input: value,
      encoding: "utf8",
      timeout: 5000,
    });
    assert.ifError(result.error);
    assert.ok(!result.stdout.includes(token) && !result.stderr.includes(token));
    return result.status;
  };
  assert.equal(run(JSON.stringify(input)), 0);
  assert.notEqual(run(JSON.stringify({ ...input, title: "Replacement" })), 0);
  const file = join(cwd, "review.md");
  assert.equal(await readFile(file, "utf8"), handoff("notion", input));
  if (process.platform !== "win32")
    assert.equal((await stat(file)).mode & 0o077, 0);
  assert.notEqual(run(token, "bad.md"), 0);
  assert.notEqual(run("x".repeat(16385), "too-large.md"), 0);
});
