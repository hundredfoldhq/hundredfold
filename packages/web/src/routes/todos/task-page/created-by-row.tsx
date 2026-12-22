import { UserRound } from "@/components/ui/icon"
import type { Employee, WorkItemDetailWire } from "@/lib/api"
import { sessionIdFromActor } from "@/lib/session-tree-api"
import { SessionRef } from "./session-ref"
import { RailRow } from "./rail-rows"
import { AppName } from "./app-name"
import { displayNameOf, formatRelativeTime } from "../util"
import { EmployeeForMemberChip, isMemberIdentity, LastTouchedBy, MemberChip, useViewer } from "../attribution"

/** The rail's "created by" row: the creator (a session link, member chip or label)
 *  takes the whole row so a long session title truncates last, with "created <time>"
 *  and, when a member touched it last, "last touched by <name>" each on their own
 *  line underneath, aligned with the creator's text. */
export function CreatedByRow({ detail, byName }: { detail: WorkItemDetailWire; byName: Map<string, Employee> }) {
  const item = detail.workItem
  const viewer = useViewer()
  const session = sessionIdFromActor(item.createdBy)
  // A member is never told an app's id: their rows name no app at all.
  const app = item.createdBy?.startsWith("app:") ? item.createdBy.slice("app:".length) : null
  const label = !item.createdBy || item.createdBy === "operator"
    ? (viewer === "member" ? "Operator" : "You")
    : displayNameOf(item.createdBy, byName, viewer)
  return (
    <RailRow quiet testId="rail-created-by">
      <div className="flex min-w-0 flex-1 items-start gap-2 py-1.5">
        <span className="flex h-5 flex-none items-center">
          <UserRound size={14} aria-hidden className="text-[var(--text-quaternary)]" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <div data-testid="rail-created-by-creator" className="flex min-h-5 min-w-0 items-center">
            {item.createdByLabel ? <EmployeeForMemberChip label={item.createdByLabel} size={16} />
              : session ? <SessionRef sessionId={session} byName={byName} />
              : app ? <span className="min-w-0 truncate"><AppName appId={app} /> (app)</span>
              : isMemberIdentity(item.createdBy, viewer) ? <MemberChip identity={item.createdBy!} size={16} /> : <span className="min-w-0 truncate">{label}</span>}
          </div>
          <span data-testid="rail-created-at" className="whitespace-nowrap text-[12px] font-normal text-[var(--text-quaternary)]">
            created {formatRelativeTime(item.createdAt)}
          </span>
          <LastTouchedBy events={detail.events} />
        </div>
      </div>
    </RailRow>
  )
}
