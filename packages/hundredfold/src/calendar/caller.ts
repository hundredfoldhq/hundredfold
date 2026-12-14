import type { Database as DatabaseType } from "better-sqlite3";
import { isMemberIdentity } from "../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";
import { ownerTimeZone, type CalendarConfigSource } from "./store.js";

/**
 * Who is asking the calendar, and whose calendar they may name (contracts/calendar-api.md).
 *
 * A person (the operator or a board member) has a slot of their own: `user:<id>` when signed in as an account,
 * else `@operator`. An instance owner is the operator (`operator: true`) whether or not they are signed in, so
 * their request is about `@operator`'s calendar unless it names theirs. A session has no slot: until sessions
 * carry a requester it must name the calendar it means.
 */
export type CalendarCaller =
  | { kind: "person"; slot: string; operator: boolean; actor: string }
  | { kind: "session"; employee: string | null; actor: string };

export type OwnerResolution = { ok: true; owner: string } | { ok: false; status: 400 | 403; error: string; code: string };

const FORBIDDEN: OwnerResolution = {
  ok: false, status: 403, code: "calendar_owner_forbidden", error: "You may not use that calendar",
};

const isPersonSlot = (value: string): boolean => value === OPERATOR_ASSIGNEE || (isMemberIdentity(value) && value !== "user:");

function ownerForPerson(caller: Extract<CalendarCaller, { kind: "person" }>, requested: string | undefined): OwnerResolution {
  // Every `@operator` Todo is on `@operator`'s calendar, so that is the one an instance owner means by default.
  const owner = requested ?? (caller.operator ? OPERATOR_ASSIGNEE : caller.slot);
  const mine = owner === caller.slot || (caller.operator && owner === OPERATOR_ASSIGNEE);
  return mine ? { ok: true, owner } : FORBIDDEN;
}

function ownerForSession(caller: Extract<CalendarCaller, { kind: "session" }>, requested: string | undefined): OwnerResolution {
  if (requested === undefined) {
    return { ok: false, status: 400, code: "calendar_owner_required", error: "A session must name the calendar: owner" };
  }
  return requested === OPERATOR_ASSIGNEE && caller.employee ? { ok: true, owner: OPERATOR_ASSIGNEE } : FORBIDDEN;
}

/**
 * The calendar a request is about. A member gets their own. The operator gets `@operator`'s, and signed in may
 * also name their own. A session of an employee may name `@operator` (spec A4); another person's calendar is
 * refused.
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
