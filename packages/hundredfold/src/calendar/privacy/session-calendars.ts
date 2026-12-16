import type { Database as DatabaseType } from "better-sqlite3";
import { getSession } from "../../sessions/registry.js";
import { memberIdOf } from "../../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import type { WorkItem } from "../../work-items/store.js";
import { isCalendarRunSession } from "../runs/confine.js";
import { personSlots, readsExternalEvents, type Reader } from "./readable.js";
import { requesterOf } from "./requesters.js";
import { worksOnlyFor } from "./started-for.js";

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
   * Whether it acts for `owner` with their full access, which is what writing their settings takes (call 12). An employee
   * the owner granted does not, one that acts for nobody does not, and a scheduler run never does, whoever it runs for.
   */
  actsFor(owner: string): boolean;
  /**
   * Whether it may change a Todo's scheduling fields while the Todo is on `owner`'s calendar: that calendar is open to
   * it, or the gateway started it for this one Todo (plan call C36).
   */
  opensTodo(item: WorkItem, owner: string): boolean;
}

type SessionReader = Extract<Reader, { kind: "session" }>;

export function sessionCalendars(db: DatabaseType, reader: SessionReader): SessionCalendars {
  const requester = requesterOf(db, reader.sessionId);
  const slots = requester ? personSlots(db, memberIdOf(requester.person)) : [];
  const whole = requester?.scopeBoard === null ? slots : [];
  const opens = (owner: string): boolean =>
    (owner === OPERATOR_ASSIGNEE && reader.employee !== null) || readsExternalEvents(db, reader, owner);
  const session = getSession(reader.sessionId);
  const run = requester?.source === "calendar_run" || (session !== undefined && isCalendarRunSession(session));
  return {
    // An instance owner's calendar is the operator's unless they name their own (call C27).
    own: whole.includes(OPERATOR_ASSIGNEE) ? OPERATOR_ASSIGNEE : whole[0],
    opens,
    actsFor: (owner) => !run && whole.includes(owner),
    opensTodo: (item, owner) => opens(owner) || worksOnlyFor(reader.sessionId, item),
  };
}
