import { getSession } from "../../sessions/registry.js";
import type { HookActor } from "../../board-hooks/types.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import { MEMBER_PREFIX } from "../../work-items/member-identity.js";

/**
 * Who made a calendar change, in the kinds a hook's matcher knows (`@operator`, `user:<id>`, `employee:<slug>`,
 * `session:<id>`, `placer`, `run:<id>`, `google`). A session is its employee's when it has one, so the loop guard can
 * follow it back to the hook that started it.
 */
export function actorOfChange(actor: string): HookActor {
  if (actor === OPERATOR_ASSIGNEE) return { raw: actor, kind: "operator" };
  if (actor.startsWith(MEMBER_PREFIX)) return { raw: actor, kind: "member", member: actor.slice(MEMBER_PREFIX.length) };
  if (actor.startsWith("employee:")) return { raw: actor, kind: "employee", employee: actor.slice("employee:".length) };
  if (actor.startsWith("session:")) {
    const sessionId = actor.slice("session:".length);
    const employee = getSession(sessionId)?.employee;
    return employee ? { raw: actor, kind: "employee", employee, sessionId } : { raw: actor, kind: "system", sessionId };
  }
  return { raw: actor, kind: "system" };
}
