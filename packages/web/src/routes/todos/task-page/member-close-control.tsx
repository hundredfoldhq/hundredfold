import { Check, RotateCcw } from "@/components/ui/icon"
import { Button } from "@/components/ui/button"
import type { WorkItemStatusWire } from "@/lib/api"

/** A member's status moves, in the only trees they may write: To do → Done and Done → To do, and back to To do from
 *  a Todo skipped on their own calendar, which is the gateway's to say (`canReopen`). It stands in for the status
 *  picker, which offers edges a member does not have. Done is refused while sub-tasks are open: members have no cascade. */
export function MemberCloseControl({
  status,
  openChildren,
  canReopen,
  taken,
  onSet,
}: {
  status: WorkItemStatusWire
  canReopen: boolean
  openChildren: number
  /** The Todo is on their own personal board, where one in progress, in review or blocked is theirs to finish or put back. */
  taken?: boolean
  onSet: (status: WorkItemStatusWire) => void
}) {
  const takenBack = taken === true && (status === "executing" || status === "in_review" || status === "blocked")
  if (status !== "backlog" && status !== "done" && !canReopen && !takenBack) return null
  const closing = status === "backlog" || takenBack
  const blocked = closing && openChildren > 0
  const review = takenBack && status === "in_review"
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      {review && <span className="basis-full text-[length:var(--text-footnote)] text-[var(--text-secondary)]">Finished. Have a look, then mark it done.</span>}
      <Button
        variant={review ? "default" : "secondary"}
        size="sm"
        data-testid={closing ? "task-mark-done" : "task-reopen"}
        disabled={blocked}
        onClick={() => onSet(closing ? "done" : "backlog")}
        className="rounded-full"
      >
        {closing ? <Check size={14} aria-hidden /> : <RotateCcw size={14} aria-hidden />}
        {closing ? "Mark done" : "Reopen"}
      </Button>
      {takenBack && (
        <Button variant="secondary" size="sm" data-testid="task-back-to-todo" onClick={() => onSet("backlog")} className="rounded-full">
          <RotateCcw size={14} aria-hidden />
          Back to To do
        </Button>
      )}
      {blocked && (
        <span className="text-[length:var(--text-footnote)] text-[var(--text-tertiary)]">
          {openChildren} sub-task{openChildren === 1 ? "" : "s"} still open
        </span>
      )}
    </div>
  )
}
