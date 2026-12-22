import fs from "node:fs";
import { errorCode, isGone, onDisk, reasonOf, shown } from "./names.js";
import { READ_WHOLE_BYTES, readLarge, readSettled } from "./read-file.js";
import type { Entry, Gap } from "./survey.js";
import { ending, memberHeader, padding, type Member } from "./tar-writer.js";

/** What became of the entries, known once the archive has been written. */
export interface Outcome {
  /** Could not be read, so they are not in the archive. */
  gaps: Gap[];
  /** In the archive, but written to all the while they were read, or not readable to the end. */
  maybeDamaged: string[];
  /** Removed between being listed and being read. */
  gone: string[];
}

/** Not through a link put there since it was listed, and without waiting for a writer if it is now a pipe. */
const READ_ONLY = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);

function describe(entry: Entry, stats: fs.Stats): Pick<Member, "name" | "mode" | "uid" | "gid" | "mtime"> {
  const name = Buffer.from(`./${entry.path}${stats.isDirectory() ? "/" : ""}`, "latin1");
  return { name, mode: stats.mode, uid: stats.uid, gid: stats.gid, mtime: stats.mtimeMs / 1000 };
}

async function* fileBlocks(home: string, entry: Entry, outcome: Outcome): AsyncGenerator<Buffer> {
  const descriptor = fs.openSync(entry.copy ?? onDisk(home, entry.path), READ_ONLY);
  try {
    const stats = fs.fstatSync(descriptor);
    // A copied database keeps the mode and time of the one it was made from.
    const about = { ...describe(entry, entry.copy ? fs.statSync(onDisk(home, entry.path)) : stats), type: "file" as const };
    if (stats.size > READ_WHOLE_BYTES) {
      yield memberHeader({ ...about, size: stats.size });
      if (!(yield* readLarge(descriptor, stats.size))) outcome.maybeDamaged.push(shown(entry.path));
      yield padding(stats.size);
      return;
    }
    const { contents, settled } = await readSettled(descriptor);
    if (!settled) outcome.maybeDamaged.push(shown(entry.path));
    yield Buffer.concat([memberHeader({ ...about, size: contents.length }), contents, padding(contents.length)]);
  } finally {
    fs.closeSync(descriptor);
  }
}

/** Sockets, pipes and devices hold nothing to save. */
async function* entryBlocks(home: string, entry: Entry, outcome: Outcome): AsyncGenerator<Buffer> {
  const source = onDisk(home, entry.path);
  const stats = fs.lstatSync(source);
  if (stats.isDirectory()) yield memberHeader({ ...describe(entry, stats), type: "folder", size: 0 });
  else if (stats.isSymbolicLink()) {
    yield memberHeader({ ...describe(entry, stats), type: "link", size: 0, target: fs.readlinkSync(source, { encoding: "buffer" }) });
  } else if (stats.isFile()) yield* fileBlocks(home, entry, outcome);
}

/**
 * The archive of `entries`, as a tar stream. Written here rather than by `tar`, which can say that something went wrong
 * but not reliably what: here each file is known to be saved, gone, unreadable or changing, and one never costs the rest.
 */
export async function* archiveEntries(home: string, entries: readonly Entry[], outcome: Outcome): AsyncGenerator<Buffer> {
  let written = 0;
  for (const entry of entries) {
    if (entry.leftOut) continue;
    let begun = false;
    try {
      for await (const block of entryBlocks(home, entry, outcome)) {
        begun = true;
        written += block.length;
        yield block;
      }
    } catch (error) {
      if (begun) throw error;
      if (isGone(error)) outcome.gone.push(shown(entry.path));
      else outcome.gaps.push({ path: shown(entry.path), reason: errorCode(error) === "ELOOP" ? "it was replaced by a link while being read" : reasonOf(error) });
    }
  }
  yield ending(written);
}
