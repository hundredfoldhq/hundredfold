import type { Database as DatabaseType } from "better-sqlite3";
import { getSession } from "../../sessions/registry.js";
import { memberIdOf } from "../../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import type { WorkItem } from "../../work-items/store.js";
import { isCalendarRunSession } from "../runs/confine.js";
import { isActiveOwner, operatorMode } from "../operator-mode.js";
import { personalSlots, sessionStanding } from "./personal-employees.js";
import { holdsOwnerRole, personSlots, readsExternalEvents, type Reader } from "./readable.js";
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
   * Whether it acts for a person who holds the owner role with their full access: the operator, or another owner account
   * once the operator's is confirmed (call C78). That is what the company's own limits take; the operator's calendar does not.
   */
  actsForOwner(): boolean;
  /**
   * Whether it may change a Todo's scheduling fields while the Todo is on `owner`'s calendar: that calendar is open to
   * it, or the gateway started it for this one Todo (plan call C36).
   */
  opensTodo(item: WorkItem, owner: string): boolean;
}

type SessionReader = Extract<Reader, { kind: "session" }>;

/** An owner account that does not stand for the operator, because the operator's account is confirmed and is another. */
function isAnotherOwner(db: DatabaseType, userId: string | undefined): boolean {
  if (userId === undefined || !isActiveOwner(db, userId)) return false;
  const mode = operatorMode(db);
  return mode.closed && mode.account !== userId;
}

/** An account slot whose account is active, or the operator's own slot: what holding the owner role takes to act on it. */
function isActiveOwnerSlot(db: DatabaseType, slot: string): boolean {
  const id = memberIdOf(slot);
  return id === undefined || isActiveOwner(db, id);
}

/**
 * A person's own employee uses its person's calendar and no other (call C82): not the operator's, which every other employee
 * opens, and nobody's it acts for, since it reads as its person and does not decide as them. A scheduler run is never one of its chats.
 */
function personalCalendars(db: DatabaseType, reader: SessionReader, person: string): SessionCalendars {
  const slots = personalSlots(db, person);
  const own = slots.includes(OPERATOR_ASSIGNEE) ? OPERATOR_ASSIGNEE : slots[0];
  const opens = (owner: string): boolean => slots.includes(owner);
  return { own, opens, actsFor: () => false, actsForOwner: () => false, opensTodo: (item, owner) => opens(owner) || worksOnlyFor(reader.sessionId, item) };
}

/** What a file in a personal department that no row backs uses: nobody's calendar. */
const strayCalendars = (reader: SessionReader): SessionCalendars =>
  ({ own: undefined, opens: () => false, actsFor: () => false, actsForOwner: () => false, opensTodo: (item) => worksOnlyFor(reader.sessionId, item) });

export function sessionCalendars(db: DatabaseType, reader: SessionReader): SessionCalendars {
  const standing = sessionStanding(db, reader.sessionId, reader.employee);
  if (standing.kind === "personal") return personalCalendars(db, reader, standing.person);
  return standing.kind === "stray" ? strayCalendars(reader) : ordinaryCalendars(db, reader);
}

function ordinaryCalendars(db: DatabaseType, reader: SessionReader): SessionCalendars {
  const requester = requesterOf(db, reader.sessionId);
  const slots = requester ? personSlots(db, memberIdOf(requester.person)) : [];
  const whole = requester?.scopeBoard === null ? slots : [];
  // A session acting for an owner account that is not the operator's, once that is confirmed, is that person's and no one's else.
  const forAnotherOwner = requester !== undefined && isAnotherOwner(db, memberIdOf(requester.person));
  const opens = (owner: string): boolean =>
    (owner === OPERATOR_ASSIGNEE && reader.employee !== null && !forAnotherOwner) || readsExternalEvents(db, reader, owner);
  const session = getSession(reader.sessionId);
  const run = requester?.source === "calendar_run" || (session !== undefined && isCalendarRunSession(session));
  return {
    // An instance owner's calendar is the operator's unless they name their own (call C27).
    own: whole.includes(OPERATOR_ASSIGNEE) ? OPERATOR_ASSIGNEE : whole[0],
    opens,
    actsFor: (owner) => !run && whole.includes(owner),
    actsForOwner: () => !run && whole.some((slot) => holdsOwnerRole(db, slot) && isActiveOwnerSlot(db, slot)),
    opensTodo: (item, owner) => opens(owner) || worksOnlyFor(reader.sessionId, item),
  };
}
