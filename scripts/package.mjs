// Package only reviewed distribution inputs. Never archive a user's working tree.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve, relative, sep } from "node:path";

const output = resolve("artifacts");
const webZip = "Ownvero-self-hosted.zip",
  extensionZip = "Ownvero-Chromium.zip";
const sbomName = "Ownvero-runtime.cdx.json",
  mac = "Ownvero-macOS-universal.dmg";
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const format = (obj) => JSON.stringify(obj, null, 2) + "\n";
const pkg = await json("package.json");
const manifest = await json("extension/manifest.json");
if (
  manifest.version !== pkg.version.replace(/-rc\.(\d+)$/, ".$1") ||
  (manifest.version_name ?? manifest.version) !== pkg.version ||
  manifest.manifest_version !== 3
)
  throw Error("Check extension release version.");
const app = await readFile("dist/app.js", "utf8");
const match = app.match(
  /\/\*! Ownvero third-party notices\n([\s\S]*?)\n\*\/\s*$/,
);
if (!match) throw Error("Build the application with runtime notices first.");
const browserLicenses = match[1];
const pg = await json("node_modules/postgres/package.json");
if (
  pg.license !== "Unlicense" ||
  pg.version !== pkg.optionalDependencies.postgres
)
  throw Error("Review the PostgreSQL dependency.");
const serverLicenses =
  browserLicenses +
  "\n\npostgres " +
  pg.version +
  "\n" +
  (await readFile("node_modules/postgres/UNLICENSE", "utf8"));

const npm = process.env.npm_execpath;
const sbom = JSON.parse(
  execFileSync(
    npm ? process.execPath : "npm",
    [...(npm ? [npm] : []), "sbom", "--sbom-format=cyclonedx", "--omit=dev"],
    { encoding: "utf8" },
  ),
);
// Stable inventory of the shipped npm components, excluding the build host.
delete sbom.serialNumber;
delete sbom.metadata.timestamp;
sbom.metadata.component.type = "application";
sbom.metadata.component.name = pkg.name;
const expected = new Set([
  "react",
  "react-dom",
  "scheduler",
  "lucide-react",
  "postgres",
]);
for (const item of sbom.components) {
  if (
    !expected.delete(item.name) ||
    (item.name !== "postgres" &&
      !browserLicenses.includes(item.name + " " + item.version + "\n"))
  )
    throw Error("Unexpected runtime component " + item.name);
}
if (expected.size)
  throw Error("Missing runtime dependencies: " + [...expected].join(", "));

await mkdir(output, { recursive: true });
const temp = await mkdtemp(join(output, ".package-"));
const extension = join(temp, "extension"),
  web = join(temp, "web");
const shell = [
  "index.html",
  "app.css",
  "app.js",
  "audio-worklet.js",
  "icon.svg",
  "lens.webp",
  "lesson-0.webp",
  "lesson-0.webm",
  "lesson-1.webp",
  "lesson-1.webm",
  "lesson-2.webp",
  "lesson-2.webm",
  "walkthrough.webm",
  "walkthrough.mp4",
  "manifest.webmanifest",
];
async function copy(source, target, name = source) {
  const file = join(target, name);
  await mkdir(dirname(file), { recursive: true });
  await copyFile(source, file);
}
async function copyModules(folder, extension) {
  for (const file of await readdir(folder, { withFileTypes: true })) {
    if (
      file.isFile() &&
      /^[a-zA-Z0-9_-]+$/.test(file.name.slice(0, -extension.length)) &&
      file.name.endsWith(extension)
    )
      await copy(folder + "/" + file.name, web);
  }
}

async function zip(root, name) {
  const files = [];
  for (const entry of await readdir(root, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    // Stable timestamps avoid rewriting an unchanged archive on every build.
    await utimes(path, 946684800, 946684800);
    files.push(path.slice(root.length + 1));
  }
  const target = join(temp, name);
  const windows = process.platform === "win32";
  execFileSync(
    windows ? "tar.exe" : "zip",
    [
      ...(windows ? ["-a", "-cf"] : ["-q", "-X", "-9"]),
      target,
      ...files.sort(),
    ],
    { cwd: root, env: { ...process.env, TZ: "UTC" } },
  );
  await rename(target, join(output, name));
}

try {
  for (const file of shell) {
    await copy("dist/" + file, extension, file);
    await copy("dist/" + file, web);
  }
  await copy("dist/sw.js", web);
  await copy("scripts/Start Ownvero.command", web, "Start Ownvero.command");
  for (const ext of ["cmd", "command", "sh"]) {
    const name = "Install Ownvero." + ext;
    await copy("scripts/" + name, web, name);
  }
  await copy("extension/manifest.json", extension, "manifest.json");
  await copy("extension/launch.js", extension, "launch.js");
  await writeFile(
    join(extension, "THIRD-PARTY-NOTICES.txt"),
    browserLicenses + "\n",
  );

  for (const item of [
    "src/contracts.ts",
    "src/audio.ts",
    "src/model.ts",
    "scripts/transcribe.mjs",
    "scripts/whisper-models.mjs",
    "node_modules/postgres/package.json",
    "node_modules/postgres/UNLICENSE",
  ])
    await copy(item, web);
  await copyModules("node_modules/postgres/src", ".js");
  for (const name of [
    "auth",
    "database",
    "downloads",
    "files",
    "jobs",
    "index",
    "media",
    "review",
    "transcription",
    "store",
    "audience",
    "storage",
    "whisperModels",
    "whisperDetails",
    "staging",
  ])
    await copy("server/" + name + ".mjs", web);
  for (const name of [
    "handoff",
    "install",
    "import-media",
    "license",
    "mcp",
    "ownvero",
    "project",
    "s3",
    "sdk",
    "snapshot",
  ])
    await copy("tools/" + name + ".mjs", web);
  for (const report of [
    ...[
      "1080p30",
      "1080p60",
      "2160p30",
      "2160p60",
      "720p30",
      "720p30-600s",
      "720p30--recover",
      "720p30--software",
      "720p60",
    ].map((name) => "rc2/capture/" + name + ".json"),
    "rc3/export-light.png",
    "rc3/caption-bundle-light.png",
    "rc3/archive-checks.txt",
    "rc3/export-buffer-retention.txt",
    "rc3/export-diskless.txt",
    "rc3/export-memory-profile.json",
    "rc3/export-profile-checks.json",
    "rc3/export-60m.txt",
    "rc3/export-30m.txt",
    "rc3/export-10m.txt",
    "rc3/export-60m-low-priority.txt",
    "rc2/service.txt",
    "rc2/capture/status.txt",
    "rc2/capture/quality-test-active.png",
    "rc2/capture/quality-test.png",
    "rc2/capture/quality-test-mobile.png",
    "rc2/capture-checks.jsonl",
    "export.json",
    "infrastructure.txt",
    "recording-comparisons.json",
    "recording-tests.txt",
  ])
    await copy("docs/evidence/" + report, web);
  for (const name of [
    "api",
    "developer",
    "handoff",
    "infrastructure-verification",
    "install",
    "library",
    "licensing",
    "object-storage",
    "operations",
    "performance",
    "protocol",
    "recording",
    "rc3-audio",
    "rc3-exports",
    "rc3-memory",
    "rc3-staging",
    "rc3-speech",
    "studio",
    "versions",
    "transcription",
  ]) {
    // These developer examples require a source checkout and its test tooling.
    // Keep source paths readable offline without shipping executable test suites.
    const path = "docs/" + name + ".md";
    let guide = (await readFile(path, "utf8")).replace(
      /\[([^\]\n]+)\]\(\.\.\/((?:tests|scripts)\/[\w./-]+)\)/g,
      "$1 (source checkout, `$2`)",
    );
    if (name === "operations")
      guide = guide.replace(
        "## Local installation",
        "## Start the extracted ZIP\n\nRun `node server/index.mjs` in the extracted directory. The prebuilt service includes its runtime dependencies. Skip npm installation, compilation and Docker setup for this ZIP.\n\n## Local installation from source",
      );
    await writeFile(join(web, path), guide);
  }
  await writeFile(
    join(web, "package.json"),
    format({
      name: pkg.name,
      version: pkg.version,
      private: true,
      type: "module",
      engines: pkg.engines,
      scripts: { start: pkg.scripts.start },
      optionalDependencies: pkg.optionalDependencies,
    }),
  );
  await writeFile(
    join(web, "README.txt"),
    `Ownvero ${pkg.version} · Self-hosted Studio

Extract to a new private directory. Use Node.js 22.22 or later.
For a per-user installation on this machine, double-click Install Ownvero.cmd
(Windows), Install Ownvero.command (Mac), or run sh "Install Ownvero.sh"
(Linux). See docs/install.md before upgrading or moving an existing library.
For portable mode, run "node server/index.mjs" from this directory and open
http://127.0.0.1:4173/ in your browser. No npm installation, network
connection or build is needed once Node is installed.
On macOS you can also double-click "Start Ownvero.command".
The default service is local and accessible to other users of this machine.

Choose Try Smart edit for a walkthrough that needs no device permissions.
Compare both versions, apply the changes you want and open Guide to make
an illustrated checklist. See docs/studio.md and docs/recording.md.

See docs/operations.md for access controls, HTTPS, storage and upgrades.
See docs/object-storage.md for live S3 and encrypted backups, and
docs/infrastructure-verification.md for deployment checks and limitations.
Build, Docker, benchmark and test commands in these guides require the
source checkout. Run them separately from this prebuilt installation.
Keep the original server data and browser profile when changing versions.
Published media lives in data/ by default. Local projects live in the browser.
Back up both before changing your installation. See docs/developer.md for
command line tools and docs/transcription.md for optional local speech tools.
`,
  );
  await writeFile(join(web, "THIRD-PARTY-NOTICES.txt"), serverLicenses);
  await writeFile(join(web, sbomName), format(sbom));
  await writeFile(join(output, sbomName), format(sbom));
  // Only the explicitly staged release tree belongs in this inventory.
  const inventory = { version: pkg.version, files: {} };
  const paths = [];
  for (const entry of await readdir(web, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (entry.isFile())
      paths.push(
        relative(web, join(entry.parentPath, entry.name)).split(sep).join("/"),
      );
  }
  for (const path of paths.sort())
    inventory.files[path] = createHash("sha256")
      .update(await readFile(join(web, path)))
      .digest("hex");
  await writeFile(join(web, "inventory.json"), format(inventory));
  await zip(web, webZip);
  await zip(extension, extensionZip);
  await rm(join(output, "extension"), { recursive: true, force: true });
  await rename(extension, join(output, "extension"));
  const assets = [extensionZip, webZip, sbomName];
  if (
    await stat(join(output, mac)).then(
      (s) => s.isFile(),
      (e) => {
        if (e.code !== "ENOENT") throw e;
        return false;
      },
    )
  )
    assets.push(mac);
  if (process.env.OWNVERO_INCLUDE_WINDOWS === "1") {
    const installer = "Ownvero-" + pkg.version + "-windows-x64-setup.exe";
    const bytes = await readFile(join(output, installer));
    const sha = createHash("sha256").update(bytes).digest("hex");
    if (
      bytes.readUInt16LE(0) !== 0x5a4d ||
      (await readFile(join(output, installer + ".sha256"), "utf8")).trim() !==
        sha + "  " + installer
    )
      throw Error("Rebuild and verify the Windows installer before packaging.");
    assets.push(installer);
  }
  if (process.env.OWNVERO_INCLUDE_LINUX === "1") {
    const archive = "Ownvero-" + pkg.version + "-linux-x64.tar.gz";
    const bytes = await readFile(join(output, archive));
    const sha = createHash("sha256").update(bytes).digest("hex");
    if (
      bytes.readUInt16LE(0) !== 0x8b1f ||
      (await readFile(join(output, archive + ".sha256"), "utf8")).trim() !==
        sha + "  " + archive
    )
      throw Error("Build and verify the Linux archive before packaging.");
    assets.push(archive);
  }
  const sums = [];
  for (const file of assets.sort())
    sums.push(
      createHash("sha256")
        .update(await readFile(join(output, file)))
        .digest("hex") +
        "  " +
        file,
    );
  await writeFile(join(output, "SHA256SUMS"), sums.join("\n") + "\n");
  console.log(sums.join("\n"));
} finally {
  await rm(temp, { recursive: true, force: true });
}
