/**
 * Which store a session uses (specs/017-memory-stores, FR-004 to FR-008; plan §3.1, M4, M14). The first rule that
 * applies: its department scope, the board its Todo was on when it started, its employee's department, the company. The
 * private mark's rule arrives with private stores: until then a session it would apply to has no memory at all.
 */
import type { Database } from "better-sqlite3";
import { boardsOfSession } from "../calendar/privacy/marks.js";
import { sessionStanding } from "../calendar/privacy/personal-employees.js";
import { isHeldSession } from "../sessions/held/held-sessions.js";
import { sessionScopeDepartment } from "../sessions/session-scope.js";
import type { Session } from "../shared/types.js";
import { boardOfTodo } from "../work-items/board-of.js";
import { employeeDepartment } from "../work-items/department-scope.js";
import { getWorkItem } from "../work-items/store.js";
import { isStoreClosed } from "./access.js";
import { pinnedTodo, type Pinned } from "./pin.js";
import { storeName } from "./store-names.js";
import { boardStore, COMPANY_STORE, type StoreId } from "./types.js";

export type ScopeRule = "scope" | "todo" | "employee" | "default" | "unavailable";

export interface SessionScope {
  /** Null only for a session that has no memory, whose `rule` is `unavailable`. */
  writeStore: StoreId | null;
  rule: ScopeRule;
  because: string;
  /** What a recall that names no store searches, the write store first. */
  recall: StoreId[];
  /** The stores it may name besides its write store. */
  mayName: StoreId[];
  /** The Todo the session started on. */
  todoId: string | null;
  /** Whose readers are shown a refusal of this session (data-model.md, "Refusals"). */
  refusalStore: StoreId | null;
}

interface Applying {
  rule: Exclude<ScopeRule, "unavailable">;
  /** Null for the company's. */
  department: string | null;
}

/** Rules 2 to 5. Rule 3's board is the one pinned, whatever has become of the Todo since. */
function applyingRule(session: Session, { todoId, board }: Pinned): Applying {
  const scoped = sessionScopeDepartment(session);
  if (scoped) return { rule: "scope", department: scoped };
  if (todoId) return { rule: "todo", department: board };
  const own = session.employee ? employeeDepartment(session.employee) : undefined;
  return own ? { rule: "employee", department: own } : { rule: "default", department: null };
}

/**
 * The private board that leaves a session without memory until private stores are built (plan M14), if any: one it is
 * marked with or whose Todo it is linked to, its person's when it is a person's own agent, the one its rule gives, or
 * one its pinned Todo was on as it started or is on now. It does not go on to the next rule, which would file a private
 * department's memory under the company.
 */
function privateBoardBehind(db: Database, session: Session, department: string | null, pinned: Pinned): string | undefined {
  const [carried] = boardsOfSession(db, session.id);
  if (carried !== undefined) return carried;
  const standing = sessionStanding(db, session.id, session.employee);
  if (standing.kind !== "ordinary") return standing.department;
  // The session may be linked to that Todo no longer, so it is asked for here by the pin.
  const todo = pinned.todoId ? getWorkItem(pinned.todoId) : undefined;
  const boards = [department, pinned.board, todo ? boardOfTodo(todo) : null];
  return boards.find((board): board is string => board !== null && isStoreClosed(db, boardStore(board)));
}

function reason({ rule, department }: Applying, todoId: string | null): string {
  if (rule === "scope") return "this session is scoped to that department";
  if (rule === "employee") return "that is your department";
  if (rule === "default") return "this session has no Todo and no department";
  return `this session started on ${todoId}, on the ${department === null ? "company" : storeName(boardStore(department))} board`;
}

/** The session's memory rules as they are now. Null for a held session, which has no memory (FR-015a). */
export function sessionScope(db: Database, session: Session): SessionScope | null {
  if (isHeldSession(session.id)) return null;
  const pinned = pinnedTodo(db, session.id);
  const { todoId } = pinned;
  const applying = applyingRule(session, pinned);
  const hiddenBehind = privateBoardBehind(db, session, applying.department, pinned);
  if (hiddenBehind !== undefined) {
    return {
      writeStore: null, rule: "unavailable", because: "this session works with a private board",
      recall: [], mayName: [], todoId, refusalStore: boardStore(hiddenBehind),
    };
  }
  const writeStore = applying.department === null ? COMPANY_STORE : boardStore(applying.department);
  const others = writeStore === COMPANY_STORE ? [] : [COMPANY_STORE];
  return {
    writeStore, rule: applying.rule, because: reason(applying, todoId),
    recall: [writeStore, ...others], mayName: others, todoId, refusalStore: writeStore,
  };
}
