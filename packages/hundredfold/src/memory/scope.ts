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
import { departmentScope, employeeDepartment } from "../work-items/department-scope.js";
import { getWorkItem } from "../work-items/store.js";
import { isStoreClosed } from "./access.js";
import { pinnedTodo, type Pinned } from "./pin.js";
import { storeName } from "./store-names.js";
import { boardStore, COMPANY_STORE, type StoreId } from "./types.js";

export type ScopeRule = "scope" | "todo" | "employee" | "default" | "unavailable";

/** What leaves a session without memory: a private board behind it, or a dedicated department's Todo that it is no member for. */
export type NoMemory = "private" | "dedicated";

interface ScopeRules {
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

/** With no write store the session has no memory at all, and `noMemory` says why. */
export type SessionScope = ScopeRules & (
  | { writeStore: StoreId; rule: Exclude<ScopeRule, "unavailable">; noMemory: null }
  | { writeStore: null; rule: "unavailable"; noMemory: NoMemory }
);

interface Applying {
  rule: Exclude<ScopeRule, "unavailable">;
  /** Null for the company's. */
  department: string | null;
}

/** Rules 2 to 5. Rule 3's board is the one pinned, whatever has become of the Todo since. */
function applyingRule(session: Session, { counts, board }: Pinned): Applying {
  const scoped = sessionScopeDepartment(session);
  if (scoped) return { rule: "scope", department: scoped };
  if (counts) return { rule: "todo", department: board };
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

/**
 * The dedicated department on whose Todo a session from outside it started, if any. Only that department's own agents may
 * hold its Todos, and rule 2 gives them its store. No other session can be started on one now (`department-boundary`),
 * so this is for those started before the department was made dedicated, or by an agent that has since left it. Such a
 * session gets no memory: neither that store, nor the next rule's, which would file the department's work under the
 * company. Asked live, so it closes as soon as a department is made dedicated.
 */
function dedicatedElsewhere({ rule }: Applying, { board }: Pinned): string | undefined {
  return rule !== "scope" && board !== null && departmentScope(board) === "dedicated" ? board : undefined;
}

const NO_MEMORY_BECAUSE: Record<NoMemory, string> = {
  private: "this session works with a private board",
  dedicated: "this session works on a Todo of a dedicated department that is not its own",
};

const withoutMemory = (noMemory: NoMemory, department: string, todoId: string | null): SessionScope => ({
  writeStore: null, rule: "unavailable", noMemory, because: NO_MEMORY_BECAUSE[noMemory],
  recall: [], mayName: [], todoId, refusalStore: boardStore(department),
});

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
  if (hiddenBehind !== undefined) return withoutMemory("private", hiddenBehind, todoId);
  const dedicated = dedicatedElsewhere(applying, pinned);
  if (dedicated !== undefined) return withoutMemory("dedicated", dedicated, todoId);
  const writeStore = applying.department === null ? COMPANY_STORE : boardStore(applying.department);
  const others = writeStore === COMPANY_STORE ? [] : [COMPANY_STORE];
  return {
    writeStore, rule: applying.rule, noMemory: null, because: reason(applying, todoId),
    recall: [writeStore, ...others], mayName: others, todoId, refusalStore: writeStore,
  };
}
