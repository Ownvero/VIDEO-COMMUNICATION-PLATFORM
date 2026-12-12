declare module "gifenc" {
  type Palette = number[][];
  export function GIFEncoder(): {
    writeFrame(
      index: Uint8Array,
      w: number,
      h: number,
      options: { palette: Palette; delay: number },
    ): void;
    finish(): void;
    bytes(): Uint8Array<ArrayBuffer>;
  };
  export function quantize(data: Uint8ClampedArray, count: number): Palette;
  export function applyPalette(
    data: Uint8ClampedArray,
    palette: Palette,
  ): Uint8Array;
}
declare module "*.css";
