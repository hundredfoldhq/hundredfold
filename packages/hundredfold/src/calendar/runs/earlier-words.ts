import type { Database as DatabaseType } from "better-sqlite3";
import type { Withheld } from "../privacy/calendar-replies.js";
import { privateBoardsCarried } from "../privacy/detect.js";
import { recordMarks } from "../privacy/marks.js";
import type { Visibility } from "../privacy/readable.js";
import { hearRunSession, readsAllNamedBy } from "../privacy/run-words.js";
import { readRun, recordWordsGiven } from "./store.js";

const memo = <T>(answer: (id: string) => T): ((id: string) => T) => {
  const answers = new Map<string, T>();
  return (id) => {
    if (!answers.has(id)) answers.set(id, answer(id));
    return answers.get(id)!;
  };
};

/**
 * The reason on a block as the run `to` may be given it: an earlier run's only where the calendar's owner (`visibility`)
 * may read, asked now, every Todo those words can name and every private board that run's session carries. `to` is then
 * recorded as given them, and its session carries those boards too. One of these answers for one reply.
 */
export function earlierReasons(db: DatabaseType, visibility: Visibility, to: { runId: string; sessionId: string }) {
  const readsAll = readsAllNamedBy(db, visibility);
  const mayBeGiven = memo((runId) => {
    const from = readRun(db, runId)?.sessionId;
    if (!readsAll(runId) || !hearRunSession(db, visibility, from, new Set())) return false;
    recordWordsGiven(db, runId, to.runId);
    recordMarks(db, to.sessionId, privateBoardsCarried(db, { sessions: from ? [{ id: from }] : [] }));
    return true;
  });
  return ({ runId, reason }: { runId: string | null; reason: string }): { reason: string } & Withheld =>
    (!runId || !reason || mayBeGiven(runId) ? { reason } : { reason: "", reasonWithheld: true });
}
