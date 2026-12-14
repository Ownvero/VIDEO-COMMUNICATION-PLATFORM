import type { Layout, Mix, Tracks } from "./contracts.ts";

// Milliseconds on the source clock. A positive value delays the linked
// track, exposing silence (or no overlay) before its first sample.
export const maximumDelay = 5000;
export const roles = ["mic", "system", "camera"] as const;
export function validOffsets(value: unknown) {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.entries(value).every(
      ([key, n]) =>
        roles.some((role) => role === key) &&
        Number.isInteger(n) &&
        Math.abs(n) <= maximumDelay,
    )
  );
}

export function delay(
  mix: Mix | undefined,
  role: keyof Tracks,
  source?: string,
) {
  if (source && mix?.sourceOffsets && Object.hasOwn(mix.sourceOffsets, source))
    return mix.sourceOffsets[source] / 1000;
  return (mix?.offsets?.[role] ?? 0) / 1000;
}

export function trackTime(
  mix: Mix | undefined,
  role: keyof Tracks,
  at: number,
  duration: number,
  source?: string,
) {
  const target = at - delay(mix, role, source);
  return target >= -1e-9 && target < duration - 1e-9
    ? Math.max(0, target)
    : undefined;
}

// A source-specific value replaces its role default, including an explicit
// zero. Blanking the source field resumes following the role default.
export const maximumSourceDelay = 10000;
export function remapTiming(layout: Layout, ids: Map<string, string>) {
  const mix = layout.mix;
  if (!mix?.sourceOffsets) return layout;
  const sourceOffsets = Object.fromEntries(
    Object.entries(mix.sourceOffsets).map(([id, ms]) => [
      ids.get(id) ?? id,
      ms,
    ]),
  );
  return { ...layout, mix: { ...mix, sourceOffsets } };
}
