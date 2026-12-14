import { createHash } from "node:crypto";
import { readFile, lstat } from "node:fs/promises";
import { join } from "node:path";

const types = new Map([
  ["Ownvero-Chromium.zip", "application/zip"],
  ["Ownvero-self-hosted.zip", "application/zip"],
  ["Ownvero-runtime.cdx.json", "application/json"],
  ["Ownvero-macOS-universal.dmg", "application/x-apple-diskimage"],
]);

// Stable versions and release candidates from native/windows/package.sh.
const windows =
  /^Ownvero-(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-rc\.(?:0|[1-9]\d*))?-windows-x64-setup\.exe$/;

// Operator opt-in. Verify and freeze these small release files at boot.
// No request path or upload metadata is ever used as a filesystem path.
export async function downloads(directory) {
  const files = new Map();
  if (!directory) return files;
  async function load(name, limit) {
    const path = join(directory, name),
      info = await lstat(path);
    if (!info.isFile() || info.size > limit)
      throw Error("Invalid release asset: " + name);
    return readFile(path);
  }
  const manifest = await load("SHA256SUMS", 4096);
  let hasInstaller = false;
  for (const line of manifest.toString("utf8").trim().split(/\r?\n/)) {
    const [, digest, name] = line.match(/^([0-9a-f]{64})  ([\w.-]+)$/) || [];
    let type = types.get(name);
    if (!hasInstaller && windows.test(name)) {
      hasInstaller = true;
      type = "application/vnd.microsoft.portable-executable";
    }
    if (!type || files.has(name))
      throw Error("Unexpected release manifest entry");
    const bytes = await load(name, 64 * 1024 ** 2);
    if (createHash("sha256").update(bytes).digest("hex") !== digest)
      throw Error("Release checksum mismatch for " + name);
    files.set(name, { type, bytes });
  }
  files.set("SHA256SUMS", { type: "text/plain", bytes: manifest });
  return files;
}
