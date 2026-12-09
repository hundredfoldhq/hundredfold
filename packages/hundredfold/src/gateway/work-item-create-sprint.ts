import { getWorkItem } from "../work-items/store.js";
import { subTaskSprintRefusal } from "../work-items/sprints.js";
import { isNoSprint } from "../work-items/sprint-membership.js";

/**
 * `sprint` on POST /api/work-items: the same values PUT /api/work-items/:id/sprint
 * takes (an id, a name, or `active`), placed inside the create transaction. Left
 * out, a top-level Todo joins the active sprint (see createWorkItem); `null` or
 * `none` says "no sprint" and skips that default, which is why null survives here
 * instead of reading as absent. A sub-task follows its root's sprint, so it never
 * names one of its own (null on a sub-task is the same as leaving it out).
 */
export function readCreateSprint(body: Record<string, unknown>, parentId: string | null): { sprint?: string | null; error?: string } {
  if (body.sprint === undefined) return {};
  if (body.sprint === null) return parentId === null ? { sprint: null } : {};
  if (typeof body.sprint !== "string" || !body.sprint.trim()) return { error: "sprint must be a sprint id or name, `active`, or null / `none` for no sprint" };
  // `none` is the same opt-out as null, so on a sub-task it is no opinion too.
  if (isNoSprint(body.sprint)) return parentId === null ? { sprint: body.sprint.trim() } : {};
  const parent = parentId === null ? undefined : getWorkItem(parentId);
  if (parent) return { error: subTaskSprintRefusal("a new sub-task cannot take its own sprint", parent.rootId) };
  return { sprint: body.sprint.trim() };
}
