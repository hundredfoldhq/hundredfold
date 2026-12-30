import type { WorkItemStatusWire } from "@/lib/api"

/** Whether this viewer can take back a close from `from`. The gateway undoes any close for the operator; a board member has
 *  only their ordinary reopen, which goes to backlog. */
export function canUndoDone(from: WorkItemStatusWire, { member }: { member: boolean }): boolean {
  return !member || from === "backlog"
}
