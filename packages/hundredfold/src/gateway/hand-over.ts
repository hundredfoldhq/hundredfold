import { inheritMarks, recordMarks } from "../calendar/privacy/marks.js";
import { initDb } from "../shared/db.js";
import { marksSessionOf } from "./named-session.js";
import type { CallerIdentity } from "./session-comm-guards.js";

/**
 * FR-078: a session that hands words to another passes its private marks on with them. `write` is what stores the words,
 * and the mark is written in the same transaction: a mark that cannot be written stores nothing, and a write that fails
 * or does nothing leaves no mark, which would be for good. `write` sends no live frame; the caller sends those once this
 * has returned, when who may read the other session is settled.
 *
 * `to` is asked after the write, so it can name a session the write made, and names nothing where nothing was handed over.
 * Only a session hands marks on, one the gateway's token names included (`named-session.ts`), and writing to itself hands on nothing and does not renew its marks.
 */
export function handOver<T>(from: CallerIdentity, write: () => T, to: (written: T) => ReadonlyArray<string | undefined>): T {
  const db = initDb();
  return db.transaction(() => {
    const written = write();
    const by = marksSessionOf(from);
    if (by === undefined) return written;
    for (const target of to(written)) if (target && target !== by) inheritMarks(db, by, target);
    return written;
  }).immediate();
}

/** Where words being stored are from, for the marks they carry: the sessions that wrote them, and the private boards they say something of. */
export interface WordsFrom {
  wordsOf?: string | readonly string[];
  boards?: readonly string[];
}

/** `write`, which stores words in the chat `to` names: that chat is marked for where they are from in the same transaction, or nothing is stored. */
export function storeMarked<T>({ wordsOf, boards = [] }: WordsFrom, write: () => T, to: (written: T) => string | undefined): T {
  const writers = [wordsOf ?? []].flat();
  if (writers.length === 0 && boards.length === 0) return write();
  const db = initDb();
  return db.transaction(() => {
    const written = write();
    const chat = to(written);
    if (!chat) return written;
    for (const by of writers) if (by !== chat) inheritMarks(db, by, chat);
    recordMarks(db, chat, boards);
    return written;
  }).immediate();
}
