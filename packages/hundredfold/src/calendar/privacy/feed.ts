import type { Database as DatabaseType } from "better-sqlite3";
import { onBoardGrantChanged, watchAccessWrites } from "../../accounts/board-members.js";
import { getSession } from "../../sessions/registry.js";
import { logger } from "../../shared/logger.js";
import { HUMAN_NOTES_CHANGED, noteEventFor } from "../../notes/human/events.js";
import { ownsBoard } from "./board-move.js";
import { privateBoardsCarried, type CarriedContent } from "./detect.js";
import { markedNotes } from "./marks.js";
import { isPrivateBoard } from "./private-board.js";
import { isMember, privacyNow, privateBoards, Visibility, type Reader } from "./readable.js";
import { slotsOfPerson, type PersonInput } from "./request-person.js";
import { closedOwnerOf, opensClosed, type ClosedOwner } from "./run-sessions.js";

/**
 * The operator's socket broadcast, held to private boards and notes. A frame that carries nothing private goes to every
 * socket as it was; one that does goes only to sockets whose reader is on those boards and may read those notes. Members'
 * sockets have their own filter (accounts/member-feed.ts) and never pass through here.
 */

export interface Frame {
  event: string;
  payload: unknown;
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? value as Record<string, unknown> : {};

const named = (...values: unknown[]): string[] => values.filter((value): value is string => typeof value === "string" && value !== "");

/** The Todos a frame names: the changed Todo, or the one a chat block in it is about or asks on. */
function todosNamed(event: string, payload: Record<string, unknown>): string[] {
  const block = record(record(record(payload.block).block).payload);
  const changed = event === "company:changed" && (payload.entity === "todo" || payload.entity === "sprint") ? payload.id : undefined;
  return named(changed, payload.workItemId, block.todoId, block.workItemId, record(block.target).workItemId);
}

/** A project's or a department's frame names no Todo: the department it names decides who receives it. */
function boardsNamed(event: string, payload: Record<string, unknown>): string[] {
  if (event !== "company:changed") return [];
  if (payload.entity === "project") return named(payload.department);
  return payload.entity === "department" ? named(payload.id) : [];
}

function carriedBy(event: string, payload: Record<string, unknown>): CarriedContent {
  const session = typeof payload.sessionId === "string" ? getSession(payload.sessionId) : undefined;
  const boards = boardsNamed(event, payload);
  return { todos: todosNamed(event, payload), boards, ...(session ? { sessions: [session] } : {}) };
}

const movedTodo = (event: string, payload: Record<string, unknown>): boolean =>
  event === "company:changed" && payload.entity === "todo" && payload.fromDepartment !== undefined;

/**
 * The fields of a Todo's frame that name a private board, each group with the board it names. They are judged apart from
 * the board the Todo is on: it may have left that board, or be a sub-task whose own department is another one.
 */
function privateNames(db: DatabaseType, event: string, payload: Record<string, unknown>): Array<{ board: string; fields: string[] }> {
  if (event !== "company:changed" || payload.entity !== "todo") return [];
  return [
    { board: payload.fromDepartment, fields: ["fromDepartment", "fromRootId"] },
    { board: record(payload.value).department, fields: ["value"] },
  ].filter((name): name is { board: string; fields: string[] } => typeof name.board === "string" && isPrivateBoard(db, name.board));
}

/**
 * What a socket is told in place of a frame about a board it is not on. A department's frame still arrives, naming no
 * department, so that a list holding a board which has just been made private is read again and drops it. A Todo that
 * has left the boards the socket reads is dropped from its view; that frame names only the id. Anything else is nothing.
 */
function standIn(visibility: Visibility, event: string, payload: Record<string, unknown>): Frame | null {
  if (event === "company:changed" && payload.entity === "department") {
    return { event, payload: { entity: "department", action: "changed", id: "" } };
  }
  if (!movedTodo(event, payload) || !visibility.canReadBoard(payload.fromDepartment as string | null)) return null;
  return { event, payload: { entity: "todo", action: "removed", id: payload.id } };
}

/**
 * The chat a frame names: whose it alone is, and the notes it is marked with. Both by its id: a deleted chat's frames still
 * say something of it, and it keeps its marks.
 */
function chatNamed(db: DatabaseType, payload: Record<string, unknown>, noteMarked: boolean): { owner?: ClosedOwner; notes: string[] } {
  if (typeof payload.sessionId !== "string") return { notes: [] };
  return { owner: closedOwnerOf(db, payload.sessionId), notes: noteMarked ? markedNotes(db, [payload.sessionId]) : [] };
}

/**
 * How a broadcast reaches each operator socket. Undefined when it is for every socket unchanged, as anything carrying
 * nothing private is; otherwise a function from a socket's reader to the frame it may have, or null.
 */
export function privateFrameFilter(db: DatabaseType, event: string, data: unknown): ((reader: Reader) => Frame | null) | undefined {
  const payload = record(data);
  // Who may read the note is told of it, in words made for them.
  if (event === HUMAN_NOTES_CHANGED) {
    return (reader) => {
      const told = reader.kind === "person" ? noteEventFor(db, reader.slots, data) : null;
      return told && { event, payload: told };
    };
  }
  // A calendar is read by the person whose it is, private boards or none.
  if (event === "company:changed" && payload.entity === "calendar") {
    return (reader) => (reader.kind === "person" && reader.slots.includes(payload.owner as string) ? { event, payload: data } : null);
  }
  const now = privacyNow(db);
  const { owner, notes } = chatNamed(db, payload, now.noteMarked);
  const anyPrivate = now.boards.size > 0;
  const boards = anyPrivate ? privateBoardsCarried(db, carriedBy(event, payload)) : [];
  const names = anyPrivate ? privateNames(db, event, payload) : [];
  if (boards.length === 0 && owner === undefined && names.length === 0 && notes.length === 0) return undefined;
  return (reader) => {
    // A scheduler run's, or a member's chat's, frames are for who may open it (calls C38 and C97), and only then a matter of boards.
    if (owner !== undefined && !opensClosed(reader, owner)) return null;
    const visibility = new Visibility(db, reader);
    if (!notes.every((note) => visibility.canReadNote(note))) return null;
    if (!boards.every((board) => visibility.canReadBoard(board))) return standIn(visibility, event, payload);
    const untold = names.filter((name) => !visibility.canReadBoard(name.board)).flatMap((name) => name.fields);
    if (untold.length === 0) return { event, payload: data };
    return { event, payload: Object.fromEntries(Object.entries(payload).filter(([field]) => !untold.includes(field))) };
  };
}

/** Who is behind an operator socket: a person in the app when the upgrade was trusted as the operator, else nobody. */
export function socketReader(db: () => DatabaseType, trusted: boolean, person: PersonInput): () => Reader {
  if (!trusted) return () => ({ kind: "nobody" });
  // Judged on each frame, so a confirmation closes what an open socket is sent at once.
  return () => ({ kind: "person", slots: slotsOfPerson(db(), person), owner: true });
}

/** Whether a socket's reader is sent what is addressed to this calendar's owner. */
export function isReadBy(reader: (() => Reader) | undefined, owner: string): boolean {
  const who = reader?.();
  return who?.kind === "person" && who.slots.includes(owner);
}

/**
 * What an owner's socket is sent when the boards it reads, or its role on one, changed. It is a department's frame with
 * no department in it: the app reads its departments and Todos again, and nothing says which board it was. A member's
 * sockets have their own (`accessChanged`, accounts/member-sockets.ts).
 */
const accessMessage = (): string =>
  JSON.stringify({ event: "company:changed", payload: { entity: "department", action: "changed", id: "" }, ts: Date.now() });

/**
 * As things stand now, the private boards a reader is on and which of them they own, as one string to compare. Owning one
 * counts apart from reading it: the app offers its settings to its owner alone (`owned`, gateway/departments-api.ts).
 * Every window of one person has the same answer, so it is worked out once for each set of person slots.
 */
function boardsHeldNow(db: DatabaseType): (reader: Reader) => string {
  const boards = [...privateBoards(db).values()];
  const answers = new Map<string, string>();
  return (reader) => {
    if (reader.kind !== "person") return "";
    const who = reader.slots.join("\n");
    let held = answers.get(who);
    if (held === undefined) {
      held = boards.filter((board) => isMember(db, reader, board))
        .map((board) => `${board.department}${ownsBoard(db, reader.slots, board) ? " owned" : ""}`).sort().join("\n");
      answers.set(who, held);
    }
    return held;
  };
}

/**
 * Tells an owner's socket to read again when a grant names its person, and when a write of a grant, an account or who the
 * operator is changes which private boards it reads or owns. A grant says only the first: whether the operator is on a
 * member's board follows from who else owns it (`operatorIsMember`), and which sockets are the operator's from the
 * account confirmed as theirs. So what each socket holds is compared, before the write and after it.
 *
 * One change can reach a socket by several of these, so they are gathered and sent once, after the change has committed.
 */
export function tellOwnersOfAccess<Socket>(
  sockets: () => Iterable<Socket>, readerOf: (socket: Socket) => (() => Reader) | undefined, send: (socket: Socket, text: string) => void,
): () => void {
  const due = new Set<Socket>();
  const flush = (): void => {
    const told = [...due];
    due.clear();
    const text = accessMessage();
    for (const socket of told) send(socket, text);
  };
  const tell = (socket: Socket): void => {
    if (due.size === 0) setImmediate(flush);
    due.add(socket);
  };
  const stopGrants = onBoardGrantChanged((userId) => {
    for (const socket of sockets()) if (isReadBy(readerOf(socket), `user:${userId}`)) tell(socket);
  });
  const stopWatch = watchAccessWrites((db) => {
    const holdings = (): ((socket: Socket) => string) => {
      const held = boardsHeldNow(db);
      return (socket) => held(readerOf(socket)?.() ?? { kind: "nobody" });
    };
    const heldBefore = holdings();
    const before = [...sockets()].map((socket) => ({ socket, held: heldBefore(socket) }));
    return () => {
      const heldAfter = holdings();
      for (const { socket, held } of before) if (heldAfter(socket) !== held) tell(socket);
    };
  });
  return () => { stopGrants(); stopWatch(); };
}

/**
 * The text each operator socket is sent for one broadcast, or null for a socket that gets nothing of it. A frame that
 * cannot be checked (the database cannot be read) goes to no one.
 */
export function operatorMessages(db: () => DatabaseType, event: string, payload: unknown): (reader: (() => Reader) | undefined) => string | null {
  const ts = Date.now();
  const whole = JSON.stringify({ event, payload, ts });
  try {
    const held = privateFrameFilter(db(), event, payload);
    if (!held) return () => whole;
    return (reader) => {
      const frame = held(reader?.() ?? { kind: "nobody" });
      if (!frame) return null;
      return frame.payload === payload ? whole : JSON.stringify({ ...frame, ts });
    };
  } catch (err) {
    logger.warn(`Withholding ${event} from the operator sockets: the private boards could not be checked: ${err instanceof Error ? err.message : err}`);
    return () => null;
  }
}
