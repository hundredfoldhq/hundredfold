import { initDb } from "../shared/db.js";
import { notifyTodoChanged } from "./live-events.js";
import { getWorkItem } from "./store.js";

/**
 * A sub-Todo is on its root's board, so a root that moves changes how every Todo below it reads (whether it is on a
 * personal board, whether Dispatch is offered, who its person is) though most of their rows are not written. The page
 * open on one of them is told by a Todo event that names it, so each gets one. `fromDepartment` is the board the root was on.
 */
export function announceTreeBelow(rootId: string, fromDepartment: string | null | undefined): void {
  const ids = initDb().prepare("SELECT id FROM work_items WHERE root_id = ? AND id != ?").pluck().all(rootId, rootId) as string[];
  for (const id of ids) {
    const item = getWorkItem(id);
    if (item) notifyTodoChanged(item, "board-moved", undefined, fromDepartment);
  }
}
