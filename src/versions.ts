import type { Project, Version } from "./contracts.ts";

// Snapshots contain edit data only. Media stays in the project's source pool.
export const versionLimit = 50;
export const nameLimit = 80;
export function validateVersions(versions: Version[]) {
  if (!Array.isArray(versions) || versions.length > versionLimit)
    throw Error(
      "This project can hold up to " + versionLimit + " named versions.",
    );
  const names = new Set<string>();
  for (const v of versions) {
    if (
      !v ||
      !Number.isSafeInteger(v.created) ||
      v.created < 0 ||
      v.created > 8.64e15
    )
      throw Error("Invalid version date.");
    if (
      typeof v.name !== "string" ||
      !v.name.trim() ||
      v.name.length > nameLimit
    )
      throw Error("Enter a version name up to " + nameLimit + " characters.");
    const name = v.name.trim().toLowerCase();
    if (names.has(name))
      throw Error("A version with that name already exists.");
    names.add(name);
  }
}

export function manifest(p: Project) {
  const bytes = new TextEncoder().encode(JSON.stringify(p));
  if (bytes.length > 8e6)
    throw Error(
      "Project data exceeds the 8 MB archive limit. Remove old versions or shorten the transcript.",
    );
  return bytes;
}

export function nameVersion(p: Project, label: string, previous?: Version) {
  const name = label.trim(),
    current = p.versions ?? [];
  const next = previous
    ? current.map((v) => (v === previous ? { ...v, name } : v))
    : [
        { name, created: Date.now(), edit: structuredClone(p.edit) },
        ...current,
      ];
  validateVersions(next);
  manifest({ ...p, versions: next });
  return next;
}
