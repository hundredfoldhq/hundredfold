import { reportingParentSessionId } from "../work-items/employee-session-delegation.js";
import type { DelegatedActivity, Session } from "../shared/types.js";

interface MutableDelegatedActivity {
  activeSessions: number;
  employees: Set<string>;
}

/**
 * Build the derived "work still happening below me" summary for every parent.
 * Active sessions propagate through the entire ancestor chain; graph cycles are
 * contained and an active session is never counted as its own descendant.
 * `find` reads an ancestor that `sessions` does not hold; without it the chain
 * stops there, so `sessions` has to be every session that can be one.
 */
export function buildDelegatedActivityIndex(
  sessions: readonly Session[],
  activeSessionIds: ReadonlySet<string>,
  find?: (id: string) => Session | undefined,
): Map<string, DelegatedActivity> {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const mutable = new Map<string, MutableDelegatedActivity>();

  for (const activeId of activeSessionIds) {
    const active = byId.get(activeId);
    if (!active) continue;

    const visited = new Set([active.id]);
    // Each hop is whoever the session reports to: a delegator whose delegation
    // landed in a session somebody else started counts it as theirs.
    let parentId = reportingParentSessionId(active);
    while (parentId && !visited.has(parentId)) {
      visited.add(parentId);
      const summary = mutable.get(parentId) ?? { activeSessions: 0, employees: new Set<string>() };
      summary.activeSessions += 1;
      if (active.employee) summary.employees.add(active.employee);
      mutable.set(parentId, summary);
      const parent = byId.get(parentId) ?? find?.(parentId);
      parentId = parent ? reportingParentSessionId(parent) : null;
    }
  }

  return new Map(
    [...mutable].map(([sessionId, summary]) => [
      sessionId,
      {
        activeSessions: summary.activeSessions,
        employees: [...summary.employees].sort(),
      },
    ]),
  );
}
