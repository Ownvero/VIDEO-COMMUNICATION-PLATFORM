// Node's openAsBlob can wrap file sizes at 2^32 (D-026). Use bounded,
// positioned reads and verify the same inode and timestamps on every read.
import { open, stat } from "node:fs/promises";

export class FileSource {
  #identity;
  #path;
  constructor(path, stats, type) {
    this.#identity = stats;
    this.#path = path;
    this.size = Number(stats.size);
    this.type = type;
    if (!stats.isFile() || !Number.isSafeInteger(this.size))
      throw Error("Expected a regular file within the supported size.");
  }

  static async open(path, type = "") {
    return new FileSource(path, await stat(path, { bigint: true }), type);
  }

  async #check(file) {
    const now = await file.stat({ bigint: true });
    if (
      ["dev", "ino", "size", "mtimeNs", "ctimeNs"].some(
        (k) => now[k] !== this.#identity[k],
      )
    )
      throw Error("Source file changed during processing.");
  }

  async read(start, length) {
    if (
      ![start, length].every(Number.isSafeInteger) ||
      start < 0 ||
      length < 0 ||
      start + length > this.size ||
      length > 16 * 1024 * 1024
    )
      throw Error("Invalid file range.");
    const file = await open(this.#path, "r");
    try {
      await this.#check(file);
      const bytes = Buffer.allocUnsafe(length);
      let received = 0;
      while (received < length) {
        const { bytesRead } = await file.read(
          bytes,
          received,
          length - received,
          start + received,
        );
        if (!bytesRead) throw Error("Unexpected end of file.");
        received += bytesRead;
      }
      await this.#check(file);
      return bytes;
    } finally {
      await file.close();
    }
  }

  async *stream(start = 0) {
    while (start < this.size) {
      const bytes = await this.read(
        start,
        Math.min(this.size - start, 4 * 1024 * 1024),
      );
      yield bytes;
      start += bytes.length;
    }
  }
}
