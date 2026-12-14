import type { Chapter } from "./contracts.ts";

// Picture time for a chapter, as the guide chooses it.
export function chapterStill(list: Chapter[], i: number, total: number) {
  const c = list[i];
  const span = (list[i + 1]?.time ?? total) - c.time;
  return (
    c.time +
    Math.min(Math.max(0, span - 0.015), c.still ?? Math.min(span * 0.35, 0.7))
  );
}
