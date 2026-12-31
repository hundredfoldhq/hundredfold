/**
 * Which stores a session uses (specs/017-memory-stores, FR-004 to FR-008; plan §3.1, M4, M15, M16). The first rule that
 * applies: its private mark, its department scope, the board its Todo was on when it started, its employee's department,
 * the company. A mark only restricts: what may be read is spec 013's membership answer, marked or not.
 */
import type { Database } from "better-sqlite3";
import { chatClosed } from "../calendar/privacy/chat-access.js";
import { boardsOfSession, inMarkOrder, markedBoards, ownPersonalBoardOf } from "../calendar/privacy/marks.js";
import { MarkedSession } from "../calendar/privacy/mark-readers.js";
import { privateBoards, Visibility } from "../calendar/privacy/readable.js";
import { orgRegistry } from "../gateway/org-registry.js";
import { isHeldSession } from "../sessions/held/held-sessions.js";
import { sessionScopeDepartment } from "../sessions/session-scope.js";
import type { Session } from "../shared/types.js";
import { departmentScope, employeeDepartment } from "../work-items/department-scope.js";
import { isOwnerOff, isPrivateStore } from "./access.js";
import { pinnedTodo, type Pinned } from "./pin.js";
import { storeName } from "./store-names.js";
import { boardStore, COMPANY_STORE, type StoreId } from "./types.js";

export type ScopeRule = "mark" | "scope" | "todo" | "employee" | "default" | "unavailable";

/** What leaves a session without memory: a dedicated department's Todo that it is no member for. */
export type NoMemory = "dedicated";

interface ScopeRules {
  because: string;
  /** What a recall that names no store searches, the write store first. */
  recall: StoreId[];
  /** The shared stores it may name in a write besides its write store. */
  mayName: StoreId[];
  /** The private stores it is a member of, which it may name. */
  privates: StoreId[];
  /** It has received private content, so it writes to a private store or nowhere (FR-015). */
  marked: boolean;
  /** It may not be told its write store's name: it writes there and is not a member (FR-005b). */
  writeHidden: boolean;
  /** A chat behind it is not the operator's own, so it reads no private store (FR-049). Its writes go where they did. */
  closed: boolean;
  /**
   * The private stores whose content it has been handed and may read, which a notice can say it received. A person's own
   * board is not one for their own agent, which carries that mark from the start, nor is a board only its Todo's link
   * carries, which marks nothing for good.
   */
  received: StoreId[];
  /** The Todo the session started on. */
  todoId: string | null;
  /** Whose readers are shown a refusal of this session (data-model.md, "Refusals"). */
  refusalStore: StoreId | null;
}

/**
 * With no write store the session writes nowhere: `noMemory` says why it has no memory at all, and without it no board the
 * session is marked with has a store that may take what it read.
 */
export type SessionScope = ScopeRules & (
  | { writeStore: StoreId; rule: Exclude<ScopeRule, "unavailable">; noMemory: null }
  | { writeStore: null; rule: "mark"; noMemory: null }
  | { writeStore: null; rule: "unavailable"; noMemory: NoMemory }
);

interface Applying {
  rule: "scope" | "todo" | "employee" | "default";
  /** Null for the company's. */
  department: string | null;
}

/** Which boards a session is a member for, and which of their stores it may read. */
interface Reads {
  /** Spec 013's membership answer, and for a scoped session its own department's alone. What chooses the write store. */
  member: (department: string) => boolean;
  /** Membership, less every private store for a session closed by a chat. */
  mayRead: (department: string) => boolean;
  closed: boolean;
}

/**
 * Whether the session may read a board's store: spec 013's membership answer, and for a scoped session its own
 * department's alone, whatever the person it acts for may read. A chat behind it that is not the operator's own closes
 * every private store to it, and changes nothing of where it writes.
 */
function reads(db: Database, session: Session): Reads {
  const visibility = new Visibility(db, { kind: "session", sessionId: session.id, employee: session.employee ?? null });
  const scoped = sessionScopeDepartment(session);
  const member = (department: string): boolean => (!scoped || department === scoped) && visibility.canReadBoard(department);
  const closed = chatClosed(db, session.id);
  const mayRead = closed ? (department: string): boolean => member(department) && !isPrivateStore(db, boardStore(department)) : member;
  return { member, mayRead, closed };
}

/**
 * Rules 2 to 5. Rule 3's board is the one pinned, whatever has become of the Todo since. A rule that gives a private
 * store the session may not read does not apply (FR-005a).
 */
function applyingRule(db: Database, session: Session, { counts, board }: Pinned, member: (department: string) => boolean): Applying {
  const scoped = sessionScopeDepartment(session);
  if (scoped) return { rule: "scope", department: scoped };
  const own = session.employee ? employeeDepartment(session.employee) : undefined;
  const rules: Applying[] = [
    ...(counts ? [{ rule: "todo" as const, department: board }] : []),
    ...(own ? [{ rule: "employee" as const, department: own }] : []),
  ];
  const open = ({ department }: Applying): boolean =>
    department === null || !isPrivateStore(db, boardStore(department)) || member(department);
  return rules.find(open) ?? { rule: "default", department: null };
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
  dedicated: "this session works on a Todo of a dedicated department that is not its own",
};

const withoutMemory = (noMemory: NoMemory, refusalBoard: string, marked: boolean, todoId: string | null): SessionScope => ({
  writeStore: null, rule: "unavailable", noMemory, because: NO_MEMORY_BECAUSE[noMemory],
  recall: [], mayName: [], privates: [], marked, writeHidden: false, closed: false, received: [], todoId, refusalStore: boardStore(refusalBoard),
});

function reason({ rule, department }: Applying, todoId: string | null): string {
  if (rule === "scope") return "this session is scoped to that department";
  if (rule === "employee") return "that is your department";
  if (rule === "default") return "this session has no Todo and no department";
  return `this session started on ${todoId}, on the ${department === null ? "company" : storeName(boardStore(department))} board`;
}

/** What rules 2 to 5 give, and what every session's scope is built from. */
interface Ruled {
  db: Database;
  session: Session;
  applying: Applying;
  store: StoreId;
  privates: StoreId[];
  mayRead: (department: string) => boolean;
  closed: boolean;
  todoId: string | null;
}

/**
 * Rule 1, for a session marked with these boards. Its write goes to the one whose every reader may read the others too,
 * and to the first it was marked with when several do (spec, "Edge Cases"). A personal store whose owner's account is
 * off takes nothing, so it is never the one. It recalls those of them it may read, then
 * what it could before that is not private.
 */
function markedScope({ db, session, store, privates, mayRead, closed, todoId }: Ruled, marks: string[]): SessionScope {
  const held = new MarkedSession(db, session.id, marks, () => orgRegistry().keys());
  const taking = inMarkOrder(db, session.id, marks).find((board) => held.mayWrite(board) && !isOwnerOff(db, boardStore(board)));
  const writeStore = taking === undefined ? null : boardStore(taking);
  const readable = marks.filter(mayRead).map(boardStore);
  const writeHidden = writeStore !== null && !readable.includes(writeStore);
  const first = writeStore !== null && !writeHidden ? [writeStore] : [];
  const shared = isPrivateStore(db, store) ? [] : [store];
  const rules = {
    received: first.length ? receivedStores(db, session, mayRead) : [],
    because: "this session works with private content", noMemory: null, rule: "mark" as const,
    recall: [...new Set([...first, ...readable, ...shared, COMPANY_STORE])], mayName: [], privates, marked: true, writeHidden, closed, todoId,
    refusalStore: writeStore ?? boardStore(marks[0]!),
  };
  return writeStore === null ? { ...rules, writeStore } : { ...rules, writeStore };
}

/** See {@link ScopeRules.received}: the boards of its mark rows, in the order it was marked. */
function receivedStores(db: Database, session: Session, mayRead: (department: string) => boolean): StoreId[] {
  const own = ownPersonalBoardOf(db, session.id);
  const handed = markedBoards(db, [session.id]).filter((board) => board !== own && mayRead(board));
  return inMarkOrder(db, session.id, handed).map(boardStore);
}

/** What `because` says of a private store the session is kept from being told of by what is behind it. */
const CLOSED_BECAUSE = "this session's private memory is closed by an app or a chat behind it";

/**
 * A session with no mark. A private store it writes to is not recalled until it names it (FR-005a). One closed by a chat
 * may not name it either, and is not told which it is.
 */
function unmarkedScope({ db, applying, store, privates, closed, todoId }: Ruled): SessionScope {
  const others = store === COMPANY_STORE ? [] : [COMPANY_STORE];
  const isPrivate = isPrivateStore(db, store);
  const writeHidden = closed && isPrivate;
  return {
    writeStore: store, rule: applying.rule, noMemory: null, because: writeHidden ? CLOSED_BECAUSE : reason(applying, todoId),
    recall: isPrivate ? others : [store, ...others], mayName: others, privates,
    marked: false, writeHidden, closed, received: [], todoId, refusalStore: store,
  };
}

/** The session's memory rules as they are now. Null for a held session, which has no memory (FR-015a). */
export function sessionScope(db: Database, session: Session): SessionScope | null {
  if (isHeldSession(session.id)) return null;
  const pinned = pinnedTodo(db, session.id);
  const { todoId } = pinned;
  const { member, mayRead, closed } = reads(db, session);
  const applying = applyingRule(db, session, pinned, member);
  const marks = boardsOfSession(db, session.id);
  const dedicated = dedicatedElsewhere(applying, pinned);
  if (dedicated !== undefined) return withoutMemory("dedicated", marks[0] ?? dedicated, marks.length > 0, todoId);
  const ruled: Ruled = {
    db, session, applying, mayRead, closed, todoId,
    store: applying.department === null ? COMPANY_STORE : boardStore(applying.department),
    privates: [...privateBoards(db).keys()].filter(mayRead).sort().map(boardStore),
  };
  return marks.length > 0 ? markedScope(ruled, marks) : unmarkedScope(ruled);
}
