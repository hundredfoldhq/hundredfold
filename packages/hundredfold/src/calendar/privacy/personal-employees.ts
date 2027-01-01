import crypto from "node:crypto";
import type { Database as DatabaseType } from "better-sqlite3";
import type { Employee } from "../../shared/types.js";
import { employeeDepartment } from "../../work-items/department-scope.js";
import { memberIdOf } from "../../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import { getUserByEmail, getUserById } from "../../accounts/users.js";
import { accountStandsForOperator, isActiveOwner, operatorMode } from "../operator-mode.js";
import { getHold } from "../../sessions/held/held-sessions.js";
import { chatClosed, isOperatorsOwnChat } from "./chat-access.js";
import { chatsOf, isChatToken } from "./session-chats.js";
import { BEHIND_EMAIL_PREFIX, BEHIND_NOBODY, BEHIND_OPERATOR, BEHIND_UNKNOWN, BEHIND_UNRECORDED, peopleOf } from "./session-people.js";

/**
 * A person's own employees (spec 013, personal-department.md section 3; calls C81 to C83).
 *
 * An employee is in a personal department only when two things say so: its file names a personal board's department, and
 * `personal_employees` has its row for that board's owner. The row is written only by the person's own route, so a file put
 * there by hand, or a move by the organisation's route, makes nothing (C81). This module is the one place that answers
 * "whose employee is this, and is that person an active owner", so everything else (what it reads, what may start it, what
 * the organisation's route may do to it) asks here and never reads the table or the file on its own.
 *
 * It reads the roster for the file's department and the database for the rest, imports nothing from `readable.ts`, and
 * judges every time it is asked: nothing here is cached, so a person who loses their account or their role stops reading
 * and stops starting their employees on the next request.
 */

/** What an employee is, as far as a personal department goes. */
export type EmployeeStanding =
  /** Its file names no personal board's department. */
  | { kind: "ordinary" }
  /** Its file names a personal board's department, and the row for that board's owner agrees. */
  | { kind: "personal"; department: string; person: string; activeOwner: boolean; activeMember: boolean }
  /** Its file names a personal board's department and no row agrees (put there by hand, or its person's board changed). */
  | { kind: "stray"; department: string };

const ORDINARY: EmployeeStanding = { kind: "ordinary" };

/** Whether a person slot is an active owner right now. `@operator` is the operator, who is an owner by being the operator. */
export function personIsActiveOwner(db: DatabaseType, person: string): boolean {
  if (person === OPERATOR_ASSIGNEE) return true;
  const userId = memberIdOf(person);
  return userId !== undefined && isActiveOwner(db, userId);
}

/**
 * Whether a person slot is an active board member right now: an account that is neither an owner nor disabled or gone. Their own
 * employees are the ones that run held (call C91), and reach and are reached by their person and their other employees alone (C94).
 */
export function personIsActiveMember(db: DatabaseType, person: string): boolean {
  const userId = memberIdOf(person);
  if (userId === undefined) return false;
  const user = getUserById(db, userId);
  return user !== undefined && user.status === "active" && user.instanceRole !== "owner";
}

/**
 * The slots a person's own employees read and act as (call C82): the person's own, and for the operator `@operator` and the
 * chosen account's. A disabled or deleted account holds none, so its employees read nothing on the next request.
 */
export function personalSlots(db: DatabaseType, person: string): string[] {
  if (person === OPERATOR_ASSIGNEE) {
    const mode = operatorMode(db);
    return mode.closed && mode.account !== null ? [OPERATOR_ASSIGNEE, `user:${mode.account}`] : [OPERATOR_ASSIGNEE];
  }
  const userId = memberIdOf(person);
  if (userId === undefined || getUserById(db, userId)?.status !== "active") return [];
  return accountStandsForOperator(db, userId) ? [person, OPERATOR_ASSIGNEE] : [person];
}

/**
 * Whether one of the people behind a session is this person, or nobody. Asked when it is needed, from the account as it is
 * now: `@operator` is whoever stands for it, `unknown` stands for it only while no choice is confirmed, and a disabled or
 * deleted account stands for nobody (call C85).
 */
function standsFor(db: DatabaseType, token: string, slots: readonly string[]): boolean {
  if (token === BEHIND_NOBODY) return true;
  const operator = slots.includes(OPERATOR_ASSIGNEE);
  if (token === BEHIND_OPERATOR) return operator;
  if (isChatToken(token)) return operator && isOperatorsOwnChat(token);
  // From before the records counts as an unknown does: it is not somebody we can name.
  if (token === BEHIND_UNKNOWN || token === BEHIND_UNRECORDED) return operator && !operatorMode(db).closed;
  return namedStandsFor(db, token, slots);
}

/** {@link standsFor} for a token that names an account: a remote connector's email, or a person. */
function namedStandsFor(db: DatabaseType, token: string, slots: readonly string[]): boolean {
  // A connector's email is the account that has it now, and unknown while none has.
  if (token.startsWith(BEHIND_EMAIL_PREFIX)) {
    const user = getUserByEmail(db, token.slice(BEHIND_EMAIL_PREFIX.length));
    return user ? standsFor(db, `user:${user.id}`, slots) : standsFor(db, BEHIND_UNKNOWN, slots);
  }
  return memberIdOf(token) !== undefined && personalSlots(db, token).some((slot) => slots.includes(slot));
}

/**
 * Whether nobody but this person is behind these people: every one of them is the person, or nobody. No people at all is no:
 * a session with no row reaches no personal employee, and is reached by none.
 */
export function onlyPersonBehind(db: DatabaseType, behind: readonly string[], person: string): boolean {
  if (behind.length === 0) return false;
  const slots = personalSlots(db, person);
  return slots.length > 0 && behind.every((token) => standsFor(db, token, slots));
}

/**
 * Whether these people are the person and nobody else, for a board member's employee (call C94): every token is their own
 * account, as it is now. `nobody` is not them, and neither is `unknown` or a time before the records: a member's employee is
 * written to only by its person and their other held employees, never by what the gateway did on its own.
 */
export function onlyTheMemberBehind(db: DatabaseType, behind: readonly string[], person: string): boolean {
  return behind.length > 0 && behind.every((token) => token === person) && personIsActiveMember(db, person);
}

/** The same for a session, by its rows as they are now. One indexed read, and no walk up the parents. */
export function sessionHasOnlyPersonBehind(db: DatabaseType, sessionId: string, person: string): boolean {
  const people = peopleOf(db, sessionId);
  return people.length > 0 && onlyPersonBehind(db, [...people, ...chatsOf(db, sessionId)], person);
}

/**
 * Whether somebody other than this person is behind this session, by the rule that decides who reaches a personal employee
 * (call C85): any owner, an unknown door once a choice is confirmed, a disabled account, or `@operator` in a chat that acts for
 * another owner. A session with no row is not judged so: it acts for whom it always did (what it holds is shut to reach
 * instead). A chat of the operator's that another writes in stops acting for the operator on personal things, and a company
 * power the second owner holds as an owner is not touched.
 */
export function anotherAccountBehind(db: DatabaseType, sessionId: string, person: string): boolean {
  // What is from before the records says nothing of who is behind it now: it is ignored, as a chat with no row is.
  const behind = peopleOf(db, sessionId).filter((token) => token !== BEHIND_UNRECORDED);
  return behind.length > 0 && !onlyPersonBehind(db, behind, person);
}

/**
 * Whether `employee` is one of the operator's own agents: not another owner's, a member's, or a stray. Where several owners
 * share the operator's place (no one account is confirmed), an account's agents are nobody's in particular and are not.
 */
export function isOperatorsOwnEmployee(db: DatabaseType, employee: string): boolean {
  const standing = employeeStanding(db, employee);
  if (standing.kind !== "personal" || !standing.activeOwner) return false;
  if (standing.person === OPERATOR_ASSIGNEE) return true;
  const userId = memberIdOf(standing.person);
  if (userId === undefined || !accountStandsForOperator(db, userId)) return false;
  return operatorMode(db).closed || db.prepare("SELECT COUNT(*) FROM users WHERE status = 'active' AND instance_role = 'owner'").pluck().get() === 1;
}

/** The person who owns the personal board `department`, or undefined when it is not one. */
function personalOwnerOf(db: DatabaseType, department: string): string | undefined {
  return db.prepare("SELECT personal_owner FROM board_privacy WHERE department = ? AND private = 1 AND personal_owner IS NOT NULL")
    .pluck().get(department) as string | undefined;
}

interface Row {
  employee: string;
  department: string;
  person: string;
  fingerprint: string;
  createdAt: string;
}

function rowOf(db: DatabaseType, employee: string): Row | undefined {
  return db.prepare("SELECT employee, department, person, fingerprint, created_at AS createdAt FROM personal_employees WHERE employee = ?")
    .get(employee) as Row | undefined;
}

/** The mark a removed board member's employee left, or undefined: its department, and when. Nothing of the person. */
export function removedMemberEmployee(db: DatabaseType, employee: string): { department: string; removedAt: string } | undefined {
  return db.prepare("SELECT department, removed_at AS removedAt FROM removed_member_employees WHERE employee = ?").get(employee) as { department: string; removedAt: string } | undefined;
}

/** What a marked name with no row is: a stray, wherever its file is now. Undefined for one that has a row, or no mark. */
function removedStanding(db: DatabaseType, employee: string, row: Row | undefined): EmployeeStanding | undefined {
  const marked = row ? undefined : removedMemberEmployee(db, employee);
  return marked ? { kind: "stray", department: marked.department } : undefined;
}

/** Why a marked name is not started, or undefined when it is not marked (or still has its row): the employee was removed and its name is never an ordinary employee's. */
export function removedEmployeeRefusal(db: DatabaseType, employee: string | null | undefined): string | undefined {
  if (!employee || rowOf(db, employee) || !removedMemberEmployee(db, employee)) return undefined;
  return "this agent was removed";
}

/**
 * What `employee` is. A null or unknown employee is an ordinary one. One that has a row is personal only while its file still
 * names the department of that row and that board's owner is the row's person: a file moved out of the department, or
 * removed, leaves the row standing for nothing, and the employee is a stray that reads nothing and is started by no route.
 */
export function employeeStanding(db: DatabaseType, employee: string | null | undefined): EmployeeStanding {
  if (!employee) return ORDINARY;
  const row = rowOf(db, employee);
  // A board member's employee that was removed has no row and is marked: wherever its file is now, or if it has none, it is a stray and never an ordinary employee.
  const removed = removedStanding(db, employee, row);
  if (removed) return removed;
  const department = employeeDepartment(employee);
  const owner = department ? personalOwnerOf(db, department) : undefined;
  if (department === undefined || owner === undefined) return row ? { kind: "stray", department: row.department } : ORDINARY;
  if (!row || row.department !== department || row.person !== owner) return { kind: "stray", department };
  return { kind: "personal", department, person: owner, activeOwner: personIsActiveOwner(db, owner), activeMember: personIsActiveMember(db, owner) };
}

/**
 * What a session's employee is, for what the session reads. A session started as a person's own employee stays one of its
 * person's: if its employee is no longer theirs (the row gone, the file moved or removed, a name given to another person) the
 * session is a stray's, which reads as nothing but its own employee, whoever started it and whoever writes to it now.
 */
export function sessionStanding(db: DatabaseType, sessionId: string, employee: string | null | undefined): EmployeeStanding {
  const standing = employeeStanding(db, employee);
  const started = db.prepare("SELECT department, person FROM personal_employee_sessions WHERE session_id = ?")
    .get(sessionId) as { department: string; person: string } | undefined;
  if (!started || (standing.kind === "personal" && standing.person === started.person)) return standing;
  return standing.kind === "stray" ? standing : { kind: "stray", department: started.department };
}

/** What a personal employee is for what it is judged on: its person, and whether that person is an active owner account now. */
export interface PersonalEmployeeStanding {
  /** The person slot whose employee it is: the owner of the personal board its file names, `@operator` or `user:<id>`. */
  person: string;
  /** Whether that person is an active owner account right now, read live; false for a member, a disabled or deleted account. */
  activeOwner: boolean;
}

/**
 * Whose employee this is, and whether that person is an active owner: undefined for any employee that is not a personal one
 * (no row, a file that names no personal board, or a row that no longer matches its file). Read live on every call.
 */
export function personalEmployeeStanding(db: DatabaseType, employee: string | null | undefined): PersonalEmployeeStanding | undefined {
  const standing = employeeStanding(db, employee);
  return standing.kind === "personal" ? { person: standing.person, activeOwner: standing.activeOwner } : undefined;
}

/**
 * Whose employee this is when its person is an active board member right now (call C94): undefined for any other employee, an
 * owner's included. Such an employee runs held, and reaches and is reached by its member and their other own employees alone.
 */
export function memberEmployeePerson(db: DatabaseType, employee: string | null | undefined): string | undefined {
  const standing = employeeStanding(db, employee);
  return standing.kind === "personal" && standing.activeMember ? standing.person : undefined;
}

/**
 * The person a personal employee's row names, from the row alone: whatever its file says now. The hold on a member's
 * employee asks this and nothing else, so a file that was moved, renamed or removed does not make the employee look ordinary.
 * Undefined only when there is no row. A database error is thrown, never taken for "no row".
 */
export function personalEmployeeRowPerson(db: DatabaseType, employee: string | null | undefined): string | undefined {
  if (!employee) return undefined;
  return db.prepare("SELECT person FROM personal_employees WHERE employee = ?").pluck().get(employee) as string | undefined;
}

/**
 * Whether this employee is one of a person's own whose person is not an active owner: a board member's, or an account that is disabled or gone.
 * Read from the row alone, so a file that was moved or removed does not make it look ordinary, and a database error is not taken for "no".
 */
export function isMemberOwnedEmployee(db: DatabaseType, employee: string | null | undefined): boolean {
  const person = personalEmployeeRowPerson(db, employee);
  if (person === undefined) return !!employee && removedMemberEmployee(db, employee) !== undefined;
  return !personIsActiveOwner(db, person);
}

/** The person slot whose personal employee this is, or undefined. */
export function personalEmployeePerson(db: DatabaseType, employee: string | null | undefined): string | undefined {
  return personalEmployeeStanding(db, employee)?.person;
}

/**
 * Why this employee is started by no route, or undefined. A stray (a file in the department with no row) and a personal
 * employee whose person is not an active owner account are started by none (a board member's own employees are started only by their person, within their limits), and a disabled account's employees do nothing.
 */
export function personalEmployeeStartRefusal(db: DatabaseType, employee: string | null | undefined): string | undefined {
  const standing = employeeStanding(db, employee);
  if (standing.kind === "stray") return `"${employee}" is not one of its person's agents now (a file left over from a removed one, or one not made for them), and is started by nothing`;
  if (standing.kind === "personal" && !standing.activeOwner) return `"${employee}" belongs to a person who is not an active owner account, and is started by nothing`;
  return undefined;
}

/**
 * Why no cron job or connector may name this employee, or undefined. A job or a connector is nobody's own start, and a
 * personal employee (or one in a personal department with no row) is started only by its person, so both are refused until
 * the route that makes one says who may talk to it.
 */
export function personalEmployeeJobRefusal(db: DatabaseType, employee: string | null | undefined, how: "connector" | "cron" = "connector"): string | undefined {
  if (employeeStanding(db, employee).kind === "ordinary") return undefined;
  const refusal = `"${employee}" is one of a person's own agents (or sits in a personal department), which only that person starts; no cron job or connector may name it`;
  // Work that recurs for them is a repeating Todo on their personal board, which starts them as their person's own.
  return how === "cron" ? `${refusal}. To repeat work for it, use a repeating Todo on the personal board` : refusal;
}

/** A hash of what the person last saved of an employee: its persona, engine and model. */
export function fingerprintOf(employee: Pick<Employee, "persona" | "engine" | "model">): string {
  return crypto.createHash("sha256").update(JSON.stringify([employee.persona ?? "", employee.engine ?? "", employee.model ?? ""])).digest("hex");
}

/** Make a personal employee. Only the person's own route calls this (the route that makes one is a later child's last commit). */
export function recordPersonalEmployee(
  db: DatabaseType, input: { employee: string; department: string; person: string; fingerprint: string },
): void {
  db.prepare(
    `INSERT INTO personal_employees (employee, department, person, fingerprint, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(employee) DO UPDATE SET department = excluded.department, person = excluded.person, fingerprint = excluded.fingerprint`,
  ).run(input.employee, input.department, input.person, input.fingerprint, new Date().toISOString());
}

/**
 * The name a new personal employee is made under: the one wanted, or the first of `name-2`, `name-3` and so on that no
 * session has used, no personal-employee row holds and the roster does not have. It is always made new, so it brings no earlier
 * chats with it and cannot read through a name something else once held (call C81).
 */
export function freshPersonalEmployeeName(db: DatabaseType, wanted: string, inRoster: (name: string) => boolean): string {
  const taken = (name: string): boolean => inRoster(name)
    || db.prepare("SELECT 1 FROM personal_employees WHERE employee = ?").get(name) !== undefined
    || db.prepare("SELECT 1 FROM removed_member_employees WHERE employee = ?").get(name) !== undefined
    || db.prepare("SELECT 1 FROM sessions WHERE employee = ? LIMIT 1").get(name) !== undefined;
  for (let n = 1; ; n++) {
    const name = n === 1 ? wanted : `${wanted}-${n}`;
    if (!taken(name)) return name;
  }
}

/** Take the row away: the employee stops being one at once, whatever its file says. */
export function removePersonalEmployee(db: DatabaseType, employee: string, options: { mark?: boolean } = {}): void {
  db.transaction(() => {
    const row = rowOf(db, employee);
    // A board member's employee leaves a mark in the same step: no person and no display name, only the name, where it was made and when. An owner's does not
    // (an owner may turn their own file into a company employee on purpose), and nor does one that never was (a write that was undone).
    if (row && options.mark !== false && !personIsActiveOwner(db, row.person)) {
      db.prepare("INSERT OR IGNORE INTO removed_member_employees (employee, department, removed_at) VALUES (?, ?, ?)").run(employee, row.department, new Date().toISOString());
    }
    db.prepare("DELETE FROM personal_employees WHERE employee = ?").run(employee);
  })();
}

/** A person saved a change to their employee: the fingerprint moves with it, and the label goes. */
export function acceptPersonalEmployeeChange(db: DatabaseType, employee: Pick<Employee, "name" | "persona" | "engine" | "model">): void {
  db.prepare("UPDATE personal_employees SET fingerprint = ? WHERE employee = ?").run(fingerprintOf(employee), employee.name);
}

/** What the file says now of an employee the person last saved otherwise: shown on their board as "Changed outside the app". */
export interface ChangedOutside {
  persona: string;
  engine: string;
  model: string | null;
}

/** Undefined when the file is as the person saved it, or the employee is not a personal one. A label only: nothing is locked. */
export function changedOutside(db: DatabaseType, employee: Pick<Employee, "name" | "persona" | "engine" | "model">): ChangedOutside | undefined {
  if (employeeStanding(db, employee.name).kind !== "personal") return undefined;
  const row = rowOf(db, employee.name);
  if (!row || row.fingerprint === fingerprintOf(employee)) return undefined;
  return { persona: employee.persona ?? "", engine: employee.engine, model: employee.model ?? null };
}

/**
 * Who is behind a start, for a personal employee (call C83). To start one is to start it, message it, give it a Todo, tag
 * it or answer it, and only these may:
 *
 *  - `person`: a person in the app or the gateway's own token, under the slots they hold. Reaches the employees of the
 *    person those slots name, and no one else's.
 *  - `session`: a session of an employee. Reaches the other personal employees of its own person, and, whatever its employee,
 *    any chat of its person's own with nobody else behind it (`session_people`, call C85); a session with no row reaches none.
 *  - `behind`: what was written by those the gateway recorded (a comment, an answered decision): reaches while every one of
 *    them is the person, or nobody.
 *  - `hook`: a board hook or a repeating Todo, which starts an employee on its own person's personal board and nowhere else.
 *  - `run`: a scheduler run, which the gateway starts for the calendar's person (call C86). It reaches that person's own employees
 *    and nobody else's, judged as it starts; `nobody` still starts none, so no sweep or board walk can borrow it.
 *  - `nobody`: the board walk, auto-start and every sweep. Reaches none.
 *  - `board`: no start at all, only a question of what the board allows (what a hook's payload may carry, what a marked
 *    session may write). It judges the board and not who is asking.
 */
export type Starter =
  | { kind: "person"; slots: readonly string[] }
  | { kind: "session"; employee: string | null; sessionId?: string }
  | { kind: "behind"; tokens: readonly string[] }
  /** A hook, or (with `series`) a repeating Todo of that person's calendar, whose start is judged where its Todo is. */
  | { kind: "hook"; series?: string }
  | { kind: "run"; slots: readonly string[] }
  | { kind: "nobody" }
  | { kind: "board" };

export const NOBODY: Starter = { kind: "nobody" };
export const BOARD_ONLY: Starter = { kind: "board" };

/** Whether two person slots are one person: the same slot, or both standing for the operator. */
const samePerson = (db: DatabaseType, left: string, right: string): boolean =>
  left === right || (personalSlots(db, left).includes(OPERATOR_ASSIGNEE) && personalSlots(db, right).includes(OPERATOR_ASSIGNEE));

/**
 * Why `starter` may not reach this personal employee, or undefined. A hook is judged where the Todo is (the caller says
 * whether it is on the employee's own personal board), the rest by who they are.
 */
export function reachRefusal(
  db: DatabaseType,
  employee: string,
  person: string,
  starter: Starter,
  where: boolean | { onOwnBoard: boolean; member?: boolean },
): string | undefined {
  const { onOwnBoard, member = false } = typeof where === "boolean" ? { onOwnBoard: where } : where;
  const refuse = member
    ? `"${employee}" is one of a board member's own agents: only that member and their other own agents reach it, and it reaches no one else. `
      + "It is not started, written to, given a Todo, tagged or answered by a company agent, the gateway on its own, or anybody else's agent. Write on a Todo that both can read"
    : `"${employee}" is one of a person's own agents: only that person, their other personal agents and a session that has nobody else behind it reach it. `
      + "Whoever asked has somebody else behind it, dates from before the gateway recorded who writes in a chat, or was started by the gateway on its own. Start a new chat and ask from there";
  return (member ? reachesMember(db, person, starter, onOwnBoard) : reaches(db, person, starter, onOwnBoard)) ? undefined : refuse;
}

/**
 * Whether this start is one of a board member's own (call C94): the member, or a session of another of their own employees, or their
 * own repeating Todo on their own personal board. Not a hook, the board walk, a session of the company's with nobody else behind it, or the gateway's own words.
 */
function reachesMember(db: DatabaseType, person: string, starter: Starter, onOwnBoard: boolean): boolean {
  switch (starter.kind) {
    case "board": return true;
    case "person": return starter.slots.includes(person);
    case "session": return sessionReachesMember(db, person, starter);
    case "behind": return onlyTheMemberBehind(db, starter.tokens, person);
    // A repeating Todo on the member's own calendar starts the member's own employee, on the member's own personal board (call C89); a hook never does.
    case "hook": return starter.series === person && onOwnBoard;
    // A scheduler run starts the employee of the member whose calendar it is, and nobody else's (call C86): the calendar names it only while
    // their allowance is on, and the run is asked of the allowance before it starts.
    case "run": return starter.slots.includes(person);
    case "nobody": return false;
  }
}

/** A session reaches a board member's employee when it is one of their own employees', or is held for them. */
function sessionReachesMember(db: DatabaseType, person: string, starter: { employee: string | null; sessionId?: string }): boolean {
  return sessionIsOfMember(db, person, starter.employee) || (starter.sessionId !== undefined && heldSessionOf(starter.sessionId) === person);
}

/** The person a held session belongs to, or undefined for one that is not held. */
function heldSessionOf(sessionId: string): string | undefined {
  return getHold(sessionId)?.person;
}

/** Whether `employee` is another own employee of this board member. */
function sessionIsOfMember(db: DatabaseType, person: string, employee: string | null): boolean {
  return memberEmployeePerson(db, employee) === person;
}

/**
 * The board member a starter is held to, or undefined: a held session, or a session of a member's own employee. What it
 * reaches is that member's own employees and nothing else (call C94): the company's, an owner's and another member's are shut.
 */
export function heldStarterPerson(db: DatabaseType, starter: Starter): string | undefined {
  if (starter.kind !== "session") return undefined;
  if (starter.sessionId) {
    const held = heldSessionOf(starter.sessionId);
    if (held !== undefined) return held;
  }
  return memberEmployeePerson(db, starter.employee);
}

/** Whether `employee` is an own employee of this board member: the only one their held session may name. */
export function isOwnEmployeeOf(db: DatabaseType, employee: string | null | undefined, person: string): boolean {
  return sessionIsOfMember(db, person, employee ?? null);
}

/** Whether this start is one of the person's own: their slots, a hook on their board, or a session of another of their employees. */
function reaches(db: DatabaseType, person: string, starter: Starter, onOwnBoard: boolean): boolean {
  switch (starter.kind) {
    case "board": return true;
    case "person": return starter.slots.includes(person);
    case "hook": return onOwnBoard;
    // The employee's person is every slot they hold now, as the calendar file is checked: the same rule at the check and at the start.
    case "run": return personalSlots(db, person).some((slot) => starter.slots.includes(slot));
    case "session": return sessionReaches(db, person, starter);
    case "behind": return onlyPersonBehind(db, starter.tokens, person);
    case "nobody": return false;
  }
}

/** Whether a session reaches the person's employee: one of their other personal employees, or any chat with nobody else behind it. */
function sessionReaches(db: DatabaseType, person: string, starter: Extract<Starter, { kind: "session" }>): boolean {
  // Whatever its employee, a session with a chat behind it that is not the operator's own reaches nobody's.
  if (starter.sessionId && chatClosed(db, starter.sessionId)) return false;
  return sessionIsOfPerson(db, person, starter.employee)
    || (starter.sessionId !== undefined && starter.sessionId !== "" && sessionHasOnlyPersonBehind(db, starter.sessionId, person));
}

/** Whether `employee` is a personal employee of the same person, and that person is an active owner. */
function sessionIsOfPerson(db: DatabaseType, person: string, employee: string | null): boolean {
  const other = personalEmployeeStanding(db, employee);
  return !!other && other.activeOwner && samePerson(db, other.person, person);
}

/**
 * Why this person's own employee may not write into this chat, or undefined (call C85): it messages no session with somebody
 * else behind it, and none with no row. A chat of another of the person's own employees is theirs by its employee. `person` is
 * the one whose employee is writing.
 */
export function writtenIntoRefusal(db: DatabaseType, person: string, target: { id: string; employee?: string | null }): string | undefined {
  if (employeeStanding(db, target.employee).kind === "personal" && sessionIsOfPerson(db, person, target.employee ?? null)) return undefined;
  return sessionHasOnlyPersonBehind(db, target.id, person)
    ? undefined
    : "that chat has somebody else behind it, or dates from before the gateway recorded who writes in a chat, and a personal agent messages no such chat";
}

/**
 * The same, for a write that names the session that wrote it (a comment's mention or reply, a delivery): when that session is
 * a person's own employee's, the chat it is written into must have nobody else behind it. Anything else is not judged here.
 */
export function personalSenderRefusal(db: DatabaseType, senderSessionId: string | null | undefined, target: { id: string; employee?: string | null }): string | undefined {
  if (!senderSessionId) return undefined;
  const employee = db.prepare("SELECT employee FROM sessions WHERE id = ?").pluck().get(senderSessionId) as string | null | undefined;
  const held = heldSessionOf(senderSessionId);
  const sender = personalEmployeeStanding(db, employee);
  // A board member's employee writes into the chats of the member's own employees and no other (call C94).
  const member = held ?? memberEmployeePerson(db, employee);
  if (member !== undefined) return memberWrittenIntoRefusal(db, member, target);
  return sender?.activeOwner ? writtenIntoRefusal(db, sender.person, target) : undefined;
}

/** Why a board member's employee may not write into this chat, or undefined: only a chat of one of the member's own employees. */
export function memberWrittenIntoRefusal(db: DatabaseType, person: string, target: { id: string; employee?: string | null }): string | undefined {
  return sessionIsOfMember(db, person, target.employee ?? null)
    ? undefined
    : "a board member's agent writes only into the chats of its member's own agents";
}

/** A person's personal employees, as the roster's names, in name order: the department the person's board shows. */
export function personalEmployeesOf(db: DatabaseType, person: string): string[] {
  const names = db.prepare("SELECT employee FROM personal_employees WHERE person = ? ORDER BY employee").pluck().all(person) as string[];
  return names.filter((name) => personalEmployeeStanding(db, name)?.person === person);
}

/** The row of a personal employee, from the table alone: whose it is and the department its file was made in. */
export function personalEmployeeRowOf(db: DatabaseType, employee: string): { person: string; department: string } | undefined {
  const row = rowOf(db, employee);
  return row ? { person: row.person, department: row.department } : undefined;
}

/**
 * The rows of this person's that stand for no employee they can read: the file is gone, broken (so not on the roster), or no longer in their
 * personal department. They count towards what a person may have, so the person has to be able to take them away.
 */
export function unreadableEmployeesOf(db: DatabaseType, person: string): string[] {
  const names = db.prepare("SELECT employee FROM personal_employees WHERE person = ? ORDER BY employee").pluck().all(person) as string[];
  return names.filter((name) => personalEmployeeStanding(db, name)?.person !== person);
}

/** Every employee named by the personal-employees table: the ones the organisation's route and bulk writes leave alone. */
export function personalEmployeeNames(db: DatabaseType): Set<string> {
  return new Set(db.prepare("SELECT employee FROM personal_employees").pluck().all() as string[]);
}

/**
 * Whether a department is a personal board's. The organisation's route moves nobody into or out of one, and its bulk writes
 * skip whoever is in one.
 */
export function isPersonalDepartment(db: DatabaseType, department: string | null | undefined): boolean {
  return !!department && personalOwnerOf(db, department) !== undefined;
}
