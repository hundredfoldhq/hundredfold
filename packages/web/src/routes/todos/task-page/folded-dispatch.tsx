import { LoaderCircle, Send } from "@/components/ui/icon"
import { Button } from "@/components/ui/button"
import type { WorkItemDetailWire } from "@/lib/api"
import type { TodoDispatchWire } from "@/lib/session-tree-api"
import { formatDispatch } from "@/lib/schedule-time"
import { useTimeZone } from "@/hooks/use-time-zone"
import { useViewer } from "../attribution"
import { dispatchLabel, dispatchOffer } from "./dispatch-offer"

/** Dispatch on a phone or narrow pane, where the rail that holds it is folded under "All properties": shown under the
 *  chips while the fold is shut, and offered exactly when the rail would offer it. */
export function FoldedDispatch({ detail, verdict, pending, onDispatch }: {
  detail: WorkItemDetailWire
  verdict: TodoDispatchWire | undefined
  pending: boolean
  /** Absent for a person who may not dispatch this Todo. */
  onDispatch: (() => void) | undefined
}) {
  const viewer = useViewer()
  const zone = useTimeZone()
  const { armed, offered } = dispatchOffer(detail, verdict, viewer, !!onDispatch)
  if (!offered) return null
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
      <Button type="button" variant="secondary" size="sm" data-testid="task-dispatch" className="min-h-11 rounded-full px-4" disabled={pending} onClick={onDispatch}>
        {pending ? <LoaderCircle aria-hidden className="size-3.5 animate-spin" /> : <Send aria-hidden className="size-3.5" />}
        {dispatchLabel(viewer, pending, !!armed)}
      </Button>
      {/* The rail's clock is folded away too, so an armed Todo says here what "now" is ahead of. */}
      {armed && <span className="text-[12px] text-[var(--text-tertiary)]">Scheduled for {formatDispatch(detail.workItem, armed.at, zone)}</span>}
    </div>
  )
}
