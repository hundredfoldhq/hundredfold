import type { Database as DatabaseType } from "better-sqlite3";
import { isPersonSlot } from "../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";
import type { SessionCalendars } from "./privacy/session-calendars.js";
import { ownerTimeZone, type CalendarConfigSource } from "./store.js";

/**
 * Who is asking the calendar, and whose calendar they may name (contracts/calendar-api.md).
 *
 * A person (the operator or a board member) has a slot of their own: `user:<id>` when signed in as an account,
 * else `@operator`. An instance owner is the operator (`operator: true`) whether or not they are signed in, so
 * their request is about `@operator`'s calendar unless it names theirs. A session has no slot: it uses the calendars
 * its requester and its employee open to it, and one that acts for nobody must name the calendar it means.
 */
export type CalendarCaller =
  /**
   * `gateway`: made with the gateway's own token, which is nobody's account (call C79). `namedSession`: the session that
   * token came with, unproven, which is marked with what the caller is told (`hearerOf`) and decides nothing else.
   */
  | { kind: "person"; slot: string; operator: boolean; actor: string; gateway?: boolean; owner?: boolean; namedSession?: string }
  | { kind: "session"; calendars: SessionCalendars; actor: string; sessionId: string };

export type OwnerResolution = { ok: true; owner: string } | { ok: false; status: 400 | 403; error: string; code: string };

export const CALENDAR_FORBIDDEN: OwnerResolution = {
  ok: false, status: 403, code: "calendar_owner_forbidden", error: "You may not use that calendar",
};

function ownerForPerson(caller: Extract<CalendarCaller, { kind: "person" }>, requested: string | undefined): OwnerResolution {
  // Every `@operator` Todo is on `@operator`'s calendar, so that is the one an instance owner means by default.
  const owner = requested ?? (caller.operator ? OPERATOR_ASSIGNEE : caller.slot);
  const mine = owner === caller.slot || (caller.operator && owner === OPERATOR_ASSIGNEE);
  return mine ? { ok: true, owner } : CALENDAR_FORBIDDEN;
}

function ownerForSession(caller: Extract<CalendarCaller, { kind: "session" }>, requested: string | undefined): OwnerResolution {
  const owner = requested ?? caller.calendars.own;
  if (owner === undefined) {
    return { ok: false, status: 400, code: "calendar_owner_required", error: "This session acts for no one person, so it must name the calendar: owner" };
  }
  return caller.calendars.opens(owner) ? { ok: true, owner } : CALENDAR_FORBIDDEN;
}

/**
 * The calendar a request is about. A member gets their own. The operator gets `@operator`'s, and signed in may
 * also name their own. A session gets its requester's, and may name any open to it (spec A4); another person's
 * calendar is refused.
 */
export function resolveCalendarOwner(caller: CalendarCaller, requested: unknown): OwnerResolution {
  if (requested !== undefined && (typeof requested !== "string" || !isPersonSlot(requested))) {
    return { ok: false, status: 400, code: "calendar_invalid_owner", error: "owner must be @operator or user:<id>" };
  }
  const named = requested as string | undefined;
  return caller.kind === "person" ? ownerForPerson(caller, named) : ownerForSession(caller, named);
}

/** The zone a date-time without an offset is read in: the person's own, or for a tool call the calendar owner's (FR-011). */
export function entryTimeZone(db: DatabaseType, config: CalendarConfigSource, caller: CalendarCaller, owner: string): string {
  return ownerTimeZone(db, caller.kind === "person" ? caller.slot : owner, config);
}

/**
 * Whether the caller is the operator: a person who is an instance owner, or a session acting for one. Only they change the
 * instance's limits on runs (call 12). A member is not, nor an employee that acts for nobody, nor a scheduler run.
 */
export function isOperatorCaller(caller: CalendarCaller): boolean {
  return caller.kind === "person" ? caller.operator : caller.calendars.actsFor(OPERATOR_ASSIGNEE);
}

/**
 * Whether the caller may change the instance's limits on runs, and see what they are measured against: the operator, and
 * every other owner account, which keeps its power over the company when the operator's account is confirmed (call C78),
 * as a session acting for either does. A limit is the company's, not the operator's own. A member is neither, nor an
 * employee that acts for nobody, nor a scheduler run. What is personal to the operator stays the operator's: the other
 * owner's view of spend leaves out the operator's own calendar (see `spendFor`).
 */
export function mayChangeLimits(caller: CalendarCaller): boolean {
  return caller.kind === "person" ? caller.operator || caller.owner === true : caller.calendars.actsForOwner();
}

/**
 * Whether the caller may change the settings of `owner`'s calendar, which it has already been allowed to use: its owner, or
 * a session acting for them (call 12). Anyone who may use a calendar may read them.
 */
export function mayChangeSettings(caller: CalendarCaller, owner: string): boolean {
  return caller.kind === "person" || caller.calendars.actsFor(owner);
}
