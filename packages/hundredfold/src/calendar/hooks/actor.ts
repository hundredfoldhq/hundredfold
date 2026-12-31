import { getSession } from "../../sessions/registry.js";
import { actorOf, creatorOf } from "../../board-hooks/actor.js";
import type { HookActor } from "../../board-hooks/types.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import { MEMBER_PREFIX } from "../../work-items/member-identity.js";
import { getWorkItem, type WorkItemEvent } from "../../work-items/store.js";
import { initDb } from "../../shared/db.js";
import type { CommittedSet } from "../changes.js";
import { causeOfSeries, type CalendarCause } from "../causes.js";
import { actingMemberIdOf } from "../privacy/readable.js";
import { heldMemberIdOf } from "../../sessions/held/author.js";

export interface Writer {
  /** The session that wrote it, where the row names its employee alone or Google. */
  sessionId?: string;
  /** Whose calendar it is, which says whose Google a change came from. */
  owner?: string;
}

const GOOGLE = "google";
/** Who the calendar acts as when it makes and closes the Todos of a repeating one. */
export const SERIES_ACTOR = "calendar";
/** What such a Todo is made under: `calendar-series:<series>:<date>`. */
const SERIES_REF = /^calendar-series:([^:]+):/;

/** A board member's employee writes as the employee for its person, and counts as the member's wherever a write decides whether to set something off. */
function heldBehind(raw: string, sessionId: string | undefined): HookActor | undefined {
  const member = heldMemberIdOf(sessionId);
  return member === undefined ? undefined : { raw, kind: "member", member, sessionId };
}

function employeeActor(actor: string, sessionId: string | undefined): HookActor {
  return { raw: actor, kind: "employee", employee: actor.slice("employee:".length), ...(sessionId ? { sessionId } : {}) };
}

function sessionBehind(raw: string, sessionId: string): HookActor {
  const held = heldBehind(raw, sessionId);
  if (held) return held;
  const employee = getSession(sessionId)?.employee;
  return employee ? { raw, kind: "employee", employee, sessionId } : { raw, kind: "system", sessionId };
}

/** A person's own write, or their Google's: an instance owner is the operator, signed in or not. */
function personBehind(raw: string, slot: string): HookActor {
  const member = actingMemberIdOf(initDb(), slot);
  if (member !== undefined) return { raw, kind: "member", member };
  return { raw, kind: raw === GOOGLE ? "system" : "operator" };
}

/**
 * Who made a calendar change, in the kinds a hook's matcher knows (`@operator`, `user:<id>`, `employee:<slug>`,
 * `session:<id>`, `placer`, `run:<id>`, `google`). A change row names an employee's session by the employee alone, so
 * `sessionId` says which session it was: the loop guard follows it back to the hook that started it. What comes from
 * Google was done by whoever's account it is, so a member's is the member's.
 */
export function actorOfChange(actor: string, { sessionId, owner }: Writer = {}): HookActor {
  if (actor.startsWith("employee:")) return heldBehind(actor, sessionId) ?? employeeActor(actor, sessionId);
  if (actor.startsWith("session:")) return sessionBehind(actor, actor.slice("session:".length));
  if (actor === GOOGLE) return sessionId ? sessionBehind(actor, sessionId) : personBehind(actor, owner ?? OPERATOR_ASSIGNEE);
  return actor === OPERATOR_ASSIGNEE || actor.startsWith(MEMBER_PREFIX) ? personBehind(actor, actor) : { raw: actor, kind: "system" };
}

/** Who made a committed change set: all of its rows are one author's. One the calendar made for a series names it. */
export function causeOfSet({ owner, changes, sessionId }: CommittedSet): HookActor {
  const { actor } = changes[0]!;
  const series = actor === SERIES_ACTOR ? changes.find(({ entity }) => entity === "series")?.entityId : undefined;
  return (series && causeOfSeries(initDb(), series)) || actorOfChange(actor, { sessionId, owner });
}

/** Whoever's Google account this calendar is synced with. */
export const googleOf = (owner: string): HookActor => actorOfChange(GOOGLE, { owner });

/** Who is behind what time did to a repeating Todo's: it was made, or the calendar closed it. Undefined for any other event. */
export function causeInSeries(event: WorkItemEvent): HookActor | undefined {
  if (event.kind !== "created" && event.actor !== SERIES_ACTOR) return undefined;
  const item = getWorkItem(event.workItemId);
  const series = item?.source === "connector" ? SERIES_REF.exec(item.sourceRef ?? "")?.[1] : undefined;
  return series ? causeOfSeries(initDb(), series) : undefined;
}

/** Who made a change to a Todo, as the Todo hooks resolve them. */
export function causeOfEvent(event: WorkItemEvent): CalendarCause {
  const series = causeInSeries(event);
  if (series) return series;
  const item = event.kind === "created" ? getWorkItem(event.workItemId) : undefined;
  return item ? { ...creatorOf(event, item), todoId: item.id } : actorOf(event);
}
