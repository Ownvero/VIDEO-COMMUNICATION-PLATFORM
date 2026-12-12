#!/usr/bin/env node
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  sign,
  verify,
} from "node:crypto";
import { mkdir, open, writeFile } from "node:fs/promises";
import { join } from "node:path";

const help = `node tools/license.mjs COMMAND
  keygen NEW_DIRECTORY
  issue PRIVATE_PEM CUSTOMER_REFERENCE SEATS NEW_FILE
  verify TRUSTED_PUBLIC_PEM LICENSE_FILE

Key generation and issue read an encryption secret from piped standard input.
Use a dedicated issuer outside the product tree. Verification is offline.
See docs/licensing.md.`;

const prefix = "ownvero-license-v1";
const limit = 4096;
const exclusive = { flag: "wx", mode: 0o600 };
const invalid = () => {
  throw Error("Invalid Ownvero licence or untrusted issuer.");
};

function checkKey(key, type) {
  if (key?.type !== type || key.asymmetricKeyType !== "ed25519") {
    throw Error("Expected an Ed25519 " + type + " key.");
  }
}

function fingerprint(key) {
  checkKey(key, "public");
  const der = key.export({ format: "der", type: "spki" });
  return createHash("sha256").update(der).digest("hex");
}

// Reject extra fields, reordered or duplicate keys, ambiguous number syntax and
// text encodings by reconstructing the exact signed sequence after verification.
function payload({ id, issued, customer, seats }) {
  if (
    typeof customer !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/.test(customer)
  )
    throw Error(
      "Use an opaque customer reference of 1–96 letters, digits, underscores or hyphens.",
    );
  if (!Number.isSafeInteger(seats) || seats < 1)
    throw Error("Seats must be a positive integer.");
  if (
    typeof id !== "string" ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)
  )
    invalid();
  if (
    typeof issued !== "string" ||
    !Number.isFinite(Date.parse(issued)) ||
    new Date(issued).toISOString() !== issued
  )
    invalid();
  const claims = {
    product: "ownvero-video",
    term: "perpetual",
    id,
    issued,
    customer,
    seats,
  };
  return Buffer.from(JSON.stringify(claims)).toString("base64url");
}

export function issue(key, customer, seats) {
  checkKey(key, "private");
  const body = payload({
    id: randomUUID(),
    issued: new Date().toISOString(),
    customer,
    seats,
  });
  const message = prefix + "." + body;
  return (
    message + "." + sign(null, Buffer.from(message), key).toString("base64url")
  );
}

export function verifyLicense(key, text) {
  checkKey(key, "public");
  if (typeof text !== "string" || text.length > limit) invalid();
  const [tag, body, signature, ...rest] = text.replace(/\r?\n$/, "").split(".");
  if (tag !== prefix || rest.length || !body || !signature) invalid();
  const bytes = Buffer.from(signature, "base64url");
  if (
    bytes.length !== 64 ||
    bytes.toString("base64url") !== signature ||
    !verify(null, Buffer.from(tag + "." + body), key, bytes)
  )
    invalid();
  let claims;
  try {
    claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (payload(claims) !== body) invalid();
  } catch {
    invalid();
  }
  return { valid: true, issuer: fingerprint(key), ...claims };
}

async function input(path) {
  const file = await open(path, "r");
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > limit || !info.size)
      throw Error("Expected a nonempty regular file up to 4096 bytes.");
    const bytes = Buffer.alloc(info.size);
    const { bytesRead } = await file.read(bytes);
    if (bytesRead !== info.size) throw Error("Incomplete input file.");
    return bytes;
  } finally {
    await file.close();
  }
}

async function withSecret(callback) {
  if (process.stdin.isTTY)
    throw Error("Pipe the encryption secret on standard input.");
  const secret = Buffer.alloc(1026);
  try {
    let offset = 0;
    for await (const data of process.stdin) {
      if (offset + data.length > secret.length)
        throw Error("Encryption secret too long.");
      offset += data.copy(secret, offset);
      data.fill(0);
    }
    if (offset && secret[offset - 1] === 10) offset--;
    if (offset && secret[offset - 1] === 13) offset--;
    const passphrase = secret.subarray(0, offset);
    if (
      offset < 32 ||
      offset > 1024 ||
      passphrase.includes(0) ||
      passphrase.includes(10) ||
      passphrase.includes(13)
    )
      throw Error("Pipe a single high-entropy secret of 32–1024 bytes.");
    return await callback(passphrase);
  } finally {
    secret.fill(0);
  }
}

async function main([command, ...args]) {
  if (!command || command === "--help") return help;
  if (command === "keygen" && args.length === 1) {
    return withSecret(async (passphrase) => {
      const { publicKey, privateKey } = generateKeyPairSync("ed25519");
      const encrypted = privateKey.export({
        format: "pem",
        type: "pkcs8",
        cipher: "aes-256-cbc",
        passphrase,
      });
      await mkdir(args[0], { mode: 0o700 });
      await writeFile(
        join(args[0], "issuer-private.pem"),
        encrypted,
        exclusive,
      );
      await writeFile(
        join(args[0], "issuer-public.pem"),
        publicKey.export({ format: "pem", type: "spki" }),
        exclusive,
      );
      return { issuer: fingerprint(publicKey) };
    });
  }
  if (command === "issue" && args.length === 4) {
    const [path, customer, seats, destination] = args;
    if (!/^[1-9]\d*$/.test(seats))
      throw Error("Seats must be a positive integer.");
    const encrypted = await input(path);
    if (
      !encrypted
        .toString("utf8")
        .startsWith("-----BEGIN ENCRYPTED PRIVATE KEY-----")
    )
      throw Error("Use an encrypted PKCS#8 issuer key.");
    return withSecret(async (passphrase) => {
      const key = createPrivateKey({ key: encrypted, passphrase });
      const text = issue(key, customer, Number(seats));
      const { issuer, id } = verifyLicense(createPublicKey(key), text);
      await writeFile(destination, text + "\n", exclusive);
      return { issuer, id };
    });
  }
  if (command === "verify" && args.length === 2) {
    const pem = await input(args[0]);
    if (!pem.toString("utf8").startsWith("-----BEGIN PUBLIC KEY-----"))
      throw Error("Provide the trusted issuer's public SPKI key.");
    const key = createPublicKey(pem);
    return verifyLicense(key, (await input(args[1])).toString("utf8"));
  }
  throw Error(help);
}

if (import.meta.main) {
  try {
    const result = await main(process.argv.slice(2));
    console.log(typeof result === "string" ? result : JSON.stringify(result));
  } catch (error) {
    // Do not log file contents, passphrases or OpenSSL diagnostic stacks.
    console.error(
      error.code === "EEXIST"
        ? "Destination already exists."
        : error.code
          ? "Cannot read, unlock or save the requested file."
          : error.message,
    );
    process.exitCode = 1;
  }
}
