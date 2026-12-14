import type { Mix, Tracks } from "./contracts.ts";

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

export function delay(mix: Mix | undefined, role: keyof Tracks) {
  return (mix?.offsets?.[role] ?? 0) / 1000;
}

export function trackTime(
  mix: Mix | undefined,
  role: keyof Tracks,
  at: number,
  duration: number,
) {
  const target = at - delay(mix, role);
  return target >= -1e-9 && target < duration - 1e-9
    ? Math.max(0, target)
    : undefined;
}
