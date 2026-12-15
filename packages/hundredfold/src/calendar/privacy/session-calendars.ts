import type { Database as DatabaseType } from "better-sqlite3";
import { boardOfTodo } from "../../work-items/board-of.js";
import { memberIdOf } from "../../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import type { WorkItem } from "../../work-items/store.js";
import { personSlots, readsExternalEvents, type Reader } from "./readable.js";
import { requesterOf } from "./requesters.js";

/**
 * Whose calendars a session may use (spec A4), from what the gateway recorded and never from what the session says:
 * the operator's for any employee, and anyone's for a session that acts for them with their full access or whose
 * employee they granted on their personal board.
 */
export interface SessionCalendars {
  /** The calendar it means when it names none: that of the person it acts for. */
  readonly own: string | undefined;
  opens(owner: string): boolean;
  /**
   * Whether it may change a Todo's scheduling fields while the Todo is on `owner`'s calendar. A session dispatched on
   * a Todo acts for its person on that board, so it may there, though their calendar is not open to it.
   */
  opensTodo(item: Pick<WorkItem, "id" | "rootId" | "department">, owner: string): boolean;
}

type SessionReader = Extract<Reader, { kind: "session" }>;

export function sessionCalendars(db: DatabaseType, reader: SessionReader): SessionCalendars {
  const requester = requesterOf(db, reader.sessionId);
  const slots = requester ? personSlots(db, memberIdOf(requester.person)) : [];
  const whole = requester?.scopeBoard === null ? slots : [];
  const opens = (owner: string): boolean =>
    (owner === OPERATOR_ASSIGNEE && reader.employee !== null) || readsExternalEvents(db, reader, owner);
  return {
    // An instance owner's calendar is the operator's unless they name their own (call C27).
    own: whole.includes(OPERATOR_ASSIGNEE) ? OPERATOR_ASSIGNEE : whole[0],
    opens,
    opensTodo: (item, owner) =>
      opens(owner) || (requester?.scopeBoard != null && slots.includes(owner) && boardOfTodo(item) === requester.scopeBoard),
  };
}
