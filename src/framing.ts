import type { Clip, Layout, Focus } from "./contracts.ts";
export function geometry(
  w: number,
  h: number,
  sourceWidth: number,
  sourceHeight: number,
  l: Layout,
  f: Focus,
) {
  const scale =
    (1 - (2 * l.padding) / 100) * Math.min(w / sourceWidth, h / sourceHeight);
  const sw = sourceWidth * scale,
    sh = sourceHeight * scale,
    x = (w - sw) / 2,
    y = (h - sh) / 2;
  const dw = sw * f.scale,
    dh = sh * f.scale,
    dx = x + ((sw - dw) * f.x) / 100,
    dy = y + ((sh - dh) * f.y) / 100;
  return { sw, sh, x, y, dw, dh, dx, dy };
}
const clamp = (v: number, lo: number, hi: number) =>
  Math.max(lo, Math.min(hi, v));
export function sourcePoint(
  frame: ReturnType<typeof geometry>,
  x: number,
  y: number,
) {
  return {
    x: (clamp(x, frame.x, frame.x + frame.sw) - frame.dx) / frame.dw,
    y: (clamp(y, frame.y, frame.y + frame.sh) - frame.dy) / frame.dh,
  };
}
// Add a focus move only in a free gap. Preserve every existing manual key.
export function punchIn(
  clip: Clip,
  at: number,
  point: { x: number; y: number },
  magnification = 2,
) {
  const keys = clip.focus ?? [];
  const a = Math.max(clip.start, keys.findLast((k) => k.at <= at)?.at ?? 0);
  const b = Math.min(clip.end, keys.find((k) => k.at > at)?.at ?? clip.end);
  if (b - a < 0.4 || keys.length > 996) return;
  const span = Math.min(2.2, b - a - 0.004);
  const start = clamp(at - 0.35, a + 0.001, b - span - 0.001);
  const ease = Math.min(0.38, span * 0.28);
  const x = 100 * point.x,
    y = 100 * point.y,
    scale = clamp(magnification, 1.1, 4);
  return [
    ...keys,
    { at: start, x, y, scale: 1 },
    { at: start + ease, x, y, scale },
    { at: start + span - ease, x, y, scale },
    { at: start + span, x, y, scale: 1 },
  ].sort((a, b) => a.at - b.at);
}
export const styles = [
  {
    name: "Dusk",
    background: "#51498f",
    gradient: "#f2acaf",
    padding: 8,
    radius: 24,
    border: true,
  },
  {
    name: "Tide",
    background: "#104450",
    gradient: "#7cdbc0",
    padding: 10,
    radius: 32,
    border: true,
  },
  {
    name: "Flame",
    background: "#98264c",
    gradient: "#ff995a",
    padding: 7,
    radius: 20,
    border: false,
  },
  {
    name: "Ink",
    background: "#161621",
    gradient: "#505168",
    padding: 6,
    radius: 12,
    border: true,
  },
  {
    name: "Sand",
    background: "#ebc488",
    gradient: "#ffefd8",
    padding: 9,
    radius: 24,
    border: false,
  },
  {
    name: "Sky",
    background: "#2764bb",
    gradient: "#a2d6ff",
    padding: 8,
    radius: 18,
    border: true,
  },
];
export function design(l: Layout) {
  const { background, gradient, padding, radius, border, captionStyle, ratio } =
    l;
  return { background, gradient, padding, radius, border, captionStyle, ratio };
}
