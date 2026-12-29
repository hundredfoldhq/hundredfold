/**
 * Which store a session uses (specs/017-memory-stores, FR-004 to FR-008; plan §3.1, M4, M14). The first rule that
 * applies: its department scope, the board of the Todo it started on, its employee's department, the company. The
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

/** The Todo a session was dispatched or delegated to execute, by a link made no later than `?2`. */
const STARTED_ON_SQL = `SELECT work_item_id FROM work_item_events
 WHERE kind = 'session_linked' AND json_extract(detail, '$.sessionId') = ?1
   AND json_extract(detail, '$.role') = 'execute' AND json_extract(detail, '$.via') IN ('dispatch', 'delegation')
   AND (?2 IS NULL OR created_at <= ?2)
 ORDER BY created_at, rowid LIMIT 1`;

/** When the session first answered, or null while it has had no turn that did. */
function firstReplyAt(db: Database, sessionId: string): string | null {
  const at = db.prepare("SELECT MIN(timestamp) FROM messages WHERE session_id = ? AND role = 'assistant'").pluck().get(sessionId) as number | null;
  return at === null ? null : new Date(at).toISOString();
}

/**
 * The Todo the session started on, or null. It is set the first time it is asked, which the turn runner does as the
 * first turn starts, and never changes (plan M4): a later link cannot move a session's memory. A session from before
 * this is judged by the links it had when it first answered.
 */
export function pinnedTodo(db: Database, sessionId: string, now: Date = new Date()): string | null {
  const pinned = db.prepare("SELECT todo_id AS todoId FROM session_memory_scope WHERE session_id = ?").get(sessionId) as
    { todoId: string | null } | undefined;
  if (pinned) return pinned.todoId;
  const todoId = (db.prepare(STARTED_ON_SQL).pluck().get(sessionId, firstReplyAt(db, sessionId)) as string | undefined) ?? null;
  db.prepare("INSERT OR IGNORE INTO session_memory_scope (session_id, todo_id, pinned_at) VALUES (?, ?, ?)")
    .run(sessionId, todoId, now.toISOString());
  return todoId;
}

interface Applying {
  rule: Exclude<ScopeRule, "unavailable">;
  /** Null for the company's. */
  department: string | null;
}

/** Rules 2 to 5. The Todo's board is read as it is now; a deleted Todo leaves the next rule to apply. */
function applyingRule(session: Session, todoId: string | null): Applying {
  const scoped = sessionScopeDepartment(session);
  if (scoped) return { rule: "scope", department: scoped };
  const todo = todoId ? getWorkItem(todoId) : undefined;
  if (todo) return { rule: "todo", department: boardOfTodo(todo) };
  const own = session.employee ? employeeDepartment(session.employee) : undefined;
  return own ? { rule: "employee", department: own } : { rule: "default", department: null };
}

/**
 * The private board that leaves a session without memory until private stores are built (plan M14), if any: one it is
 * marked with or whose Todo it is linked to, its person's when it is a person's own agent, or the one its rule gives.
 * It does not go on to the next rule, which would file a private department's memory under the company.
 */
function privateBoardBehind(db: Database, session: Session, department: string | null): string | undefined {
  const [carried] = boardsOfSession(db, session.id);
  if (carried !== undefined) return carried;
  const standing = sessionStanding(db, session.id, session.employee);
  if (standing.kind !== "ordinary") return standing.department;
  return department !== null && isStoreClosed(db, boardStore(department)) ? department : undefined;
}

function reason({ rule, department }: Applying, todoId: string | null): string {
  if (rule === "scope") return "this session is scoped to that department";
  if (rule === "employee") return "that is your department";
  if (rule === "default") return "this session has no Todo and no department";
  return `this session works on ${todoId}, on the ${department === null ? "company" : storeName(boardStore(department))} board`;
}

/** The session's memory rules as they are now. Null for a held session, which has no memory (FR-015a). */
export function sessionScope(db: Database, session: Session): SessionScope | null {
  if (isHeldSession(session.id)) return null;
  const todoId = pinnedTodo(db, session.id);
  const applying = applyingRule(session, todoId);
  const hiddenBehind = privateBoardBehind(db, session, applying.department);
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
