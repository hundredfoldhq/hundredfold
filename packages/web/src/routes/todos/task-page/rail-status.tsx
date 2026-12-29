import { STATUS_LABEL, reviewAddresseeEmployee } from "@/lib/todos"
import { blockedStatusText, DecisionStatusRow } from "@/components/decisions/decision-status"
import type { Employee, WorkItemDetailWire } from "@/lib/api"
import { StatusCircle } from "../state-glyph"
import { StopCauseLead } from "../board/stop-cause"
import { ReviewForChip } from "../review-for-chip"
import { ElapsedChip } from "./chip-cluster"
import { RailRow } from "./rail-rows"
import type { RailPickers } from "./props-rail"

/** The rail's status row. It carries what the chip row under the title used to say on a wide page: who a Todo in
 *  review waits on, and how long a live worker has been at it (blue and pulsing, or amber while every worker is paused). */
export function RailStatus({ detail, byName, pick, working, waiting }: {
  detail: WorkItemDetailWire
  byName: Map<string, Employee>
  pick: ReturnType<NonNullable<RailPickers["rowFor"]>>
  /** Elapsed time of the live worker, when one is running or waiting. */
  working?: string | null
  waiting?: boolean
}) {
  const item = detail.workItem
  const openDecision = detail.openDecision
  const reviewFor = reviewAddresseeEmployee({ status: item.status, reviewAddressee: detail.reviewAddressee })
  return (
    <div className="relative">
      <RailRow testId="rail-status" label="Status" onOpen={pick?.onOpen} open={pick?.open}>
        <StatusCircle status={item.status} size={18} decorative />
        {(item.status === "blocked" && blockedStatusText(openDecision)) || STATUS_LABEL[item.status]}
      </RailRow>
      {pick?.picker}
      {/* On its own line: the rail is 260px, and a reviewer's full display name beside the label would push past its edge. */}
      {reviewFor && (
        <div className="mb-1 ml-[26px] flex min-w-0">
          <ReviewForChip employee={reviewFor} byName={byName} className="max-w-full truncate" />
        </div>
      )}
      {working && (
        <div className="mb-1 ml-[26px] text-[length:var(--text-footnote)] font-medium">
          <ElapsedChip working={working} waiting={!!waiting} />
        </div>
      )}
      {item.status === "blocked" && <BlockedLead detail={detail} />}
    </div>
  )
}

/** Under a blocked Todo's status: a waiting decision (its question and whose move it is, with the card itself in the thread),
 *  or else what the Todo waits on and whose move it is. The reason is a comment in the thread. The gateway files a decision's
 *  question as the unblock hint too, so a decision's Todo leaves that line to the decision row. */
function BlockedLead({ detail }: { detail: WorkItemDetailWire }) {
  const item = detail.workItem
  if (detail.openDecision) return <DecisionStatusRow decision={detail.openDecision} chip={false} className="mb-1 ml-[26px]" />
  return (
    <StopCauseLead
      item={{ id: item.id, parkedUntil: detail.parkedUntil, unblockHint: detail.unblockHint, waitingOn: detail.waitingOn }}
      className="mb-1 ml-[26px]"
      wrapHint
    />
  )
}
