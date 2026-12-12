// Small GIF89a writer for opaque, full-canvas Studio frames.
// https://www.w3.org/Graphics/GIF/spec-gif89a.txt
type Palette = { bits: 7 | 8; colors: Uint8Array };
function bucket(data: Uint8ClampedArray, i: number, bits: number) {
  // Reserve three bits for green and at least two for each other channel.
  return (
    ((data[i] >>> (13 - bits)) << 5) |
    ((data[i + 1] & 224) >>> 3) |
    (data[i + 2] >>> 6)
  );
}

// Average each occupied bin so solid areas keep their original colours.
export function quantize(data: Uint8ClampedArray, limit: 128 | 256): Palette {
  const bits = limit === 128 ? 7 : 8;
  const count = new Uint32Array(limit);
  const sum = new Float64Array(limit * 3);
  const colors = new Uint8Array(limit * 3);
  for (let i = 0; i < data.length; i += 4) {
    const index = bucket(data, i, bits);
    count[index]++;
    for (let ch = 0; ch < 3; ch++) sum[index * 3 + ch] += data[i + ch];
  }
  for (let i = 0; i < colors.length; i++)
    colors[i] = Math.round(sum[i] / (count[Math.floor(i / 3)] || 1));
  return { bits, colors };
}
export function applyPalette(data: Uint8ClampedArray, palette: Palette) {
  const pixels = new Uint8Array(data.length / 4);
  for (let i = 0; i < pixels.length; i++)
    pixels[i] = bucket(data, 4 * i, palette.bits);
  return pixels;
}

// Codes are packed least-significant bit first, across 255-byte blocks.
function compress(indices: Uint8Array, bits: number) {
  const clear = 1 << bits,
    stop = clear + 1;
  const output = new Uint8Array(indices.length * 2 + 32);
  const dictionary = new Map<number, number>();
  let next = clear + 2,
    width = bits + 1,
    pending = 0,
    length = 0,
    pos = 1,
    block = 0;
  function writeByte(value: number) {
    if (pos - block === 256) {
      output[block] = 255;
      block = pos++;
    }
    output[pos++] = value;
  }
  function emit(value: number) {
    pending |= value << length;
    length += width;
    while (length >= 8) {
      writeByte(pending & 255);
      pending >>>= 8;
      length -= 8;
    }
  }
  emit(clear);
  let current = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const index = indices[i],
      pair = (current << 8) | index;
    const known = dictionary.get(pair);
    if (known !== undefined) {
      current = known;
      continue;
    }
    emit(current);
    // The decoder adds a dictionary entry after consuming the next code.
    if (next === 4096) {
      emit(clear);
      dictionary.clear();
      next = clear + 2;
      width = bits + 1;
    } else {
      if (next === 1 << width) width++;
      dictionary.set(pair, next++);
    }
    current = index;
  }
  emit(current);
  if (next === 1 << width && width < 12) width++;
  emit(stop);
  if (length) writeByte(pending);
  output[block] = pos - block - 1;
  output[pos++] = 0;
  return output.slice(0, pos);
}

export function GIFEncoder() {
  const parts: Uint8Array[] = [];
  let w = 0,
    h = 0,
    finished = false;
  const push = (...data: number[]) => parts.push(Uint8Array.from(data));
  const string = (value: string) => parts.push(new TextEncoder().encode(value));
  return {
    writeFrame(
      pixels: Uint8Array,
      width: number,
      height: number,
      { palette, delay }: { palette: Palette; delay: number },
    ) {
      if (
        finished ||
        ![width, height].every(
          (n) => Number.isInteger(n) && n > 0 && n <= 65535,
        ) ||
        (w && (w !== width || h !== height)) ||
        pixels.length !== width * height ||
        !Number.isFinite(delay) ||
        delay < 0 ||
        delay > 655350
      )
        throw Error("Invalid GIF frame.");
      if (!w) {
        w = width;
        h = height;
        string("GIF89a");
        push(w, w >> 8, h, h >> 8, 0x70, 0, 0, 0x21, 0xff, 11);
        string("NETSCAPE2.0");
        push(3, 1, 0, 0, 0);
      }
      const ticks = Math.round(delay / 10);
      push(0x21, 0xf9, 4, 4, ticks, ticks >> 8, 0, 0);
      push(0x2c, 0, 0, 0, 0, w, w >> 8, h, h >> 8, 0x80 | (palette.bits - 1));
      parts.push(palette.colors);
      push(palette.bits);
      parts.push(compress(pixels, palette.bits));
    },
    finish() {
      if (!w) throw Error("Cannot finish an empty GIF.");
      if (!finished) push(0x3b);
      finished = true;
    },
    bytes() {
      if (!finished) throw Error("GIF is unfinished.");
      const bytes = new Uint8Array(
        parts.reduce((n, part) => n + part.length, 0),
      );
      let pos = 0;
      for (const part of parts) {
        bytes.set(part, pos);
        pos += part.length;
      }
      return bytes;
    },
  };
}
