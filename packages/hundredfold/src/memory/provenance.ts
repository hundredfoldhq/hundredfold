/**
 * Where an entry came from is shown only to whoever may read it (FR-028a): its Todo, the session that wrote it and its
 * project. One rule for every answer that carries them.
 */
import type { Database } from "better-sqlite3";
import { ownChatOf } from "../accounts/member-chat-access.js";
import { memberWho, Viewer } from "../accounts/member-serialise.js";
import { ownerVisibility } from "../accounts/member-visibility.js";
import { isActiveOwner } from "../calendar/operator-mode.js";
import { boardsOfSession, markedNotes } from "../calendar/privacy/marks.js";
import { Visibility } from "../calendar/privacy/readable.js";
import { slotsOfPerson } from "../calendar/privacy/request-person.js";
import { boardsOfTodos } from "../calendar/privacy/todo-boards.js";
import { mayNameSession } from "../gateway/private-session-gate.js";
import { getSession } from "../sessions/registry.js";
import { sessionScopeDepartment } from "../sessions/session-scope.js";
import type { Session } from "../shared/types.js";
import { scopeDepartmentOfItem } from "../work-items/department-scope.js";
import { memberIdentity } from "../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";
import { getWorkItem, type WorkItem } from "../work-items/store.js";
import { isStoreClosed, type MemoryCaller } from "./access.js";
import { boardStore } from "./types.js";

export interface ProvenanceViewer {
  seesTodo(id: string): boolean;
  seesSession(id: string): boolean;
  /** Whether the viewer may be told the names of a department's things, its projects among them. */
  seesBoard(department: string): boolean;
  /** A writer's or actor's id as the viewer is told it. Theirs to filter by only when it comes back as it was. */
  toldAs(identity: string): string;
}

/** A person is shown what the private boards let them read. A Todo or session that is gone is shown to nobody. */
function personViewer(db: Database, userId: string | undefined): ProvenanceViewer {
  const person = userId === undefined ? { kind: "none" as const } : { kind: "account" as const, userId };
  const visibility = new Visibility(db, { kind: "person", slots: slotsOfPerson(db, person), owner: true });
  return {
    seesTodo: (id) => !!getWorkItem(id) && visibility.canReadTodo(id),
    seesSession: (id) => !!getSession(id) && mayNameSession(visibility, id),
    seesBoard: (department) => visibility.mayNameBoard(department),
    toldAs: (identity) => identity,
  };
}

/**
 * A board member is shown a Todo only as their own routes would show it (their boards, and the open trees they created),
 * and no session but a chat of their own: the company's sessions are not theirs to read, whatever board they worked on.
 */
function memberViewer(db: Database, userId: string): ProvenanceViewer {
  const visibility = ownerVisibility(db, memberIdentity(userId));
  const reader = new Viewer(db, userId);
  return {
    seesTodo: (id) => !!getWorkItem(id) && visibility.canReadTodo(id),
    seesSession: (id) => !!ownChatOf(db, userId, id),
    seesBoard: (department) => visibility.mayNameBoard(department),
    toldAs: (identity) => (identity === OPERATOR_ASSIGNEE ? identity : memberWho(identity, reader)),
  };
}

/**
 * A session is shown nothing on a private board, member of it or not: a private board is closed to memory until private
 * stores are built (plan M14), and naming one of its Todos to a session would mark that session. Nor a chat that has
 * read a note: its title may hold the note's words. A scoped session is held to its department besides.
 */
function sessionViewer(db: Database, session: Session): ProvenanceViewer {
  const scoped = sessionScopeDepartment(session);
  const visibility = new Visibility(db, { kind: "session", sessionId: session.id, employee: session.employee ?? null });
  const inScope = (department: string | null | undefined): boolean => !scoped || department === scoped;
  const openTodo = (item: WorkItem): boolean => boardsOfTodos(db, [item.id]).length === 0 && inScope(scopeDepartmentOfItem(item, getWorkItem));
  // As the scoped gate has it: its department's sessions, and whoever asked for this one.
  const inReach = (target: Session): boolean => inScope(target.scopeDepartment) || target.id === session.parentSessionId;
  return {
    seesTodo: (id) => {
      const item = getWorkItem(id);
      return !!item && openTodo(item) && visibility.canReadTodo(id);
    },
    seesSession: (id) => {
      const target = getSession(id);
      const carries = !!target && (boardsOfSession(db, id).length > 0 || markedNotes(db, [id]).length > 0);
      return !!target && !carries && inReach(target) && mayNameSession(visibility, id);
    },
    seesBoard: (department) => !isStoreClosed(db, boardStore(department)) && inScope(department) && visibility.mayNameBoard(department),
    toldAs: (identity) => identity,
  };
}

/** Each question once per viewer: a page asks about the same Todo, session and board over and over. */
function remembering(viewer: ProvenanceViewer): ProvenanceViewer {
  const once = (ask: (key: string) => boolean): ((key: string) => boolean) => {
    const known = new Map<string, boolean>();
    return (key) => {
      let answer = known.get(key);
      if (answer === undefined) known.set(key, answer = ask(key));
      return answer;
    };
  };
  return { seesTodo: once(viewer.seesTodo), seesSession: once(viewer.seesSession), seesBoard: once(viewer.seesBoard), toldAs: viewer.toldAs };
}

/** For one request: it keeps what it has answered, so it is not asked on both sides of an await. */
export function provenanceViewer(db: Database, caller: MemoryCaller): ProvenanceViewer {
  return remembering(viewerOf(db, caller));
}

function viewerOf(db: Database, caller: MemoryCaller): ProvenanceViewer {
  if (caller.kind === "session") return sessionViewer(db, caller.session);
  const { userId } = caller;
  return userId === undefined || isActiveOwner(db, userId) ? personViewer(db, userId) : memberViewer(db, userId);
}
