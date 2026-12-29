import fs from "node:fs";

const NUL_SCAN_BYTES = 8192;

/** Whether the content opens like a binary file: a NUL byte up front, which text never has and
 *  a SQLite database, its journals and most other binary formats do. */
export function hasNulByte(buffer: Buffer): boolean {
  return buffer.subarray(0, NUL_SCAN_BYTES).includes(0);
}

/** {@link hasNulByte} for a file on disk, reading only its start. Throws when it cannot be read. */
export function isBinaryFile(file: string): boolean {
  const fd = fs.openSync(file, "r");
  try {
    const head = Buffer.alloc(NUL_SCAN_BYTES);
    return hasNulByte(head.subarray(0, fs.readSync(fd, head, 0, head.length, 0)));
  } finally {
    fs.closeSync(fd);
  }
}
