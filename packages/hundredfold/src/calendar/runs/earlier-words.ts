import type { Database as DatabaseType } from "better-sqlite3";
import type { Withheld } from "../privacy/calendar-replies.js";
import { privateBoardsCarried } from "../privacy/detect.js";
import { recordMarks } from "../privacy/marks.js";
import { PRIVATE_NOTICE_KEY, privateNotice } from "../privacy/notice.js";
import type { Visibility } from "../privacy/readable.js";
import { hearRunSession, memo, readsAllNamedBy } from "../privacy/run-words.js";
import { readRun, recordWordsGiven } from "./store.js";

/**
 * The reason on a block as the run `to` may be given it: an earlier run's only where the calendar's owner (`visibility`)
 * may read, asked now, every Todo those words can name and every private board that run's session carries. `to` is then
 * recorded as given them, and its session carries those boards too, with the private boards, as they are now, of every
 * Todo the words can name. `told` collects those last, for `givenNotice`. One of these answers for one reply.
 */
export function earlierReasons(
  db: DatabaseType, visibility: Visibility, to: { runId: string; sessionId: string }, told = new Set<string>(),
) {
  const named = new Set<string>();
  const readsAll = readsAllNamedBy(db, visibility, named);
  const mayBeGiven = memo((runId) => {
    const from = readRun(db, runId)?.sessionId;
    if (!readsAll(runId) || !hearRunSession(db, visibility, from, new Set())) return false;
    recordWordsGiven(db, runId, to.runId);
    const boards = privateBoardsCarried(db, { todos: named });
    for (const board of boards) told.add(board);
    recordMarks(db, to.sessionId, [...boards, ...privateBoardsCarried(db, { sessions: from ? [{ id: from }] : [] })]);
    return true;
  });
  return ({ runId, reason }: { runId: string | null; reason: string }): { reason: string } & Withheld =>
    (!runId || !reason || mayBeGiven(runId) ? { reason } : { reason: "", reasonWithheld: true });
}

/**
 * What a reply to a run opens with when the words it was given can name a private board (FR-077): everything its
 * session now carries, since a notice written here stands for the whole reply.
 */
export function givenNotice(db: DatabaseType, sessionId: string, told: ReadonlySet<string>): { [PRIVATE_NOTICE_KEY]?: string } {
  const notice = told.size > 0 ? privateNotice(db, { sessions: [{ id: sessionId }] }, sessionId) : undefined;
  return notice ? { [PRIVATE_NOTICE_KEY]: notice } : {};
}
