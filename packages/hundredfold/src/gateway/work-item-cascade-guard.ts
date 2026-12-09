import { initDb } from "../shared/db.js";
import { openDescendantsDeepestFirst } from "../work-items/cascade.js";
import type { WorkItem } from "../work-items/store.js";
import type { WorkItemCaller } from "./work-item-arming.js";

/** The extra field a non-board caller must send to take a cascade past this
 *  guard. A name of its own rather than `asOperator` (which says WHO a move is
 *  recorded as) or `cascade` (which says how far it reaches): this one says the
 *  caller has seen what the cascade would take with it and still means it. */
export const CASCADE_OVERRIDE_FIELD = "acceptOverride";

const LISTED_IDS = 10;

/** `acceptOverride`'s shape, checked wherever a body can carry it. */
export function cascadeOverrideShapeError(body: Record<string, unknown>): string | undefined {
  return body[CASCADE_OVERRIDE_FIELD] !== undefined && typeof body[CASCADE_OVERRIDE_FIELD] !== "boolean"
    ? `${CASCADE_OVERRIDE_FIELD} must be a boolean`
    : undefined;
}

/**
 * A cascade closes or cancels a whole subtree, work its caller may never have
 * looked at. The operator's board answers that with a confirmation dialog; a
 * connector or any other non-board caller has no dialog, so it answers it here:
 * the first call is refused with what would close, and only a repeat carrying
 * {@link CASCADE_OVERRIDE_FIELD} goes through. Sits on top of the authority
 * lanes, which have already decided who may cascade at all.
 *
 * `undefined` lets the call proceed: not a cascade, nothing open below the
 * Todo, the board's own surface, or an override already given.
 */
export function cascadeOverrideRefusal(
  caller: WorkItemCaller,
  item: WorkItem,
  body: Record<string, unknown>,
  verb: "close" | "cancel",
): { status: number; error: string } | undefined {
  if (body.cascade !== true || caller.kind === "operator" || body[CASCADE_OVERRIDE_FIELD] === true) return undefined;
  const open = openDescendantsDeepestFirst(initDb(), item);
  if (open.length === 0) return undefined;
  // The sweep returns them in closing order (deepest first); the reader wants the tree top-down, siblings in creation order.
  const suffix = (id: string) => Number(id.slice(id.lastIndexOf("-") + 1));
  const ids = [...open].sort((a, b) => a.depth - b.depth || suffix(a.id) - suffix(b.id)).map((row) => row.id);
  const shown = ids.slice(0, LISTED_IDS).join(", ");
  const more = ids.length > LISTED_IDS ? ` and ${ids.length - LISTED_IDS} more` : "";
  const count = `${open.length} open sub-Todo${open.length === 1 ? "" : "s"}`;
  return {
    status: 409,
    error: `${verb === "close" ? "closing" : "cancelling"} Todo ${item.id} would also ${verb} ${count} (${shown}${more}). Nothing was changed. `
      + `If that is really intended, repeat the call with ${CASCADE_OVERRIDE_FIELD}: true.`,
  };
}
