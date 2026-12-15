import { STATUS_LABEL, reviewAddresseeEmployee } from "@/lib/todos"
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
  const reviewFor = reviewAddresseeEmployee({ status: item.status, reviewAddressee: detail.reviewAddressee })
  return (
    <div className="relative">
      <RailRow testId="rail-status" label="Status" onOpen={pick?.onOpen} open={pick?.open}>
        <StatusCircle status={item.status} size={18} decorative />
        {STATUS_LABEL[item.status]}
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
      {/* What a blocked Todo waits on and whose move it is, quiet under the status. The reason is a comment in the thread. */}
      {item.status === "blocked" && (
        <StopCauseLead
          item={{ id: item.id, parkedUntil: detail.parkedUntil, unblockHint: detail.unblockHint, waitingOn: detail.waitingOn }}
          className="mb-1 ml-[26px]"
          wrapHint
        />
      )}
    </div>
  )
}
