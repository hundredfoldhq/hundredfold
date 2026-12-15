import fs from "node:fs";
import { getQueueItem } from "../sessions/queue-item-registry.js";
import { hasLoginStop, listLoginStops, sessionLoginKey, takeLoginStops, type LoginStop } from "../sessions/login-stops.js";
import { getSession } from "../sessions/registry.js";
import { isStoppedByUser } from "../sessions/stopped-marker.js";
import type { Session } from "../shared/types.js";
import { getWorkItem } from "../work-items/store.js";
import type { ApiContext } from "./api.js";
import { resumePendingQueueItem } from "./callback-queue-recovery.js";
import { orgRegistry } from "./org-registry.js";

/** A session a signed-out login stopped, as the Limits page lists it. */
export interface StoppedSession {
  id: string;
  title: string;
  employee?: string;
  /** ISO. When its oldest owed turn was refused. */
  stoppedAt: string;
}

/** A session and the turns it is owed. */
export interface OwedSession {
  session: Session;
  loginKey: string;
  stops: LoginStop[];
  ref: StoppedSession;
}

/** Why an owed session is not restarted. `keep`: it may be at the next press, so it stays listed. */
export interface NotRestarted { reason: string; keep?: true }

function owedSession(session: Session, stops: LoginStop[]): OwedSession {
  const title = session.title?.trim() || session.employee || `Session ${session.id.slice(0, 8)}`;
  return {
    session, stops, loginKey: stops[0]!.loginKey,
    ref: { id: session.id, title, ...(session.employee ? { employee: session.employee } : {}), stoppedAt: stops[0]!.stoppedAt },
  };
}

/** Every session owed a turn, the longest waiting first. */
export function owedSessions(): OwedSession[] {
  const bySession = new Map<string, LoginStop[]>();
  for (const stop of listLoginStops()) bySession.set(stop.sessionId, [...(bySession.get(stop.sessionId) ?? []), stop]);
  return [...bySession].flatMap(([id, stops]) => {
    const session = getSession(id);
    return session ? [owedSession(session, stops)] : [];
  });
}

/** The scheduled job whose fire this session is, when the fire itself is what it owes (not a message sent to it since). */
function cronJobOf(owed: OwedSession): string | undefined {
  const job = owed.session.source === "cron" ? owed.session.transportMeta?.cronJobId : undefined;
  return typeof job === "string" && owed.stops.every((stop) => stop.queueItemId === null) ? job : undefined;
}

/** A job fires on its schedule whether or not its login works; one run afterwards is what it was for, not one per missed fire. */
function laterFireOwed(owed: OwedSession, all: readonly OwedSession[]): boolean {
  const job = cronJobOf(owed);
  return job !== undefined && all.slice(all.findIndex((other) => other.ref.id === owed.ref.id) + 1).some((other) => cronJobOf(other) === job);
}

/** Another attempt, or this one after all: a turn reported as failed can still be answered late, under the same attempt. */
function hasRunSince({ session, stops }: OwedSession): boolean {
  return session.attemptToken !== stops.at(-1)!.attemptToken || session.attemptOutcome === "succeeded" || session.attemptOutcome === "interrupted";
}

/** Refused, and not yet written down as failed. */
function stillClosing({ session, stops }: OwedSession): boolean {
  return session.attemptOutcome !== "failed" || stops.some((stop) => stop.queueItemId !== null && getQueueItem(stop.queueItemId)?.status === "running");
}

function closedTodo(session: Session): string | undefined {
  const todo = session.workItemId ? getWorkItem(session.workItemId) : undefined;
  return todo?.status === "done" || todo?.status === "cancelled" ? todo.id : undefined;
}

/** What has become of the session since its login stopped it, when that means nobody should restart it. */
function movedOn(owed: OwedSession, context: ApiContext): string | undefined {
  const { session } = owed;
  // A connector's `/new` keeps a Todo's old session as evidence under an `archived:` key.
  if (session.archivedAt || session.sessionKey?.startsWith("archived:")) return "it was archived";
  if (isStoppedByUser(session)) return "it was stopped";
  if (hasRunSince(owed)) return "it has run or been reset since";
  const config = context.getConfig();
  const employee = session.employee ? orgRegistry(config).get(session.employee) : undefined;
  if (sessionLoginKey(session, employee, config) !== owed.loginKey) return "it now runs on another login";
  const todo = closedTodo(session);
  return todo && `its Todo ${todo} is closed`;
}

/** What is in the way of a session that should be restarted, and may not be next time. */
function heldUp(owed: OwedSession, context: ApiContext): string | undefined {
  const { session } = owed;
  if (!context.sessionManager.getEngine(session.engine)) return "its engine is not available";
  if (context.sessionManager.getQueue().isPaused(session.sessionKey || session.sourceRef)) return "its queue is paused";
  return stillClosing(owed) ? "its last turn is still closing" : undefined;
}

export function whyNotRestarted(owed: OwedSession, all: readonly OwedSession[], context: ApiContext): NotRestarted | undefined {
  const gone = movedOn(owed, context);
  if (gone) return { reason: gone };
  if (laterFireOwed(owed, all)) return { reason: "a later run of the same scheduled job replaces it" };
  // A connector's downloads are deleted with its turn. Sending the words without them would be a different message.
  if (owed.stops.some((stop) => stop.attachments.some((file) => !fs.existsSync(file)))) return { reason: "its attached files are no longer held; send the message again" };
  const held = heldUp(owed, context);
  return held ? { reason: held, keep: true } : undefined;
}

/** The sessions each login stopped that a press would still restart, by login key. */
export function stoppedSessionsByLogin(context: ApiContext): Map<string, StoppedSession[]> {
  const all = owedSessions();
  const byLogin = new Map<string, StoppedSession[]>();
  for (const owed of all) {
    const not = whyNotRestarted(owed, all, context);
    if (not && !not.keep) continue;
    byLogin.set(owed.loginKey, [...(byLogin.get(owed.loginKey) ?? []), owed.ref]);
  }
  return byLogin;
}

/**
 * Put the session's owed turns back in its queue and let them run, in the order they were refused. Returns the rows
 * dispatched: none when what it was owed has nothing left to say (a wake that went stale).
 */
export function restartOwedSession(owed: OwedSession, context: ApiContext): string[] {
  const { session } = owed;
  const lane = session.sessionKey || session.sourceRef || session.id;
  context.sessionManager.getQueue().clearCancelled(lane);
  const turns = takeLoginStops(session);
  const dispatched = turns.filter((turn, index) => {
    const item = getQueueItem(turn.queueItemId);
    // Whose turn it was is known for the attempt on the row, which ran the last one.
    const operatorTurn = index === turns.length - 1 && session.attemptOperatorTurn === true;
    return item !== undefined && resumePendingQueueItem(item, context, { attachments: turn.attachments, operatorTurn });
  });
  context.emit("queue:updated", { sessionId: session.id, sessionKey: lane });
  return dispatched.map((turn) => turn.queueItemId);
}

/** Whether a restarted session's login refused it again: the refusal put it back on the list. */
export const refusedAgain = hasLoginStop;
