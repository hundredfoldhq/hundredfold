/**
 * Where an entry came from is shown only to whoever may read it (FR-028a): its Todo, the session that wrote it and its
 * project. One rule for every answer that carries them.
 */
import type { Database } from "better-sqlite3";
import { boardsOfSession } from "../calendar/privacy/marks.js";
import { Visibility } from "../calendar/privacy/readable.js";
import { slotsOfPerson } from "../calendar/privacy/request-person.js";
import { boardsOfTodos } from "../calendar/privacy/todo-boards.js";
import { mayNameSession } from "../gateway/private-session-gate.js";
import { getSession } from "../sessions/registry.js";
import { sessionScopeDepartment } from "../sessions/session-scope.js";
import type { Session } from "../shared/types.js";
import { scopeDepartmentOfItem } from "../work-items/department-scope.js";
import { getWorkItem, type WorkItem } from "../work-items/store.js";
import { isStoreClosed, type MemoryCaller } from "./access.js";
import { boardStore } from "./types.js";

export interface ProvenanceViewer {
  seesTodo(id: string): boolean;
  seesSession(id: string): boolean;
  /** Whether the viewer may be told the names of a department's things, its projects among them. */
  seesBoard(department: string): boolean;
}

/** A person is shown what the private boards let them read. A Todo or session that is gone is shown to nobody. */
function personViewer(db: Database, userId: string | undefined): ProvenanceViewer {
  const person = userId === undefined ? { kind: "none" as const } : { kind: "account" as const, userId };
  const visibility = new Visibility(db, { kind: "person", slots: slotsOfPerson(db, person), owner: true });
  return {
    seesTodo: (id) => !!getWorkItem(id) && visibility.canReadTodo(id),
    seesSession: (id) => !!getSession(id) && mayNameSession(visibility, id),
    seesBoard: (department) => visibility.mayNameBoard(department),
  };
}

/**
 * A session is shown nothing on a private board, member of it or not: a private board is closed to memory until private
 * stores are built (plan M14), and naming one of its Todos to a session would mark that session. A scoped session is
 * held to its department besides.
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
      return !!target && boardsOfSession(db, id).length === 0 && inReach(target) && mayNameSession(visibility, id);
    },
    seesBoard: (department) => !isStoreClosed(db, boardStore(department)) && inScope(department) && visibility.mayNameBoard(department),
  };
}

export function provenanceViewer(db: Database, caller: MemoryCaller): ProvenanceViewer {
  return caller.kind === "person" ? personViewer(db, caller.userId) : sessionViewer(db, caller.session);
}
