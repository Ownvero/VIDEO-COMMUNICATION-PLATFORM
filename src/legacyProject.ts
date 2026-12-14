// The alternate v1 editor wrote track timing in seconds on Edit and used
// stable IDs for version identity. Convert on read, preserving revision and
// timestamps. Only an ordinary save writes the converted local project.
import type { Edit, Project, Source, Version } from "./contracts.ts";
import { defaultMix } from "./model.ts";
import { maximumSourceDelay, roles } from "./trackTime.ts";
import { nameLimit, validateVersions, versionLimit } from "./versions.ts";

type PreviousEdit = Edit & { offsets?: Record<string, number> };
type PreviousVersion = Version & { id?: string };

export function upgradeEdit(edit: PreviousEdit, sources: Source[]): Edit {
  const { offsets, ...rest } = edit;
  const mix = edit.layout.mix;
  const values = offsets ?? mix?.sourceOffsets;
  if (offsets === undefined && values === undefined) return edit;
  if (
    (offsets !== undefined && mix?.sourceOffsets !== undefined) ||
    offsets === null ||
    !values ||
    typeof values !== "object" ||
    Array.isArray(values)
  )
    throw Error("Invalid track offsets.");
  const linked = new Set(
    sources.flatMap((s) => roles.map((role) => s.tracks?.[role])),
  );
  const overrides = new Map(
    edit.trackOverrides?.map(({ from, to }) => [from, to]),
  );
  const targets = new Set(
    [...linked].map((id) => id && (overrides.get(id) ?? id)),
  );
  const result = new Map<string, number>();
  for (const [id, value] of Object.entries(values)) {
    const legacy = offsets !== undefined;
    const source = legacy ? (overrides.get(id) ?? id) : id;
    if (
      !targets.has(source) ||
      !sources.some((s) => s.id === source) ||
      result.has(source) ||
      !Number.isFinite(value) ||
      (legacy
        ? Math.abs(value) > maximumSourceDelay / 1000
        : !Number.isInteger(value) || Math.abs(value) > maximumSourceDelay)
    )
      throw Error("Invalid track offsets.");
    result.set(source, legacy ? Math.round(value * 1000) : value);
  }
  if (!offsets) return edit;
  if (!result.size) return rest;
  const sourceOffsets = Object.fromEntries(result);
  return {
    ...rest,
    layout: { ...edit.layout, mix: { ...(mix ?? defaultMix), sourceOffsets } },
  };
}

function upgradeVersions(rows: PreviousVersion[], sources: Source[]) {
  if (!Array.isArray(rows) || rows.length > versionLimit)
    throw Error("Invalid named versions.");
  const ids = new Set<string>();
  const seen = new Set<string>();
  // Reserve existing names first, including literal names like “Take (2)”.
  const names = new Set(
    rows.map((v) => {
      if (
        !v ||
        typeof v.name !== "string" ||
        v.name.length > nameLimit ||
        !v.name.trim()
      )
        throw Error("Invalid version name.");
      return v.name.trim().toLowerCase();
    }),
  );
  const versions = rows.map((v) => {
    let name = v.name;
    if (v.id !== undefined) {
      if (typeof v.id !== "string" || !v.id.trim() || ids.has(v.id))
        throw Error("Invalid version ID.");
      ids.add(v.id);
      const key = name.trim().toLowerCase();
      if (seen.has(key)) {
        let n = 2;
        do {
          const suffix = " (" + n++ + ")";
          name =
            v.name
              .trim()
              .slice(0, nameLimit - suffix.length)
              .trimEnd() + suffix;
        } while (names.has(name.toLowerCase()));
        names.add(name.toLowerCase());
      }
      seen.add(key);
    }
    return { name, created: v.created, edit: upgradeEdit(v.edit, sources) };
  });
  validateVersions(versions);
  return versions;
}

export function upgradeProject(p: Project): Project {
  const edit = upgradeEdit(p.edit, p.sources);
  if (p.versions === undefined) return edit === p.edit ? p : { ...p, edit };
  return { ...p, edit, versions: upgradeVersions(p.versions, p.sources) };
}
