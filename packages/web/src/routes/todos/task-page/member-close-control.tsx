import { useRef } from "react"
import { Check, RotateCcw } from "@/components/ui/icon"
import { Button } from "@/components/ui/button"
import type { WorkItemStatusWire } from "@/lib/api"

/** The statuses a member finishes or puts back by hand on their own personal board. */
const TAKEN: ReadonlySet<WorkItemStatusWire> = new Set(["executing", "in_review", "blocked"])

/** What is offered for this status: Mark done (closing) or Reopen, whether it is the one for review, and Back to To do. Nothing (undefined) where there is none. */
function closeActions(status: WorkItemStatusWire, canReopen: boolean, taken: boolean): { closing: boolean; review: boolean; back: boolean } | undefined {
  if (taken && TAKEN.has(status)) return { closing: true, review: status === "in_review", back: status !== "in_review" }
  if (status === "backlog") return { closing: true, review: false, back: false }
  return status === "done" || canReopen ? { closing: false, review: false, back: false } : undefined
}

/** A member's status buttons, in the only trees they may write: Mark done from To do, and on their own personal board from in progress, in review or
 *  blocked; Back to To do from in progress or blocked (from review they press Start again); Reopen from Done, and from a Todo skipped on their own
 *  calendar, which is the gateway's to say (`canReopen`). It stands in for the status picker, which offers edges a member does not have. Done is
 *  refused while sub-tasks are open: members have no cascade. */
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
  /** The Todo is on their own personal board, where one in progress, in review or blocked is theirs to finish, and one in progress or blocked to put back (one in review is sent back by starting its employee again). */
  taken?: boolean
  onSet: (status: WorkItemStatusWire) => void
}) {
  const root = useRef<HTMLDivElement>(null)
  const shown = closeActions(status, canReopen, taken === true)
  if (!shown) return null
  // The button pressed is gone once the status moves, so the focus goes to the first one the new status offers, not to the page body.
  const set = (to: WorkItemStatusWire) => {
    onSet(to)
    window.setTimeout(() => root.current?.querySelector("button")?.focus(), 0)
  }
  const { closing, review, back } = shown
  const blocked = closing && openChildren > 0
  return (
    <div ref={root} className="mt-3 flex flex-wrap items-center gap-2">
      {review && <span className="basis-full text-[length:var(--text-footnote)] text-[var(--text-secondary)]">Finished. Have a look, then mark it done.</span>}
      <MainButton closing={closing} review={review} disabled={blocked} onSet={set} />
      {back && (
        <Button variant="secondary" size="sm" data-testid="task-back-to-todo" onClick={() => set("backlog")} className="rounded-full">
          <RotateCcw size={14} aria-hidden />
          Back to To do
        </Button>
      )}
      {blocked && <OpenChildren count={openChildren} />}
    </div>
  )
}

/** Mark done, or Reopen: the one the status calls for. */
function MainButton({ closing, review, disabled, onSet }: { closing: boolean; review: boolean; disabled: boolean; onSet: (status: WorkItemStatusWire) => void }) {
  return (
    <Button
      variant={review ? "default" : "secondary"}
      size="sm"
      data-testid={closing ? "task-mark-done" : "task-reopen"}
      disabled={disabled}
      onClick={() => onSet(closing ? "done" : "backlog")}
      className="rounded-full"
    >
      {closing ? <Check size={14} aria-hidden /> : <RotateCcw size={14} aria-hidden />}
      {closing ? "Mark done" : "Reopen"}
    </Button>
  )
}

const OpenChildren = ({ count }: { count: number }) => (
  <span className="text-[length:var(--text-footnote)] text-[var(--text-tertiary)]">
    {count} sub-task{count === 1 ? "" : "s"} still open
  </span>
)
