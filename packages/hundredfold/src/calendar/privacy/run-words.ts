import type { Database as DatabaseType } from "better-sqlite3";
import { readRun, runWordsReader } from "../runs/store.js";
import { notesCarried, privateBoardsCarried } from "./detect.js";
import { recordMarks, recordNoteMarks } from "./marks.js";
import type { Visibility } from "./readable.js";
import { noteHeard } from "./words.js";

/**
 * Who may have a scheduler run's words (FR-073, FR-078). They can name any Todo that run was shown, and any that the
 * runs whose words it was itself given were shown, and so on back. A reader gets them only where they may read, asked
 * now, every one of those, every private board the run's session carries and every note it is marked with
 * (specs/025-notes-canvas, FR-032). A session given them is marked with all of those boards, as they are now: one may
 * have been made private, or a Todo moved to it, since the run. It takes the run session's note marks too.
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

/** The private boards a run's session carries and the notes it is marked with. */
function sessionCarries(db: DatabaseType, visibility: Visibility, sessionId: string | null | undefined): { boards: string[]; notes: string[] } {
  const carried = { sessions: sessionId ? [{ id: sessionId }] : [] };
  return { boards: privateBoardsCarried(db, carried), notes: visibility.noteMarked ? notesCarried(db, carried) : [] };
}

const readsAllOf = (visibility: Visibility, { boards, notes }: { boards: string[]; notes: string[] }): boolean =>
  boards.every((board) => visibility.canReadBoard(board)) && notes.every((note) => visibility.canReadNote(note));

/** Whether the reader may read everything a run's session carries. Nothing is marked by asking. */
export const readsRunSession = (db: DatabaseType, visibility: Visibility, sessionId: string | null | undefined): boolean =>
  readsAllOf(visibility, sessionCarries(db, visibility, sessionId));

/**
 * A run's words go to whoever may read everything its session carries. A session given them is marked with that
 * (FR-078), and `heard` collects the run's session for the reply's notice (FR-077). What the words can name is marked by
 * `runHearer`, not here.
 */
export function hearRunSession(
  db: DatabaseType, visibility: Visibility, sessionId: string | null | undefined, heard: Set<string>,
): boolean {
  const carried = sessionCarries(db, visibility, sessionId);
  if (!readsAllOf(visibility, carried)) return false;
  if (sessionId && visibility.reader.kind === "session") {
    recordMarks(db, visibility.reader.sessionId, carried.boards);
    recordNoteMarks(db, visibility.reader.sessionId, carried.notes);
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
    if (!visibility.anyMarked) return true;
    const sessionId = readRun(db, runId)?.sessionId;
    // The session is asked about first, so that `named` holds only the Todos of words that are given.
    if (!readsRunSession(db, visibility, sessionId) || !readsAll(runId)) return false;
    hearRunSession(db, visibility, sessionId, heard);
    if (visibility.reader.kind === "session" && named.size > marked) {
      marked = named.size;
      const boards = privateBoardsCarried(db, { todos: named });
      recordMarks(db, visibility.reader.sessionId, boards);
      noteHeard(heard, boards);
    }
    return true;
  });
}
