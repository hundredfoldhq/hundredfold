import crypto from "node:crypto";
import fs from "node:fs";
import { setTimeout as pause } from "node:timers/promises";

/** A file up to this size is read whole before any of it is archived, so one caught mid-write can be read again. */
export const READ_WHOLE_BYTES = 32 * 1024 * 1024;
const CHUNK = 1024 * 1024;
const ATTEMPTS = 5;
const BETWEEN_ATTEMPTS_MS = 20;

const isUnchanged = (before: fs.BigIntStats, after: fs.BigIntStats): boolean =>
  before.size === after.size && before.mtimeNs === after.mtimeNs && before.ctimeNs === after.ctimeNs;

const stat = (descriptor: number): fs.BigIntStats => fs.fstatSync(descriptor, { bigint: true });

/** Fills `target` from `position`, and returns how much of it the file had. */
function readInto(descriptor: number, target: Buffer, position: number): number {
  let filled = 0;
  while (filled < target.length) {
    const read = fs.readSync(descriptor, target, filled, target.length - filled, position + filled);
    if (read === 0) break;
    filled += read;
  }
  return filled;
}

function readWhole(descriptor: number, size: number): Buffer {
  const contents = Buffer.allocUnsafe(size);
  return contents.subarray(0, readInto(descriptor, contents, 0));
}

export interface WholeRead {
  contents: Buffer;
  /** The file held exactly these bytes at some moment, or as far as they go when it was only being added to. */
  settled: boolean;
}

/** Whether `later` is `earlier` with more after it. Out of an empty file anything could have grown, so that says nothing. */
const extendsReading = (earlier: Buffer, later: Buffer): boolean => earlier.length > 0 && later.subarray(0, earlier.length).equals(earlier);

/**
 * Reads a file that something may be writing. It is read again until two looks at its times agree. One that is only
 * added to, as a log is, may never stop, and what was read of it is still whole: every reading then starts with the one
 * before. Returns undefined for a file that is, or becomes, too large to hold.
 */
export async function readSettled(descriptor: number): Promise<WholeRead | undefined> {
  let onlyGrew = true;
  let last: Buffer | undefined;
  for (let attempt = 1; ; attempt += 1) {
    const before = stat(descriptor);
    if (before.size > READ_WHOLE_BYTES) return undefined;
    const contents = readWhole(descriptor, Number(before.size));
    if (last) onlyGrew = onlyGrew && extendsReading(last, contents);
    last = contents;
    const after = stat(descriptor);
    if (isUnchanged(before, after) && contents.length === Number(after.size)) return { contents, settled: true };
    if (attempt === ATTEMPTS) return { contents, settled: onlyGrew };
    await pause(BETWEEN_ATTEMPTS_MS);
  }
}

export interface LargeRead {
  size: number;
  /** Exactly `size` bytes. Returns whether they are what the file held. */
  chunks: AsyncGenerator<Buffer, boolean>;
}

/** Reads a file too large to hold, as far as it goes now. */
export function readLarge(descriptor: number): LargeRead {
  const before = stat(descriptor);
  return { size: Number(before.size), chunks: chunksOf(descriptor, before) };
}

/** A short or failed read is made up with zeros, because the archive has already promised that many bytes. */
async function* chunksOf(descriptor: number, before: fs.BigIntStats): AsyncGenerator<Buffer, boolean> {
  const size = Number(before.size);
  const hash = crypto.createHash("sha256");
  let whole = true;
  for (let position = 0; position < size; position += CHUNK) {
    const chunk = Buffer.alloc(Math.min(CHUNK, size - position));
    try {
      whole = whole && readInto(descriptor, chunk, position) === chunk.length;
    } catch {
      whole = false;
    }
    hash.update(chunk);
    yield chunk;
  }
  return whole && (isUnchanged(before, stat(descriptor)) || hash.digest("hex") === hashOf(descriptor, size));
}

/** Of the first `size` bytes as they are now. */
function hashOf(descriptor: number, size: number): string {
  const hash = crypto.createHash("sha256");
  const chunk = Buffer.alloc(CHUNK);
  try {
    for (let position = 0; position < size; position += CHUNK) {
      const wanted = chunk.subarray(0, Math.min(CHUNK, size - position));
      hash.update(wanted.subarray(0, readInto(descriptor, wanted, position)));
    }
  } catch {
    return "";
  }
  return hash.digest("hex");
}
