import { notesCarried } from "../calendar/privacy/detect.js";
import { reachRefusalFor } from "../calendar/privacy/dispatch-refusal.js";
import { personalEmployeeStanding, writtenIntoRefusal } from "../calendar/privacy/personal-employees.js";
import { readerIsOwner, starterOfReader, Visibility, type Reader } from "../calendar/privacy/readable.js";
import { isRun } from "../calendar/privacy/run-sessions.js";
import { isHeldSession } from "../sessions/held/held-sessions.js";
import { endedHeldChatRefusal, unheldTurnRefusal } from "../sessions/held/unheld-refusal.js";
import { canReadSession, isClosedRun } from "../calendar/privacy/session-access.js";
import { sessionOpenTo } from "../calendar/privacy/session-watch.js";
import { getSession } from "../sessions/registry.js";
import { reportingParentSessionId } from "../work-items/employee-session-delegation.js";
import type { Session } from "../shared/types.js";
import { initDb } from "../shared/db.js";
import { matchRoute, type ParsedRoute } from "./route-helpers.js";
import { sessionIsWithinReach } from "./session-reach-guard.js";

/**
 * Private boards on the routes about one session (FR-078). One call in `handleApiRequest`, beside the Todo gate: a
 * caller who may not read a session is answered as for a session that does not exist. An agent's session is the one
 * exception on two counts: it writes into the chat it reports to and into its own children whatever they carry, and
 * stopping is left to the route, which says who may stop. A chat that a note closes to an agent is the exception: it is
 * unknown to it, unless the agent may stop it. Lists and searches are narrowed where they are queried.
 *
 * A scheduler run's session closed to the caller (call C38) is unknown to them on every route, whatever its method. The
 * operator may still stop one, and the answer says nothing of what it holds.
 */

/** The writes whose answer is the session itself, its messages or a copy of them. */
const ECHOING_WRITES = ["/api/sessions/:id/duplicate", "/api/sessions/:id/archive", "/api/sessions/:id/unarchive"];

/** Sending a session something, now or later. */
const MESSAGE_WRITES = ["/api/sessions/:id/message", "/api/sessions/:id/scheduled-messages"];

/** A file and its caption put into the chat: something sent to it, save that a session may always put one in its own. */
const FILE_WRITE = "/api/sessions/:id/attachments";

function answersWithContent({ method, pathname }: ParsedRoute): boolean {
  if (method === "GET" || method === "PUT" || method === "PATCH") return true;
  return method === "POST" && ECHOING_WRITES.some((route) => matchRoute(route, pathname) !== null);
}

/** No session has this id, so the route answers exactly as for one that does not exist. */
const NO_SESSION = "00000000-0000-4000-8000-000000000000";

/**
 * Whether a session may be sent something. Its answer goes back to the sender, so one carrying private content takes
 * nothing from a session off its boards, save the one it reports to and its own children (FR-078). A person may write only
 * into a chat they may read.
 */
/**
 * A closed run, a chat with a person's own employee that was not made held and takes no turn once its person is not an owner (part of call C91),
 * and a held chat whose person is no longer the member it was made for: an owner made from a member reads their old chats and writes in none.
 */
function takesNoMessage(seen: Visibility, target: Session): boolean {
  return isClosedRun(seen, target.id) || unheldTurnRefusal(initDb(), target) !== undefined || endedHeldChatRefusal(initDb(), target.id) !== undefined;
}

export function mayMessageSession(seen: Visibility, target: Session): boolean {
  if (takesNoMessage(seen, target)) return false;
  // A person's own employee is messaged only by that person and their other personal employees, whatever else the sender is
  // to the chat: not its parent, not a child that names it as its parent (call C83).
  if (reachRefusalFor(initDb(), target.employee, starterOfReader(seen.reader))) return false;
  // And a person's own employee writes into no chat with somebody else behind it, its own children included: the chat is closed to
  // the employee that started it, which still gets the reply (call C85).
  if (seen.reader.kind === "session" && sentByPersonalEmployee(seen.reader, target)) return false;
  // A person may write into a chat they may read, and into no other: they would write blind into one that has read
  // something private, and have it change what they cannot see (call C78). The gateway's own delivery is the gateway's.
  if (seen.reader.kind === "person") return canReadSession(seen, target);
  return seen.reader.kind !== "session" || mayWriteInto(seen, target);
}

/**
 * Whether the chat is there for this caller to write into or under: one it may read, and for an agent's session also the
 * one it reports to and its own children. A run closed to the caller is neither.
 */
function mayWriteInto(seen: Visibility, target: Session): boolean {
  if (canReadSession(seen, target)) return true;
  if (seen.reader.kind !== "session" || isClosedRun(seen, target.id)) return false;
  const asker = seen.reader.sessionId;
  if (asker === reportingParentSessionId(target)) return true;
  // The chat it reports to is the last one that delegated into it, where that is not the one that spawned it.
  const own = getSession(asker);
  return !!own && (own.parentSessionId === target.id || reportingParentSessionId(own) === target.id);
}

/**
 * Why a person's own employee may not write into this chat, said to it when the chat is one it may read (its own child's, a
 * colleague's it was told of): it has somebody else behind it. A chat it may not read is not there for it, and the answer stays
 * "not found". The route and the delegation both ask.
 */
export function closedToItsSender(seen: Visibility, target: Session): string | undefined {
  if (seen.reader.kind !== "session" || !sentByPersonalEmployee(seen.reader, target)) return undefined;
  if (reachRefusalFor(initDb(), target.employee, starterOfReader(seen.reader)) || !canReadSession(seen, target)) return undefined;
  const why = writtenIntoRefusal(initDb(), personalEmployeeStanding(initDb(), seen.reader.employee)!.person, target);
  return why ? `${why}. Start a new chat for it, which is free` : undefined;
}

/**
 * The message and file routes, asked before the gate that would answer "not found": the reason, where the sender may be
 * told it. A file pushed into the sender's own chat is sent to nobody.
 */
export function messageClosedToSender(route: ParsedRoute, seen: () => Visibility): string | undefined {
  const named = (write: string): string | undefined => (route.method === "POST" ? matchRoute(write, route.pathname)?.id : undefined);
  const pushed = named(FILE_WRITE);
  const id = pushed ?? MESSAGE_WRITES.map(named).find(Boolean);
  const target = id ? getSession(id) : undefined;
  if (!target) return undefined;
  const visibility = seen();
  if (pushed && isOwnChat(visibility, target)) return undefined;
  return !isClosedRun(visibility, target.id) ? closedToItsSender(visibility, target) : undefined;
}

const isOwnChat = ({ reader }: Visibility, target: Session): boolean => reader.kind === "session" && reader.sessionId === target.id;

/** Whether a file may be put into this chat: a session may always put one in its own, and elsewhere only where it may message. */
export const mayPutFileInto = (seen: Visibility, target: Session): boolean => isOwnChat(seen, target) || mayMessageSession(seen, target);

/** Whether a person's own employee is the one writing, and the chat has somebody else behind it. */
function sentByPersonalEmployee(reader: Extract<Reader, { kind: "session" }>, target: Session): boolean {
  const db = initDb();
  const sender = personalEmployeeStanding(db, reader.employee);
  if (!sender?.activeOwner) return false;
  return writtenIntoRefusal(db, sender.person, target) !== undefined;
}

const isPost = ({ method, pathname }: ParsedRoute, route: string): boolean => method === "POST" && matchRoute(route, pathname) !== null;

/** Stopping a run is a power over the company, which every owner holds: not "holds the `@operator` slot". */
const isOwner = ({ reader }: Visibility): boolean => readerIsOwner(reader);

/** A copy would be no run's session and not held, and so open to everyone. */
function isCopyOfAClosedChat(route: ParsedRoute, session: Session): boolean {
  return isPost(route, "/api/sessions/:id/duplicate") && (isRun(initDb(), session.id) || isHeldSession(session.id));
}

function mayUse(route: ParsedRoute, seen: Visibility, session: Session, ownDelivery: OwnDelivery): boolean {
  // The gateway's own delivery into this chat, a scheduler run's included: whoever made it was judged when it was made.
  if (isPost(route, "/api/sessions/:id/message") && ownDelivery(session.id)) return true;
  if (isClosedRun(seen, session.id)) return isPost(route, "/api/sessions/:id/stop") && isOwner(seen);
  if (isCopyOfAClosedChat(route, session)) return false;
  if (MESSAGE_WRITES.some((write) => isPost(route, write))) return mayMessageSession(seen, session);
  // A chat a person can't read is not there for them on any route or method: stopping, resetting, compacting, the queue,
  // attachments, detaching and deleting included, or they could write blind into it or end its work (call C78).
  if (seen.reader.kind === "person") return canReadSession(seen, session);
  return mayAgentUse(route, seen, session);
}

/** {@link mayUse} for a caller that is no person: an agent's session, or one that could not be identified. */
function mayAgentUse(route: ParsedRoute, seen: Visibility, session: Session): boolean {
  if (isPost(route, FILE_WRITE)) return mayPutFileInto(seen, session);
  if (answersWithContent(route)) return canReadSession(seen, session);
  // Stopping says only whether it was running, and only to whoever the route lets stop it. Every other write is answered
  // as for no chat at all, or its refusal would say the id is real.
  return mayWriteInto(seen, session) || (isPost(route, "/api/sessions/:id/stop") && leftToTheRoute(seen, session));
}

/** Whether a stop goes on to the route: not for a chat a note closes to an agent that may not stop it (FR-032). */
function leftToTheRoute(seen: Visibility, session: Session): boolean {
  const kept = seen.noteMarked && notesCarried(initDb(), { sessions: [{ id: session.id }] }).some((note) => !seen.canReadNote(note));
  return !kept || (seen.reader.kind === "session" && sessionIsWithinReach(session, seen.reader.sessionId));
}

/** Whether this request is the gateway making a delivery it claimed into the named chat (the ledger says so, not the request). */
export type OwnDelivery = (sessionId: string) => boolean;

export function hidePrivateSession(route: ParsedRoute, visibility: () => Visibility, ownDelivery: OwnDelivery = () => false): void {
  if (!route.pathname.startsWith("/api/sessions/")) return;
  const at = 3;
  const named = route.pathname.split("/")[at];
  let id: string | undefined;
  try {
    id = named ? decodeURIComponent(named) : undefined;
  } catch {
    return; // not a well-formed id: the route's own guards refuse it
  }
  const session = id ? getSession(id) : undefined;
  if (!session) return;
  if (mayUse(route, visibility(), session, ownDelivery)) return;
  const parts = route.url.pathname.split("/");
  parts[at] = NO_SESSION;
  route.url.pathname = parts.join("/");
}

/**
 * Whether a request may name this chat: as the parent of a new chat, delegation or terminal, or in a `~` tag. A child's
 * reply and a tagged comment are messages into it, so one the caller may not write into is an id that doesn't exist
 * (call C78). An id that names no session is left for the route to answer.
 */
export function mayNameSession(seen: Visibility, id: string): boolean {
  const session = getSession(id);
  // A person's own employee's chat is named as a parent only by those who reach it: a child's reply is a message into it.
  return !session || (mayWriteInto(seen, session) && !reachRefusalFor(initDb(), session.employee, starterOfReader(seen.reader)));
}

/** Bulk delete leaves out every chat the caller may not read, as it does a run they may not open (call C78). */
export function mayDeleteInBulk(seen: Visibility, session: Session): boolean {
  return seen.reader.kind === "person" ? canReadSession(seen, session) : !isClosedRun(seen, session.id);
}

/** The session a streaming socket (`/ws/pty/:id`, `/ws/voice/:id`) is about. */
function streamedSession(requestUrl: string) {
  const named = requestUrl.split("?")[0].match(/^\/ws\/(?:pty|voice)\/([^/]+)$/)?.[1];
  try {
    return named ? getSession(decodeURIComponent(named)) : undefined;
  } catch {
    return undefined; // not a well-formed id: the socket's own guards refuse it
  }
}

/** True when a socket would stream a session its reader may not read. */
export function hidesSessionSocket(requestUrl: string, reader: () => Reader): boolean {
  const session = streamedSession(requestUrl);
  return !!session && !sessionOpenTo(session.id, reader);
}
