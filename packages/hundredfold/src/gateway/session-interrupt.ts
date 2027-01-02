// Cutting a session's turn short. A leaf module: the stop route, the board walk
// and the stop's own bookkeeping (`session-stop.ts`) all reach it, and none of
// them may pull `api.ts` in behind it.
import { appSessionFailed } from "../apps/side-session-hook.js";
import type { Engine, Session } from "../shared/types.js";
import { isInterruptibleEngine, mayHaveSessionServer, mayHaveTypedTurn } from "../shared/types.js";
import { isBackgroundTasksSource, type BackgroundTaskWait } from "../shared/session-waits.js";
import { updateSession } from "../sessions/registry.js";
import { notifySessionSettled } from "../sessions/settled-listeners.js";
import { closeQueueRows } from "../sessions/queue-stop.js";
import type { ApiContext } from "./api.js";

/** Every engine that may hold a process for the session: its own, and any it ran on before. */
function enginesOf(context: ApiContext, session: Session): Set<Engine> {
  const engines = new Set<Engine>();
  const primary = context.sessionManager.getEngine(session.engine);
  const pty = context.ptyViewEngines?.[session.engine];
  if (primary) engines.add(primary);
  if (pty) engines.add(pty);
  for (const engine of context.sessionManager.getEngines().values()) engines.add(engine);
  for (const engine of Object.values(context.ptyViewEngines ?? {})) engines.add(engine);
  return engines;
}

/** The background tasks the session's engines are tracking for it now. */
export function sessionBackgroundTasks(context: ApiContext, session: Session): BackgroundTaskWait[] {
  const tasks = new Map<string, BackgroundTaskWait>();
  for (const engine of enginesOf(context, session)) {
    if (!isBackgroundTasksSource(engine)) continue;
    for (const task of engine.backgroundTasks(session.id).tasks) tasks.set(task.id, task);
  }
  return [...tasks.values()];
}

/** Whether one of the session's engine processes is up with a turn the operator typed into its terminal. */
export function hasOpenTypedTurn(context: ApiContext, session: Session): boolean {
  return [...enginesOf(context, session)].some((engine) => mayHaveTypedTurn(engine) && engine.hasOpenTypedTurn(session.id));
}

/** After a stop: when the session's scope may be ended, or null for at once. Only a server that outlives its turn is waited for. */
export function sessionServerSettled(context: ApiContext, session: Session): Promise<void> | null {
  for (const engine of enginesOf(context, session)) {
    const settled = mayHaveSessionServer(engine) ? engine.retireServer(session.id) : null;
    if (settled) return settled;
  }
  return null;
}

export function killSessionEngines(context: ApiContext, session: Session, reason: string): void {
  for (const engine of enginesOf(context, session)) {
    if (isInterruptibleEngine(engine)) engine.kill(session.id, reason);
  }
  // Reached for a terminal only on delete: /stop and /reset refuse terminals.
  context.terminalEngine?.forget(session.id);
  // Every caller ends the session's work on purpose: a stop, a reset, a deletion. An app waiting on it hears so.
  appSessionFailed(session, reason);
}

/** Kill a session's turn and drop what waits behind it. The queue rows are closed too: clearing the live lane
 *  alone would leave them for a later restart, or the next message, to run. The messages stay in the transcript. */
export function discardSessionTurns(context: ApiContext, session: Session, reason: string): void {
  killSessionEngines(context, session, reason);
  context.sessionManager.getQueue().clearQueue(session.sessionKey || session.sourceRef || session.id);
  closeQueueRows(session.id);
}

/** Stop a session's turn the way `POST /api/sessions/:id/stop` does: discard
 *  its turns and leave the record interrupted (recoverable).
 *  Shared with the board walk and the calendar, which stop their own turns. */
export function interruptSessionTurn(context: ApiContext, session: Session, reason: string, lastError: string): void {
  discardSessionTurns(context, session, reason);
  const stopped = updateSession(session.id, { status: "interrupted", attemptOutcome: "interrupted", lastActivity: new Date().toISOString(), lastError });
  context.emit("session:stopped", { sessionId: session.id });
  // A stop writes no settle receipt, so whatever waited for this session to be at rest is told here.
  if (stopped) notifySessionSettled(stopped);
}

