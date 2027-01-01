import type { Database as DatabaseType } from "better-sqlite3";
import { readRun, runWordsReader } from "../runs/store.js";
import { privateBoardsCarried } from "./detect.js";
import { recordMarks } from "./marks.js";
import { markedReader, type Visibility } from "./readable.js";
import { noteHeard } from "./words.js";

/**
 * Who may have a scheduler run's words (FR-073, FR-078). They can name any Todo that run was shown, and any that the
 * runs whose words it was itself given were shown, and so on back. A reader gets them only where they may read, asked
 * now, every one of those, and every private board the run's session carries. A session given them is marked with all
 * of those boards, as they are now: one may have been made private, or a Todo moved to it, since the run.
 */

/** Each id is asked about once. */
export const memo = <T>(answer: (id: string) => T): ((id: string) => T) => {
  const answers = new Map<string, T>();
  return (id) => {
    if (!answers.has(id)) answers.set(id, answer(id));
    return answers.get(id)!;
  };
};

/**
 * Whether the reader may read every Todo a run's words can name. Each run and each Todo is asked about once. `named`
 * collects the Todos of every run that passed, with those behind it, while any board is private.
 */
export function readsAllNamedBy(db: DatabaseType, visibility: Visibility, named: Set<string>): (runId: string) => boolean {
  const reader = runWordsReader(db);
  const shownTo = memo(reader.shownTo);
  const canReadTodo = memo((todoId) => visibility.canReadTodo(todoId));
  // What a run with nothing recorded was shown is not known.
  const readsShown = memo((runId) => {
    const shown = shownTo(runId);
    return shown.length > 0 && shown.every(canReadTodo);
  });
  const given = memo(reader.givenTo);
  const clear = new Set<string>();
  return memo((runId) => {
    // Kept from nothing, so there is nothing to look for.
    if (!visibility.active) return true;
    const reached = new Set([runId]);
    for (const run of reached) {
      if (clear.has(run)) continue;
      if (!readsShown(run)) return false;
      for (const source of given(run)) reached.add(source);
    }
    for (const run of reached) {
      if (clear.has(run)) continue;
      clear.add(run);
      for (const todoId of shownTo(run)) named.add(todoId);
    }
    return true;
  });
}

const sessionBoards = (db: DatabaseType, sessionId: string | null | undefined): string[] =>
  privateBoardsCarried(db, { sessions: sessionId ? [{ id: sessionId }] : [] });

/** Whether the reader is on every private board a run's session carries. Nothing is marked by asking. */
export const readsSessionBoards = (db: DatabaseType, visibility: Visibility, sessionId: string | null | undefined): boolean =>
  sessionBoards(db, sessionId).every((board) => visibility.canReadBoard(board));

/**
 * The private boards a run's session carries: its words go to whoever is on every one of them. A session given them is
 * marked with those (FR-078), and `heard` collects the run's session for the reply's notice (FR-077). What the words
 * can name is marked by `runHearer`, not here.
 */
export function hearRunSession(
  db: DatabaseType, visibility: Visibility, sessionId: string | null | undefined, heard: Set<string>,
): boolean {
  const boards = sessionBoards(db, sessionId);
  if (!boards.every((board) => visibility.canReadBoard(board))) return false;
  const hearer = markedReader(visibility.reader);
  if (sessionId && hearer) {
    recordMarks(db, hearer, boards);
    heard.add(sessionId);
  }
  return true;
}

/** Whether this reply's reader may have a run's words, by the run's id. */
export type HearRun = (runId: string) => boolean;

/**
 * One of these answers for one reply. The calendar is as open to a run's words as to anything else on it, so more people
 * may have them than may read its transcript: a run on a member's calendar is read whole by that member alone (call C38).
 */
export function runHearer(db: DatabaseType, visibility: Visibility, heard: Set<string>): HearRun {
  const named = new Set<string>();
  const readsAll = readsAllNamedBy(db, visibility, named);
  // `named` only grows, so there is nothing new to mark while it is the size it was last marked at.
  let marked = 0;
  return memo((runId) => {
    if (!visibility.active) return true;
    const sessionId = readRun(db, runId)?.sessionId;
    // The session's boards are asked first, so that `named` holds only the Todos of words that are given.
    if (!readsSessionBoards(db, visibility, sessionId) || !readsAll(runId)) return false;
    hearRunSession(db, visibility, sessionId, heard);
    const hearer = markedReader(visibility.reader);
    if (hearer && named.size > marked) {
      marked = named.size;
      const boards = privateBoardsCarried(db, { todos: named });
      recordMarks(db, hearer, boards);
      noteHeard(heard, boards);
    }
    return true;
  });
}
