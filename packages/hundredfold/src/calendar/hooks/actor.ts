import { getSession } from "../../sessions/registry.js";
import { actorOf, creatorOf } from "../../board-hooks/actor.js";
import type { HookActor } from "../../board-hooks/types.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import { MEMBER_PREFIX } from "../../work-items/member-identity.js";
import { getWorkItem, type WorkItemEvent } from "../../work-items/store.js";
import type { CommittedSet } from "../changes.js";

/**
 * Who made a calendar change, in the kinds a hook's matcher knows (`@operator`, `user:<id>`, `employee:<slug>`,
 * `session:<id>`, `placer`, `run:<id>`, `google`). A change row names an employee's session by the employee alone, so
 * `writtenBy` says which session it was: the loop guard follows it back to the hook that started it.
 */
export function actorOfChange(actor: string, writtenBy?: string): HookActor {
  if (actor === OPERATOR_ASSIGNEE) return { raw: actor, kind: "operator" };
  if (actor.startsWith(MEMBER_PREFIX)) return { raw: actor, kind: "member", member: actor.slice(MEMBER_PREFIX.length) };
  if (actor.startsWith("employee:")) {
    return { raw: actor, kind: "employee", employee: actor.slice("employee:".length), ...(writtenBy ? { sessionId: writtenBy } : {}) };
  }
  if (actor.startsWith("session:")) {
    const sessionId = actor.slice("session:".length);
    const employee = getSession(sessionId)?.employee;
    return employee ? { raw: actor, kind: "employee", employee, sessionId } : { raw: actor, kind: "system", sessionId };
  }
  return { raw: actor, kind: "system" };
}

/** Who made a committed change set: all of its rows are one author's. */
export const causeOfSet = ({ changes, sessionId }: CommittedSet): HookActor => actorOfChange(changes[0]!.actor, sessionId);

/** Who made a change to a Todo, as the Todo hooks resolve them. */
export function causeOfEvent(event: WorkItemEvent): HookActor {
  const item = event.kind === "created" ? getWorkItem(event.workItemId) : undefined;
  return item ? creatorOf(event, item) : actorOf(event);
}
