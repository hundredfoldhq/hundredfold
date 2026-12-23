import fs from "node:fs";
import { getQueueItem } from "../sessions/queue-item-registry.js";
import { hasLoginStop, isKeptPrompt, listLoginStops, sessionLoginKey, takeLoginStops, type LoginStop } from "../sessions/login-stops.js";
import { getSession } from "../sessions/registry.js";
import { isStoppedByUser } from "../sessions/stopped-marker.js";
import type { Session } from "../shared/types.js";
import { getWorkItem } from "../work-items/store.js";
import type { ApiContext } from "./api.js";
import { resumePendingQueueItem } from "./callback-queue-recovery.js";
import { orgRegistry } from "./org-registry.js";

/** A session a signed-out login stopped, as the Engines page lists it. */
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

/** Why an owed session is not restarted. `keep`: it may be at the next press, so it is still owed. `busy`: it is running, so it is not listed as stopped. */
export interface NotRestarted { reason: string; keep?: true; busy?: true }

function owedSession(session: Session, stops: LoginStop[]): OwedSession {
  const title = session.title?.trim() || session.employee || `Session ${session.id.slice(0, 8)}`;
  return {
    session, stops, loginKey: stops[0]!.loginKey,
    ref: { id: session.id, title, ...(session.employee ? { employee: session.employee } : {}), stoppedAt: stops[0]!.stoppedAt },
  };
}

/** When a session was last restarted in vain, "" if never. */
const lastTried = ({ stops }: OwedSession): string => stops.reduce((latest, stop) => (stop.triedAt !== undefined && stop.triedAt > latest ? stop.triedAt : latest), "");

/** Every session owed a turn, the longest waiting first. One that was restarted without getting an answer goes behind the rest, so it cannot keep them waiting at every press. */
export function owedSessions(): OwedSession[] {
  const bySession = new Map<string, LoginStop[]>();
  for (const stop of listLoginStops()) bySession.set(stop.sessionId, [...(bySession.get(stop.sessionId) ?? []), stop]);
  return [...bySession].flatMap(([id, stops]) => {
    const session = getSession(id);
    return session ? [owedSession(session, stops)] : [];
  }).sort((a, b) => lastTried(a).localeCompare(lastTried(b)) || a.stops[0]!.id - b.stops[0]!.id);
}

/** The scheduled job whose fire this session is, when the fire itself is what it owes (not a message sent to it since). */
function cronJobOf(owed: OwedSession): string | undefined {
  const job = owed.session.source === "cron" ? owed.session.transportMeta?.cronJobId : undefined;
  return typeof job === "string" && owed.stops.every(isKeptPrompt) ? job : undefined;
}

/** A job fires on its schedule whether or not its login works; one run afterwards is what it was for, not one per missed fire. */
function laterFireOwed(owed: OwedSession, all: readonly OwedSession[], context: ApiContext): boolean {
  const job = cronJobOf(owed);
  return job !== undefined && all.some((other) => cronJobOf(other) === job && other.stops[0]!.id > owed.stops[0]!.id && !movedOn(other, context));
}

/** A turn of the session's has started and not ended. */
const inTurn = ({ session }: OwedSession): boolean => !session.attemptOutcome;

/** Another attempt, or this one after all: a turn reported as failed can still be answered late, under the same attempt. */
function hasRunSince(owed: OwedSession): boolean {
  const { session, stops } = owed;
  if (inTurn(owed)) return false; // how it ends decides what is still owed
  return session.attemptToken !== stops.at(-1)!.attemptToken || session.attemptOutcome === "succeeded" || session.attemptOutcome === "interrupted";
}

/** Refused, and not yet written down as failed. */
function stillClosing(owed: OwedSession): boolean {
  return inTurn(owed) || owed.stops.some((stop) => stop.queueItemId !== null && getQueueItem(stop.queueItemId)?.status === "running");
}

/** Running something other than the turn that was refused. */
const isBusy = (owed: OwedSession): boolean => inTurn(owed) && owed.session.attemptToken !== owed.stops.at(-1)!.attemptToken;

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
  if (isBusy(owed)) return "it is working on another message";
  if (!context.sessionManager.getEngine(session.engine)) return "its engine is not available";
  if (context.sessionManager.getQueue().isPaused(session.sessionKey || session.sourceRef)) return "its queue is paused";
  return stillClosing(owed) ? "its last turn is still closing" : undefined;
}

export function whyNotRestarted(owed: OwedSession, all: readonly OwedSession[], context: ApiContext): NotRestarted | undefined {
  const gone = movedOn(owed, context);
  if (gone) return { reason: gone };
  if (laterFireOwed(owed, all, context)) return { reason: "a later run of the same scheduled job replaces it" };
  // A connector's downloads are deleted with its turn. Sending the words without them would be a different message.
  if (owed.stops.some((stop) => stop.attachments.some((file) => !fs.existsSync(file)))) return { reason: "its attached files are no longer held; send the message again" };
  const held = heldUp(owed, context);
  return held ? { reason: held, keep: true, ...(isBusy(owed) ? { busy: true as const } : {}) } : undefined;
}

/** The sessions each login stopped that a press would still restart, by login key. */
export function stoppedSessionsByLogin(context: ApiContext): Map<string, StoppedSession[]> {
  const all = owedSessions();
  const byLogin = new Map<string, StoppedSession[]>();
  for (const owed of all) {
    const not = whyNotRestarted(owed, all, context);
    if (not && (!not.keep || not.busy)) continue;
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
  const dispatched = takeLoginStops(session).filter((row) => {
    const item = getQueueItem(row);
    return item !== undefined && resumePendingQueueItem(item, context);
  });
  context.emit("queue:updated", { sessionId: session.id, sessionKey: lane });
  return dispatched;
}

/** Whether a restarted session is owed its turn again: it was refused, or failed without an answer. */
export const owedAgain = hasLoginStop;
