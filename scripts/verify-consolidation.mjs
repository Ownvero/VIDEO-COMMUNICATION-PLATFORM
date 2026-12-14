// Run from a full clone with both recovery tags. Nothing here rewrites a ref.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
const git = (...args) =>
  execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  }).trim();
const base = "05d134a5c632e46c3c798728aa277f01d659b3ec";
const primary = "b1f194169f0f0a85a5749de6ef523c254ddfe08e";
const secondary = "942b3bac99511b70fc026d549474510885845394";
const register = readFileSync("docs/reconciliation.md", "utf8");
for (const [tag, id] of [
  ["codex-b1f1941", primary],
  ["claude-942b3ba", secondary],
]) {
  assert.equal(git("rev-parse", "recovery-consolidation-" + tag + "^{}"), id);
  assert.ok(register.includes(id));
}
assert.equal(git("merge-base", primary, secondary), base);
git("merge-base", "--is-ancestor", primary, "HEAD");
assert.equal(
  git("rev-list", "--left-right", "--count", primary + "..." + secondary),
  "111\t28",
);
const commits = git("log", "--format=%H", primary + ".." + secondary)
  .split("\n")
  .map((x) => x.slice(0, 7));
const decisions = [
  ...register.matchAll(/^\| ([a-f0-9]{7}) \| [^|]+ \| [^|]+ \|$/gm),
].map((m) => m[1]);
assert.deepEqual(
  decisions.sort(),
  commits.sort(),
  "Every secondary commit needs one decision",
);
const changed = (tip) =>
  new Set(git("diff", "--name-only", base, tip).split("\n"));
const a = changed(primary),
  b = changed(secondary);
const shared = [...a].filter((x) => b.has(x));
assert.equal(shared.length, 49);
const paths = register.split("## Overlapping paths")[1];
assert.deepEqual(
  [...paths.matchAll(/`([^`]+)`/g)].map((m) => m[1]).sort(),
  shared.sort(),
  "Shared file register differs",
);
const archive = "docs/evidence/rc3/secondary-942b3ba.zip";
const historical = git(
  "ls-tree",
  "-r",
  "--name-only",
  secondary,
  "--",
  "docs",
  "BUILD_PROGRESS.md",
  "BUILD_STATUS.md",
  "DEFECT_REGISTER.md",
  "README.md",
  "RESUME.md",
  "WORKSTREAM_STATUS.md",
  "scripts/screens.mjs",
).split("\n");
for (const file of historical) {
  const stored = execFileSync(
    "unzip",
    ["-p", archive, "historical-942b3ba/" + file],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  const id = execFileSync("git", ["hash-object", "--stdin"], {
    input: stored,
    encoding: "utf8",
  }).trim();
  assert.equal(id, git("rev-parse", secondary + ":" + file), file);
}
for (const file of git(
  "ls-tree",
  "-r",
  "--name-only",
  primary,
  "--",
  "docs/evidence",
).split("\n")) {
  assert.equal(
    git("hash-object", file),
    git("rev-parse", primary + ":" + file),
    file,
  );
}
console.log(
  "Verified both input tags, common ancestor, 111/28 independent commits and all 49 shared paths.",
);
console.log(
  "Verified 28 commit decisions, " +
    historical.length +
    " secondary historical files and all primary evidence against original Git blobs.",
);
