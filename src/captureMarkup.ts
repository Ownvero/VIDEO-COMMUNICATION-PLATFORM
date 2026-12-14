import type { Box, Mix } from "./contracts.ts";

export type Point = { x: number; y: number };
export type Tool = "Pen" | "Highlighter" | "Arrow" | "Rectangle" | "Spotlight";
export type Mark = {
  tool: Tool;
  points: Point[];
  color: string;
  weight: number;
};
export type Selection = { area: Box; masks: Box[] };
export const full: Box = { x: 0, y: 0, w: 1, h: 1 };
export const unit = (n: number) => Math.max(0, Math.min(1, n));
export function rectangle(a: Point, b: Point): Box {
  const x = unit(a.x),
    y = unit(a.y),
    x2 = unit(b.x),
    y2 = unit(b.y);
  return {
    x: Math.min(x, x2),
    y: Math.min(y, y2),
    w: Math.abs(x2 - x),
    h: Math.abs(y2 - y),
  };
}

// Round inward at both edges of a crop. An encoder must never sample a pixel
// outside the approved area. Mask edges are rounded in the opposite direction.
export function pixelArea(area: Box, width: number, height: number): Box {
  const left = Math.ceil(unit(area.x) * width),
    top = Math.ceil(unit(area.y) * height);
  const right = Math.floor(unit(area.x + area.w) * width),
    bottom = Math.floor(unit(area.y + area.h) * height);
  const w = 2 * Math.floor((right - left) / 2),
    h = 2 * Math.floor((bottom - top) / 2);
  if (!Number.isFinite(w + h) || w < 16 || h < 16)
    throw Error("Select an area at least 16 pixels wide and high.");
  return { x: left, y: top, w, h };
}
export function pixelMask(
  mask: Box,
  crop: Box,
  width: number,
  height: number,
): Box {
  const x = Math.floor(mask.x * width) - crop.x - 2,
    y = Math.floor(mask.y * height) - crop.y - 2;
  return {
    x,
    y,
    w: Math.ceil((mask.x + mask.w) * width) - crop.x + 2 - x,
    h: Math.ceil((mask.y + mask.h) * height) - crop.y + 2 - y,
  };
}
export function cameraPosition(
  point: Point,
  size: number,
  width: number,
  height: number,
) {
  const edge = (Math.min(width, height) * size) / 100;
  return {
    x: unit((point.x * width - edge / 2) / (width - edge)) * 100,
    y: unit((point.y * height - edge / 2) / (height - edge)) * 100,
  };
}

function drawMarks(ctx: CanvasRenderingContext2D, marks: Mark[]) {
  const { width: w, height: h } = ctx.canvas,
    scale = Math.min(w, h) / 720;
  ctx.clearRect(0, 0, w, h);
  const light = marks.findLast((m) => m.tool === "Spotlight");
  if (light) {
    const spot = light.points.at(-1)!;
    ctx.fillStyle = "rgba(10,11,20,.65)";
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.moveTo(spot.x * w + (75 + light.weight * 10) * scale, spot.y * h);
    ctx.arc(
      spot.x * w,
      spot.y * h,
      (75 + light.weight * 10) * scale,
      0,
      Math.PI * 2,
    );
    ctx.fill("evenodd");
  }
  for (const { points, tool, color, weight } of marks) {
    if (tool === "Spotlight" || !points.length) continue;
    const a = points[0],
      b = points.at(-1)!;
    const x = a.x * w,
      y = a.y * h,
      dx = (b.x - a.x) * w,
      dy = (b.y - a.y) * h;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineJoin = ctx.lineCap = "round";
    ctx.lineWidth = Math.max(1, scale * weight);
    ctx.beginPath();
    ctx.moveTo(x, y);
    if (tool === "Rectangle") ctx.rect(x, y, dx, dy);
    else if (tool === "Arrow") {
      const angle = Math.atan2(dy, dx),
        len = Math.min(Math.hypot(dx, dy) * 0.45, (18 + weight * 2) * scale);
      ctx.lineTo(x + dx, y + dy);
      for (const theta of [angle - 0.55, angle + 0.55]) {
        ctx.moveTo(x + dx, y + dy);
        ctx.lineTo(
          x + dx - len * Math.cos(theta),
          y + dy - len * Math.sin(theta),
        );
      }
    } else {
      if (tool === "Highlighter") {
        ctx.globalAlpha = 0.45;
        ctx.lineWidth *= 6;
      }
      for (const p of points) ctx.lineTo(p.x * w, p.y * h);
      if (points.length === 1) ctx.lineTo(x + 0.01, y);
    }
    ctx.stroke();
    ctx.restore();
  }
}

function drawCamera(
  ctx: CanvasRenderingContext2D,
  cam: HTMLVideoElement,
  mix: Mix,
) {
  if (cam.readyState < 2) return;
  const { width, height } = ctx.canvas;
  const d = (Math.min(width, height) * mix.size) / 100;
  const x = ((width - d) * mix.x) / 100,
    y = ((height - d) * mix.y) / 100;
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, d, d, mix.square ? d * 0.1 : d / 2);
  ctx.clip();
  const edge = Math.min(cam.videoWidth, cam.videoHeight);
  ctx.drawImage(
    cam,
    (cam.videoWidth - edge) / 2,
    (cam.videoHeight - edge) / 2,
    edge,
    edge,
    x,
    y,
    d,
    d,
  );
  ctx.restore();
}

export type Board = {
  width: number;
  height: number;
  marks?: (strokes: Mark[]) => void;
  camera?: Mix;
  update: () => void;
};

export function compositor(
  base: HTMLVideoElement,
  cam: HTMLVideoElement | undefined,
  selection: Selection | undefined,
  mix: Mix,
  separate: boolean,
  fps: number,
  fail: (error: Error) => void,
) {
  const width = base.videoWidth,
    height = base.videoHeight;
  const crop = pixelArea(selection?.area ?? full, width, height);
  const masks =
    selection?.masks.map((m) => pixelMask(m, crop, width, height)) ?? [];
  function surface(transparent = false) {
    const element = document.createElement("canvas");
    element.width = crop.w;
    element.height = crop.h;
    const ctx = element.getContext("2d", { alpha: transparent });
    if (!ctx || !element.captureStream)
      throw Error(
        "This browser cannot record a canvas. Turn off markup or choose a single video input.",
      );
    return ctx;
  }
  const frame = surface();
  // In separate-track mode the camera belongs only in the preview. The screen
  // recorder still receives the cropped and masked canvas, never the raw input.
  const preview = cam && separate ? surface() : frame;
  const overlay = selection ? surface(true) : null;
  function draw() {
    if (base.videoWidth !== width || base.videoHeight !== height) {
      frame.fillStyle = "#000";
      frame.fillRect(0, 0, crop.w, crop.h);
      fail(
        Error(
          "Capture ended because the source dimensions changed. Review the saved recording.",
        ),
      );
      return;
    }
    if (base.readyState < 2) return;
    frame.drawImage(base, crop.x, crop.y, crop.w, crop.h, 0, 0, crop.w, crop.h);
    frame.fillStyle = "#000";
    for (const m of masks) frame.fillRect(m.x, m.y, m.w, m.h);
    if (overlay) frame.drawImage(overlay.canvas, 0, 0);
    if (preview !== frame) preview.drawImage(frame.canvas, 0, 0);
    if (cam) drawCamera(preview, cam, mix);
  }
  const board: Board = {
    width: crop.w,
    height: crop.h,
    camera: cam ? mix : undefined,
    update: draw,
  };
  if (overlay)
    board.marks = (strokes) => {
      drawMarks(overlay, strokes);
      draw();
    };
  draw();
  const visible = preview.canvas.captureStream(fps);
  const screen =
    selection && separate
      ? preview === frame
        ? visible
        : frame.canvas.captureStream(fps)
      : undefined;
  function paint() {
    try {
      draw();
    } catch {
      fail(
        Error("Video composition was interrupted. Review the saved recording."),
      );
    }
  }
  let timer = window.setInterval(paint, 1000 / fps);
  return {
    board,
    limit: async (rate: number) => {
      clearInterval(timer);
      timer = window.setInterval(paint, 1000 / rate);
      return rate;
    },
    visible,
    screen,
    close: () => {
      clearInterval(timer);
      for (const stream of [visible, screen])
        stream?.getTracks().forEach((t) => t.stop());
    },
  };
}
