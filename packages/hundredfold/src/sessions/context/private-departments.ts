import { Visibility } from "../../calendar/privacy/readable.js";
import { initDb } from "../../shared/db.js";
import type { OrgHierarchy } from "../../shared/types.js";

/**
 * The roster a session's prompt carries, without the department of an agent whose board is private and not the session's to
 * know of, as the org tools answer it (gateway/org-hidden-boards.ts). Unchanged while no board is private.
 */
export function withoutPrivateDepartments<T extends { sessionId?: string; employee?: { name: string }; hierarchy?: OrgHierarchy }>(opts: T): T {
  const { hierarchy, sessionId } = opts;
  if (!hierarchy) return opts;
  const boards = new Visibility(initDb(), sessionId ? { kind: "session", sessionId, employee: opts.employee?.name ?? null } : { kind: "nobody" });
  if (!boards.active) return opts;
  const nodes = Object.fromEntries(Object.entries(hierarchy.nodes).map(([name, node]) =>
    [name, boards.mayBeToldOf(node.employee.department) ? node : { ...node, employee: { ...node.employee, department: "" } }]));
  return { ...opts, hierarchy: { ...hierarchy, nodes } };
}
