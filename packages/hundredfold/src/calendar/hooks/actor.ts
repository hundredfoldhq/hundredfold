import { getSession } from "../../sessions/registry.js";
import { actorOf, creatorOf } from "../../board-hooks/actor.js";
import type { HookActor } from "../../board-hooks/types.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import { MEMBER_PREFIX } from "../../work-items/member-identity.js";
import { getWorkItem, type WorkItemEvent } from "../../work-items/store.js";
import { initDb } from "../../shared/db.js";
import type { CommittedSet } from "../changes.js";
import { boardMemberIdOf } from "../privacy/readable.js";

export interface Writer {
  /** The session that wrote it, where the row names its employee alone or Google. */
  sessionId?: string;
  /** Whose calendar it is, which says whose Google a change came from. */
  owner?: string;
}

const GOOGLE = "google";

function sessionBehind(raw: string, sessionId: string): HookActor {
  const employee = getSession(sessionId)?.employee;
  return employee ? { raw, kind: "employee", employee, sessionId } : { raw, kind: "system", sessionId };
}

/** A person's own write, or their Google's: an instance owner is the operator, signed in or not. */
function personBehind(raw: string, slot: string): HookActor {
  const member = boardMemberIdOf(initDb(), slot);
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
  if (actor.startsWith("employee:")) {
    return { raw: actor, kind: "employee", employee: actor.slice("employee:".length), ...(sessionId ? { sessionId } : {}) };
  }
  if (actor.startsWith("session:")) return sessionBehind(actor, actor.slice("session:".length));
  if (actor === GOOGLE) return sessionId ? sessionBehind(actor, sessionId) : personBehind(actor, owner ?? OPERATOR_ASSIGNEE);
  return actor === OPERATOR_ASSIGNEE || actor.startsWith(MEMBER_PREFIX) ? personBehind(actor, actor) : { raw: actor, kind: "system" };
}

/** Who made a committed change set: all of its rows are one author's. */
export const causeOfSet = ({ owner, changes, sessionId }: CommittedSet): HookActor => actorOfChange(changes[0]!.actor, { sessionId, owner });

/** Whoever's Google account this calendar is synced with. */
export const googleOf = (owner: string): HookActor => actorOfChange(GOOGLE, { owner });

/** Who made a change to a Todo, as the Todo hooks resolve them. */
export function causeOfEvent(event: WorkItemEvent): HookActor {
  const item = event.kind === "created" ? getWorkItem(event.workItemId) : undefined;
  return item ? creatorOf(event, item) : actorOf(event);
}
