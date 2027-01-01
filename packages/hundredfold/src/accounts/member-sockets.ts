import type { Database as DatabaseType } from "better-sqlite3";
import { sessionsCarrying } from "../calendar/privacy/detect.js";
import { personSlots, Visibility } from "../calendar/privacy/readable.js";
import { HUMAN_NOTES_CHANGED, noteEventFor } from "../notes/human/events.js";
import { chatSessionsOf } from "../sessions/held/member-chats.js";
import { memberIdentity } from "../work-items/member-identity.js";
import { listGrantsForUser } from "./board-members.js";
import { chatFrameFor, readChatEvent } from "./member-chat-feed.js";
import { memberFrameFor, readCalendarChange, readTodoChange, type TodoChange } from "./member-feed.js";
import { personStoreRole } from "../memory/access.js";
import { readMemoryChange } from "../memory/live.js";
import { Viewer } from "./member-serialise.js";
import { getUserSession, sessionLive } from "./user-sessions.js";
import { getUserById } from "./users.js";

/** Closed with this code when the member's session is no longer valid, or accounts stop being honoured. */
export const MEMBER_SOCKET_CLOSE_UNAUTHORIZED = 4401;

export interface MemberSocketLike {
  readyState: number;
  close(code?: number, reason?: string): void;
  send(data: string): void;
}

export interface MemberSocketRegistry {
  add(socket: MemberSocketLike, sessionId: string): void;
  /**
   * A socket tied to a member's session AND to a standing permission (a voice socket on a session they may message):
   * swept and closed (4401) when either is gone. It hears nothing of the broadcast, so `publish` never touches it.
   * `onLost` runs just before that close, so the owner of the socket can tell its client why first.
   */
  addGuarded(socket: MemberSocketLike, sessionId: string, stillAllowed: () => boolean, onLost?: () => void): void;
  remove(socket: MemberSocketLike): void;
  /** Close every socket whose session is gone, expired, revoked or whose user is disabled; returns how many. */
  sweep(): number;
  /** Close every member socket, as a config reload turning gateway auth off does. */
  closeAll(): number;
  /**
   * The one gateway broadcast, seen by member sockets: each socket's session is re-checked first (closed 4401 when it
   * is no longer valid), then it is sent a re-serialised frame for a Todo change on one of its boards, and nothing else.
   */
  publish(event: string, payload: unknown): void;
  /** Tell one member's sockets that the boards they hold, or their role on one, changed. The frame names no board. */
  accessChanged(userId: string): void;
  /** Whether a broadcast would now reach this member: one of their sockets is open and its session still valid. */
  reaches(userId: string): boolean;
  /** Hear each time a member's socket joins the broadcast. Returns the way to stop. */
  onJoined(listener: () => void): () => void;
  size(): number;
}

interface RegistryDeps {
  getDb: () => DatabaseType;
  authRequired: () => boolean;
  now?: () => number;
}

/** The user a session belongs to while it is valid, else undefined. Read on every use: nothing is cached. */
function validUser(deps: RegistryDeps, sessionId: string): string | undefined {
  if (!deps.authRequired()) return undefined;
  try {
    return sessionUser(deps.getDb(), sessionId, (deps.now ?? Date.now)());
  } catch {
    return undefined; // fail closed
  }
}

/** Whose a member's session is, while it is valid. Asking does not count as use of it. */
export function sessionUser(db: DatabaseType, sessionId: string, now = Date.now()): string | undefined {
  const session = getUserSession(db, sessionId);
  if (!session || !sessionLive(session, now)) return undefined;
  return getUserById(db, session.userId)?.status === "active" ? session.userId : undefined;
}

/** A standing permission, read fresh each time; one that cannot be read is gone. */
function allowed(stillAllowed: () => boolean): boolean {
  try {
    return stillAllowed();
  } catch {
    return false; // fail closed
  }
}

/** What one broadcast event is to every socket: read once, with each member's boards read once however many sockets they hold. */
interface Offer {
  change: TodoChange;
  boardsOf: Map<string, Set<string>>;
  viewers: Map<string, Viewer>;
}

/** A calendar change goes to the sockets of the person whose calendar it is. */
function calendarFrameFor(deps: RegistryDeps, userId: string, change: NonNullable<ReturnType<typeof readCalendarChange>>): string | undefined {
  if (!personSlots(deps.getDb(), userId).includes(change.owner)) return undefined;
  return JSON.stringify({ event: "company:changed", payload: change, ts: (deps.now ?? Date.now)() });
}

/** The frame a member's socket is sent for a broadcast event, serialised, or undefined when it hears nothing of it. */
function frameFor(deps: RegistryDeps, userId: string, offer: Offer): string | undefined {
  let boards = offer.boardsOf.get(userId);
  if (!boards) {
    const privacy = new Visibility(deps.getDb(), () => ({ kind: "person", slots: personSlots(deps.getDb(), userId) }));
    boards = new Set(listGrantsForUser(deps.getDb(), userId).map((grant) => grant.department).filter((department) => privacy.canReadBoard(department)));
    offer.boardsOf.set(userId, boards);
  }
  let viewer = offer.viewers.get(userId);
  if (!viewer) {
    viewer = new Viewer(deps.getDb(), userId);
    offer.viewers.set(userId, viewer);
  }
  const frame = memberFrameFor(offer.change, boards, viewer);
  return frame ? JSON.stringify({ ...frame, ts: (deps.now ?? Date.now)() }) : undefined;
}

/** A person's note is told of to who may read it, and to who just lost it. */
function noteFrameFor(deps: RegistryDeps, userId: string, payload: unknown): string | undefined {
  const told = noteEventFor(deps.getDb(), personSlots(deps.getDb(), userId), payload);
  return told ? JSON.stringify({ event: HUMAN_NOTES_CHANGED, payload: told, ts: (deps.now ?? Date.now)() }) : undefined;
}

/** What each member is sent of one broadcast, or undefined when no member hears of it. */
function framesOf(deps: RegistryDeps, event: string, payload: unknown): ((userId: string) => string | undefined) | undefined {
  const chat = readChatEvent(event, payload);
  if (chat) return (userId) => {
    const frame = chatFrameFor(deps.getDb(), userId, chat);
    return frame ? JSON.stringify({ ...frame, ts: (deps.now ?? Date.now)() }) : undefined;
  };
  if (event === HUMAN_NOTES_CHANGED) return (userId) => noteFrameFor(deps, userId, payload);
  const calendar = readCalendarChange(event, payload);
  if (calendar) return (userId) => calendarFrameFor(deps, userId, calendar);
  const memory = readMemoryChange(event, payload);
  if (memory) return (userId) => (personStoreRole(deps.getDb(), userId, memory.store) === null
    ? undefined
    : JSON.stringify({ event, payload: memory, ts: (deps.now ?? Date.now)() }));
  const change = readTodoChange(event, payload);
  if (!change) return undefined;
  const offer: Offer = { change, boardsOf: new Map(), viewers: new Map() };
  return (userId) => frameFor(deps, userId, offer);
}

/** The frame telling a member that their access changed. It names no board. */
const accessFrame = (deps: RegistryDeps): string => JSON.stringify({ event: "company:changed", payload: { entity: "access" }, ts: (deps.now ?? Date.now)() });

function accessFramesOf(deps: RegistryDeps, userId: string): (other: string) => string | undefined {
  const frame = accessFrame(deps);
  return (other) => (other === userId ? frame : undefined);
}

/**
 * A board was made private or open again, with no grant written: a member whose own chat carries it may have lost that chat or got
 * it back, and is told to read again. Undefined for every other event.
 */
function chatAccessFramesOf(deps: RegistryDeps, event: string, payload: unknown): ((userId: string) => string | undefined) | undefined {
  const { entity, action, id } = (payload ?? {}) as { entity?: unknown; action?: unknown; id?: unknown };
  if (event !== "company:changed" || entity !== "department" || action !== "updated" || typeof id !== "string") return undefined;
  const frame = accessFrame(deps);
  let carrying: Set<string> | undefined;
  return (userId) => {
    carrying ??= new Set(sessionsCarrying(deps.getDb(), [id]));
    return chatSessionsOf(deps.getDb(), [memberIdentity(userId)]).some((sessionId) => carrying!.has(sessionId)) ? frame : undefined;
  };
}

function bell(): { ring(): void; on(listener: () => void): () => void } {
  const listeners = new Set<() => void>();
  return {
    ring: () => { for (const listener of listeners) listener(); },
    on: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/**
 * Member `/ws` sockets, each tied to its user session. They are not in the general broadcast's client set:
 * the broadcast hands every event to `publish`, which sends a socket only the re-serialised Todo frames
 * for its member's boards and calendar (`member-feed.ts`), the frames of their own chats (`member-chat-feed.ts`), and
 * which memory entry changed in a store they may read (`memory/live.ts`).
 * A change to what its member holds is told by `accessChanged`, not by the broadcast.
 * A socket dies with its session.
 */
export function createMemberSocketRegistry(deps: RegistryDeps): MemberSocketRegistry {
  const sockets = new Map<MemberSocketLike, string>();
  const joined = bell();
  const guarded = new Map<MemberSocketLike, { sessionId: string; stillAllowed: () => boolean; onLost?: () => void }>();
  const closeSocket = (socket: MemberSocketLike): void => {
    try { guarded.get(socket)?.onLost?.(); } catch { /* the close below still happens */ }
    sockets.delete(socket);
    guarded.delete(socket);
    try { socket.close(MEMBER_SOCKET_CLOSE_UNAUTHORIZED, "unauthorized"); } catch { /* already closing */ }
  };
  /** Re-check one socket's session, then send it what it may hear of this event; a socket that cannot be checked or filtered is closed. */
  const deliver = (socket: MemberSocketLike, sessionId: string, frameOf: (userId: string) => string | undefined): void => {
    const userId = validUser(deps, sessionId);
    if (userId === undefined) return closeSocket(socket);
    if (socket.readyState !== 1) return;
    try {
      const frame = frameOf(userId);
      if (frame) socket.send(frame);
    } catch {
      closeSocket(socket);
    }
  };
  const sendAll = (frameOf: (userId: string) => string | undefined): void => sockets.forEach((sessionId, socket) => deliver(socket, sessionId, frameOf));
  return {
    add: (socket, sessionId) => { sockets.set(socket, sessionId); joined.ring(); },
    reaches: (userId) => [...sockets].some(([socket, sessionId]) => socket.readyState === 1 && validUser(deps, sessionId) === userId),
    onJoined: joined.on,
    addGuarded: (socket, sessionId, stillAllowed, onLost) => { guarded.set(socket, { sessionId, stillAllowed, ...(onLost ? { onLost } : {}) }); },
    remove: (socket) => { sockets.delete(socket); guarded.delete(socket); },
    size: () => sockets.size + guarded.size,
    sweep() {
      const lost = [...sockets].filter(([, sessionId]) => validUser(deps, sessionId) === undefined).map(([socket]) => socket);
      const barred = [...guarded].filter(([, held]) => validUser(deps, held.sessionId) === undefined || !allowed(held.stillAllowed)).map(([socket]) => socket);
      for (const socket of [...lost, ...barred]) closeSocket(socket);
      return lost.length + barred.length;
    },
    publish(event, payload) {
      if (sockets.size === 0) return;
      for (const frameOf of [chatAccessFramesOf(deps, event, payload), framesOf(deps, event, payload)]) if (frameOf) sendAll(frameOf);
    },
    accessChanged: (userId) => sendAll(accessFramesOf(deps, userId)),
    closeAll() {
      const all = [...sockets.keys(), ...guarded.keys()];
      for (const socket of all) closeSocket(socket);
      return all.length;
    },
  };
}
