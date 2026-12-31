import type { Database as DatabaseType } from "better-sqlite3";
import { hearRunSession, type Withheld } from "../privacy/calendar-replies.js";
import { privateBoardsCarried } from "../privacy/detect.js";
import { markedNotes, recordMarks, recordNoteMarks } from "../privacy/marks.js";
import type { Visibility } from "../privacy/readable.js";
import { readRun, recordWordsGiven, runWordsReader } from "./store.js";

/**
 * An earlier run's words, as a later run may be given them (FR-078). They can name any Todo that run was shown, and any
 * that the runs whose words it was itself given were shown, and so on back.
 */

const memo = <T>(answer: (id: string) => T): ((id: string) => T) => {
  const answers = new Map<string, T>();
  return (id) => {
    if (!answers.has(id)) answers.set(id, answer(id));
    return answers.get(id)!;
  };
};

/** Whether the reader may read every Todo a run's words can name. Each run and each Todo is asked about once. */
function readsAllNamedBy(db: DatabaseType, visibility: Visibility): (runId: string) => boolean {
  const { shownTo, givenTo } = runWordsReader(db);
  const canReadTodo = memo((todoId) => visibility.canReadTodo(todoId));
  // What a run with nothing recorded was shown is not known.
  const readsShown = memo((runId) => {
    const shown = shownTo(runId);
    return shown.length > 0 && shown.every(canReadTodo);
  });
  const given = memo(givenTo);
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
    for (const run of reached) clear.add(run);
    return true;
  });
}

/**
 * The reason on a block as the run `to` may be given it: an earlier run's only where the calendar's owner (`visibility`)
 * may read, asked now, every Todo those words can name and every private board and note that run's session carries. `to`
 * is then recorded as given them, and its session carries those too. One of these answers for one reply.
 */
export function earlierReasons(db: DatabaseType, visibility: Visibility, to: { runId: string; sessionId: string }) {
  const readsAll = readsAllNamedBy(db, visibility);
  const mayBeGiven = memo((runId) => {
    const from = readRun(db, runId)?.sessionId;
    if (!readsAll(runId) || !hearRunSession(db, visibility, from, new Set())) return false;
    recordWordsGiven(db, runId, to.runId);
    recordMarks(db, to.sessionId, privateBoardsCarried(db, { sessions: from ? [{ id: from }] : [] }));
    if (visibility.noteMarked && from) recordNoteMarks(db, to.sessionId, markedNotes(db, [from]));
    return true;
  });
  return ({ runId, reason }: { runId: string | null; reason: string }): { reason: string } & Withheld =>
    (!runId || !reason || mayBeGiven(runId) ? { reason } : { reason: "", reasonWithheld: true });
}
