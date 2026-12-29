import type { GatewayEmit } from "../shared/gateway-events.js";
import type { SessionQueue } from "../sessions/queue.js";
import { addSessionSettledListener } from "../sessions/settled-listeners.js";
import { deletePendingArchivesOfRoot } from "../sessions/todo-archive-pending.js";
import { archiveDoneTodoTree, archiveSettledSession, createBusyCheck, recheckPendingArchives, unarchiveClosedChats, type TodoArchiveEnv } from "../sessions/todo-archive.js";
import { addTodoCommittedStatusListener } from "../work-items/live-events.js";

/**
 * The gateway's wiring for archiving a done top-level Todo's session tree:
 * the trigger (every committed move into `done` of a Todo with no parent, for
 * every actor), the undo of that close, which brings its chats back, the settle
 * listener that archives a session that was busy then, and the boot and periodic
 * re-check of those waiting sessions.
 *
 * The decisions are in `sessions/todo-archive-selection.ts` (what is selected)
 * and `sessions/todo-archive.ts` (the reads and writes); this file only
 * connects them to the gateway's queue and event bus.
 */

/** A waiting session whose settle was missed (a stop, a restart) is found within this long. */
export const PENDING_ARCHIVE_SWEEP_MS = 10 * 60 * 1000;

export function todoArchiveEnv(emit: GatewayEmit, queue: Pick<SessionQueue, "getPendingCount">): TodoArchiveEnv {
  const pendingInMemory = (sessionKey: string): number => queue.getPendingCount(sessionKey);
  return { emit, pendingInMemory, busyCheck: createBusyCheck({ pendingInMemory }) };
}

/**
 * Register the listeners and the sweep. Returns the function that removes them.
 *
 * `autoArchive` is asked on every move into `done` (the `sessions.archiveOnDone` setting, on unless it is
 * `false`), so a change to the setting applies to the next move without a restart. When it answers false
 * nothing is archived on `done`; the bulk "archive all" action is unaffected, and so is a session that was
 * already waiting for its turn to end.
 */
export function startTodoDoneArchive(env: TodoArchiveEnv, autoArchive: () => boolean = () => true): () => void {
  const removeStatusListener = addTodoCommittedStatusListener((event) => {
    const { item, fromStatus, toStatus } = event;
    if (item.parentId !== null) return;
    if (toStatus === "done") { if (autoArchive()) archiveDoneTodoTree(item.id, env); }
    else if (fromStatus === "done") {
      deletePendingArchivesOfRoot(item.id);
      const undone = event.detail?.undoneClose;
      if (typeof undone === "string") unarchiveClosedChats(undone, env.emit);
    }
  });
  const removeSettledListener = addSessionSettledListener((session) => {
    archiveSettledSession(session, env);
  });
  // A restart can have ended the turn a waiting session was held by.
  try { recheckPendingArchives(env); } catch { /* the sweep below tries again */ }
  const timer = setInterval(() => {
    try { recheckPendingArchives(env); } catch { /* the next sweep tries again */ }
  }, PENDING_ARCHIVE_SWEEP_MS);
  timer.unref();
  return () => {
    removeStatusListener();
    removeSettledListener();
    clearInterval(timer);
  };
}
