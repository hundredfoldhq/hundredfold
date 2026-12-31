import type { Database as DatabaseType } from "better-sqlite3";
import type { Withheld } from "../privacy/calendar-replies.js";
import { privateBoardsCarried } from "../privacy/detect.js";
import { markedNotes, recordMarks, recordNoteMarks } from "../privacy/marks.js";
import type { Visibility } from "../privacy/readable.js";
import { memo, readsAllNamedBy, readsRunSession } from "../privacy/run-words.js";
import { readRun, recordWordsGiven } from "./store.js";

/** What the notice on a reply that gives earlier runs' words is written for. */
export const nothingTold = () => ({ boards: new Set<string>(), sessions: [] as Array<{ id: string }> });

/**
 * The reason on a block as the run `to` may be given it: an earlier run's only where the calendar's owner (`visibility`)
 * may read, asked now, every Todo those words can name and every private board and note that run's session carries. `to`
 * is then recorded as given them, and its session carries those too, with the private boards, as they are now, of every
 * Todo the words can name. `told` collects all of the boards and the earlier runs' sessions, whose notes the reply's notice
 * has to name as well. One of these answers for one reply.
 */
export function earlierReasons(
  db: DatabaseType, visibility: Visibility, to: { runId: string; sessionId: string }, told = nothingTold(),
) {
  const named = new Set<string>();
  const readsAll = readsAllNamedBy(db, visibility, named);
  const mayBeGiven = memo((runId) => {
    const from = readRun(db, runId)?.sessionId;
    // The session is asked about first, so that `named` holds only the Todos of words that are given.
    if (!readsRunSession(db, visibility, from) || !readsAll(runId)) return false;
    recordWordsGiven(db, runId, to.runId);
    const boards = privateBoardsCarried(db, { sessions: from ? [{ id: from }] : [], todos: named });
    for (const board of boards) told.boards.add(board);
    if (from) told.sessions.push({ id: from });
    recordMarks(db, to.sessionId, boards);
    if (visibility.noteMarked && from) recordNoteMarks(db, to.sessionId, markedNotes(db, [from]));
    return true;
  });
  return ({ runId, reason }: { runId: string | null; reason: string }): { reason: string } & Withheld =>
    (!runId || !reason || mayBeGiven(runId) ? { reason } : { reason: "", reasonWithheld: true });
}
