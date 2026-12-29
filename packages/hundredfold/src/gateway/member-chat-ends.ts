import type { Database as DatabaseType } from "better-sqlite3";
import { logger } from "../shared/logger.js";
import { releaseEmployee } from "../calendar/planner.js";
import { personalEmployeesOf } from "../calendar/privacy/personal-employees.js";
import { chatSessionsOf } from "../sessions/held/member-chats.js";
import type { StopReason } from "../sessions/held/member-chat-stops.js";
import { getSession } from "../sessions/registry.js";
import { initDb } from "../shared/db.js";
import type { Session } from "../shared/types.js";
import type { ApiContext } from "./api.js";
import { memberChats } from "./member-chats.js";
import { unmakeOwnEmployee } from "./personal-employee-make.js";
import { ACCOUNT_REMOVAL_ACTOR } from "../work-items/event-log.js";
import { standDown, takeOffTodos } from "./personal-employee-todos.js";
import { stopSession } from "./session-stop.js";

/**
 * What stops when a member's assistants are turned off, their account is disabled or removed, or their role changes (call C97): what is
 * running is ended, what waits is dropped, and nothing is started after. The rest is the hold's own refusal at the next turn, so what
 * this does is the part a refusal cannot reach, a turn already running.
 *
 *   turned-off   their employees' chats and Todo work, and a scheduler run that runs as one of them. The scheduler goes on without an employee, within its limit.
 *   disabled     everything of theirs, scheduler runs included. Switched on again they find what was kept.
 *   removed      the same, and a member's employees are taken away (an owner's stay): their sessions stop, their Todos come off them and their
 *                calendars release them first. Their chats stay stored, and nobody can open them.
 *   role-changed an owner made a member, or a member made an owner: their chats stop, and so does whatever of theirs runs unheld.
 */
export type EndReason = Extract<StopReason, "turned-off" | "disabled" | "removed" | "role-changed">;

/** A session that runs, waits for a limit, or has a message waiting. A chat that rests is left as it is: it has nothing to stop. */
function isBusy(db: DatabaseType, session: Session): boolean {
  if (session.status === "running" || session.status === "waiting") return true;
  return db.prepare("SELECT 1 FROM queue_items WHERE session_id = ? AND status = 'pending'").pluck().get(session.id) === 1;
}

const sessionsOf = (ids: readonly string[]): Session[] => ids.flatMap((id) => getSession(id) ?? []);

/** The person's scheduler runs (held to the calendar toolset): theirs as much as a chat is. */
function runsOf(db: DatabaseType, person: string): string[] {
  return db.prepare("SELECT session_id FROM held_sessions WHERE person = ? AND toolset = 'calendar-run'").pluck().all(person) as string[];
}

/** The person's scheduler runs that run as one of their employees. */
function employeeRunsOf(db: DatabaseType, person: string): string[] {
  return runsOf(db, person).filter((id) => getSession(id)?.employee);
}

/** Chats with their own employees that were never held (made as an owner, or before holds): `role-changed` stops what runs in them. */
function unheldChatsOf(db: DatabaseType, person: string): string[] {
  const employees = personalEmployeesOf(db, person);
  if (employees.length === 0) return [];
  return db.prepare("SELECT id FROM sessions WHERE employee IN (SELECT value FROM json_each(?)) AND id NOT IN (SELECT session_id FROM held_sessions)")
    .pluck().all(JSON.stringify(employees)) as string[];
}

/** Ends what is running of this person's, and returns how many sessions that was. Quiet about a failure: the account change it follows is made. */
export function endMemberChatsOf(context: ApiContext, person: string, reason: EndReason): number {
  const db = initDb();
  try {
    const hands = memberChats(context);
    const chats = sessionsOf(chatSessionsOf(db, [person])).filter((session) => isBusy(db, session));
    for (const chat of chats) hands.stop(chat, "owner", reason);
    // Turned off: a run on one of their employees is that employee's work and ends with it; a run with no employee goes on, within its limit.
    const others = reason === "turned-off" ? employeeRunsOf(db, person) : [...runsOf(db, person), ...(reason === "role-changed" ? unheldChatsOf(db, person) : [])];
    const rest = sessionsOf(others).filter((session) => isBusy(db, session));
    for (const session of rest) stopSession(context, session, session.status);
    if (reason === "removed") removeEmployeesOf(context, db, person);
    return chats.length + rest.length;
  } catch (error) {
    logger.warn(`[members] could not end the work of ${person} (${reason}): ${error instanceof Error ? error.message : String(error)}`);
    return 0;
  }
}

/** Every session of this employee, held or not, the work on a Todo first so that nothing is working on one when it comes off. */
function sessionsOfEmployee(db: DatabaseType, employee: string): Session[] {
  const ids = db.prepare("SELECT id FROM sessions WHERE employee = ? ORDER BY work_item_id IS NULL, id").pluck().all(employee) as string[];
  return sessionsOf(ids);
}

/**
 * A member's account is gone: their employees go with it (call C88), and their chats stay as they are. For each employee, in this order:
 * every session of it stops, held or not, the work on a Todo first; a Todo it was working on goes back to backlog; it comes off the Todos
 * it holds in backlog or blocked, through the assignment the own-employee delete route uses; a calendar that names it names none; then it
 * is removed. A Todo in review, done or cancelled keeps it as its history. An employee that cannot be taken off a Todo stays, whole:
 * nothing is left pointing at one that is gone, and with its person gone it starts nowhere.
 *
 * An owner's own employees stay as they were: this is a member's account alone.
 */
function removeEmployeesOf(context: ApiContext, db: DatabaseType, person: string): void {
  const role = db.prepare("SELECT instance_role FROM users WHERE id = ?").pluck().get(person.slice("user:".length));
  if (role !== "member") return;
  const rows = db.prepare("SELECT employee, department FROM personal_employees WHERE person = ?").all(person) as Array<{ employee: string; department: string }>;
  for (const { employee, department } of rows) {
    try {
      for (const session of sessionsOfEmployee(db, employee)) stopSession(context, session, session.status);
      // Their Todos are taken off by the removal itself, not by the member whose account it is: the history reads as the system's move.
      const stood = standDown(employee);
      const released = stood ?? takeOffTodos(employee, ACCOUNT_REMOVAL_ACTOR);
      if ("failed" in released) {
        logger.warn(`[members] ${employee} of ${person} stays: it could not be taken off ${released.failed}`);
        continue;
      }
      releaseEmployee(db, person, employee);
      unmakeOwnEmployee({ getConfig: context.getConfig, emit: context.emit }, employee, department);
    } catch (error) {
      logger.warn(`[members] could not remove ${employee} of ${person}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
