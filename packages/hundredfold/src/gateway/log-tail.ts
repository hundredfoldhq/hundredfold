import crypto from "node:crypto";
import fs from "node:fs";
import { redactText } from "../shared/redact.js";

/** The most one read sends. A reader further behind than this skips to the newest. */
const MAX_READ_BYTES = 256 * 1024;
/** How much of what came before is checked, to tell that the file is still the one that was being read. */
const SIGNATURE_BYTES = 64;

/** Where a reader has got to: which file, the byte after the last whole line it was sent, and a digest of
 *  what comes just before that, so a truncated or replaced file is never resumed part way into a line. */
interface Position {
  ino: number;
  offset: number;
  signature: string;
}

export interface LogRead {
  lines: string[];
  /** Hand back to read what follows. Null while there is no log file. */
  cursor: string | null;
}

/**
 * The lines written since `cursor`, or the last `initialLines` without one. A rotated log is finished from
 * its `.1` before the new file is started; a truncated one is read again from its start.
 */
export function readLogSince(file: string, cursor: string | null, initialLines: number): LogRead {
  const position = parseCursor(cursor);
  if (!position) return readNewest(file, initialLines);
  return withFile(file, (current) => {
    if (current && holds(current, position)) return read(current, position.offset);
    const rotated = withFile(`${file}.1`, (old) => (old && holds(old, position) ? read(old, position.offset) : null));
    // Mid-rotation there is no new file yet: stay on the old one until there is.
    if (!current) return rotated ?? { lines: [], cursor };
    const fresh = read(current, 0);
    return { lines: [...(rotated?.lines ?? []), ...fresh.lines], cursor: fresh.cursor };
  });
}

interface OpenFile {
  fd: number;
  ino: number;
  size: number;
}

function withFile<T>(path: string, use: (file: OpenFile | null) => T): T {
  let fd: number;
  try {
    fd = fs.openSync(path, "r");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return use(null);
    throw err;
  }
  try {
    const stat = fs.fstatSync(fd);
    return use({ fd, ino: stat.ino, size: stat.size });
  } finally {
    fs.closeSync(fd);
  }
}

function bytesAt(file: OpenFile, start: number, end: number): Buffer {
  const buffer = Buffer.alloc(end - start);
  const count = fs.readSync(file.fd, buffer, 0, buffer.length, start);
  return buffer.subarray(0, count);
}

function signatureAt(file: OpenFile, offset: number): string {
  const before = bytesAt(file, Math.max(0, offset - SIGNATURE_BYTES), offset);
  return crypto.createHash("sha256").update(before).digest("hex").slice(0, 16);
}

function holds(file: OpenFile, position: Position): boolean {
  return file.ino === position.ino && position.offset <= file.size && signatureAt(file, position.offset) === position.signature;
}

/**
 * Whole lines from `offset` on; a line still being written waits for its newline. Redaction reads a line at a
 * time, so a read that would begin inside one, by skipping ahead or from an edited cursor, drops the rest of it.
 */
function read(file: OpenFile, offset: number): LogRead {
  const start = Math.max(offset, file.size - MAX_READ_BYTES);
  let bytes = bytesAt(file, start, file.size);
  let from = start;
  if (start > 0 && bytesAt(file, start - 1, start)[0] !== 10) {
    const newline = bytes.indexOf(10);
    const dropped = newline < 0 ? bytes.length : newline + 1;
    bytes = bytes.subarray(dropped);
    from += dropped;
  }
  const end = bytes.lastIndexOf(10) + 1;
  const next = from + end;
  return {
    lines: redactText(bytes.subarray(0, end).toString("utf-8")).split("\n").filter(Boolean),
    cursor: `${file.ino}.${next}.${signatureAt(file, next)}`,
  };
}

function readNewest(file: string, count: number): LogRead {
  return withFile(file, (current) => {
    if (!current) return { lines: [], cursor: null };
    const all = read(current, 0);
    return { lines: count > 0 ? all.lines.slice(-count) : [], cursor: all.cursor };
  });
}

function parseCursor(cursor: string | null): Position | null {
  const match = cursor?.match(/^(\d+)\.(\d+)\.([0-9a-f]{16})$/);
  return match ? { ino: Number(match[1]), offset: Number(match[2]), signature: match[3] } : null;
}
