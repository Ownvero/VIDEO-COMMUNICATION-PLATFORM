import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { issue, verifyLicense } from "../tools/license.mjs";

const script = fileURLToPath(new URL("../tools/license.mjs", import.meta.url));

test("perpetual licence verifies offline against an independent public key", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const text = issue(privateKey, "order_123", 7);
  const verified = verifyLicense(publicKey, text);
  assert.equal(verified.valid, true);
  assert.equal(verified.product, "ownvero-video");
  assert.equal(verified.term, "perpetual");
  assert.equal(verified.customer, "order_123");
  assert.equal(verified.seats, 7);
  assert.match(verified.issuer, /^[0-9a-f]{64}$/);
  assert.equal("expires" in verified, false);
  assert.notEqual(
    verifyLicense(publicKey, issue(privateKey, "order_123", 7)).id,
    verified.id,
  );
  assert.deepEqual(verifyLicense(publicKey, text + "\r\n"), verified);
  assert.throws(() =>
    verifyLicense(generateKeyPairSync("ed25519").publicKey, text),
  );
  assert.throws(() => verifyLicense(privateKey, text));
  assert.throws(() => issue(publicKey, "order_123", 1));
  assert.throws(() =>
    issue(generateKeyPairSync("x25519").privateKey, "order_123", 1),
  );
});

test("reject altered, malformed, ambiguous or inappropriate licence claims", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const text = issue(privateKey, "example", 1);
  const [tag, body, signature] = text.split(".");
  const raw = Buffer.from(body, "base64url").toString("utf8");
  const changed = Buffer.from(raw.replace('"seats":1', '"seats":2')).toString(
    "base64url",
  );
  for (const token of [
    null,
    "",
    text + ".",
    text + "=",
    text + "\n\n",
    text.slice(0, -1),
    text.replace(tag, "another-v1"),
    [tag, changed, signature].join("."),
    "x".repeat(4097),
  ])
    assert.throws(() => verifyLicense(publicKey, token));
  // Even a valid issuer signature cannot introduce different commercial terms or hidden fields.
  for (const data of [
    raw.replace("perpetual", "monthly"),
    raw.replace("ownvero-video", "other"),
    raw.replace('"seats":1', '"seats":0'),
    raw.replace('"seats":1', '"seats":1,"seats":1'),
    raw.replace('"seats":1', '"seats":1,"extra":true'),
    "null",
    "garbage",
  ]) {
    const message = tag + "." + Buffer.from(data).toString("base64url");
    const signed =
      message +
      "." +
      sign(null, Buffer.from(message), privateKey).toString("base64url");
    assert.throws(() => verifyLicense(publicKey, signed));
  }
  for (const customer of ["", "a b", "invalid@example.com", "x".repeat(97)])
    assert.throws(() => issue(privateKey, customer, 1));
  for (const seats of [0, -1, 0.1, Number.MAX_SAFE_INTEGER + 1, "2"])
    assert.throws(() => issue(privateKey, "example", seats));
});

test("CLI encrypts ephemeral test keys, verifies offline and refuses replacement or leaked secrets", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "ownvero-license-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const secret = randomBytes(32).toString("hex");
  const run = (input, ...args) => {
    const result = spawnSync(process.execPath, [script, ...args], {
      cwd,
      input,
      encoding: "utf8",
      timeout: 10000,
    });
    assert.ifError(result.error);
    assert.ok(
      !result.stdout.includes(secret) && !result.stderr.includes(secret),
    );
    return result;
  };
  assert.notEqual(run("short", "keygen", "invalid").status, 0);
  const keys = run(secret + "\n", "keygen", "test");
  assert.equal(keys.status, 0, keys.stderr);
  const privateFile = "test/issuer-private.pem",
    publicFile = "test/issuer-public.pem";
  assert.match(
    await readFile(join(cwd, privateFile), "utf8"),
    /^-----BEGIN ENCRYPTED PRIVATE KEY-----/,
  );
  if (process.platform !== "win32")
    assert.equal((await stat(join(cwd, privateFile))).mode & 0o077, 0);
  assert.notEqual(run(secret, "keygen", "test").status, 0);
  const args = ["issue", privateFile, "ref_42", "4", "test.license"];
  assert.notEqual(run(randomBytes(32).toString("hex"), ...args).status, 0);
  const issued = run(secret, ...args);
  assert.equal(issued.status, 0, issued.stderr);
  assert.notEqual(run(secret, ...args).status, 0);
  const checked = run("", "verify", publicFile, "test.license");
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(
    JSON.parse(checked.stdout).issuer,
    JSON.parse(keys.stdout).issuer,
  );
  assert.equal(JSON.parse(checked.stdout).id, JSON.parse(issued.stdout).id);
  assert.equal(JSON.parse(checked.stdout).seats, 4);
  assert.notEqual(run("", "verify", privateFile, "test.license").status, 0);
  await writeFile(join(cwd, "large"), "x".repeat(4097));
  assert.notEqual(run("", "verify", publicFile, "large").status, 0);
});
