import { useMemo } from "react"
import { skipToken, useQuery } from "@tanstack/react-query"
import { api, type Employee, type LinkedSessionWire, type WorkItemDetailWire } from "@/lib/api"
import { useViewer, withCreatorActor } from "../attribution"
import { buildActivity, groupByDay, type ActivityItem } from "./activity-feed"
import { commentHeadRequest, mergeCommentPages } from "./comment-window"
import { FeedRow } from "./feed-rows"

/* The Activity tab: one feed cut into days, oldest first, with no filter bar or
 * sub-tabs: Todo detail has one tab row (spec 014 FR-042). The model is
 * activity-feed.ts; the rows are feed-rows.tsx. */

export interface ActivityModel {
  items: ActivityItem[]
  /** The tab's badge: what happened to the Todo. Comments are counted on their own tab. */
  count: number
}

/** Every comment the Comments tab would show: the detail's page, completed by the same read for a long thread. */
function useAllComments(detail: WorkItemDetailWire | undefined) {
  const id = detail?.workItem.id ?? ""
  const head = detail ? commentHeadRequest(detail.comments) : null
  const { data } = useQuery({
    queryKey: ["work-item-comments", id],
    queryFn: head ? () => api.listWorkItemComments(id, head) : skipToken,
    staleTime: 10_000,
  })
  return useMemo(() => (detail ? mergeCommentPages(data, detail.comments) : []), [data, detail])
}

export function useHistory(detail: WorkItemDetailWire | undefined, sessions?: LinkedSessionWire[]): ActivityModel {
  const viewer = useViewer()
  const comments = useAllComments(detail)
  const items = useMemo(
    () => (detail ? buildActivity({
      events: withCreatorActor(detail.events, detail.workItem.createdBy, viewer),
      runs: detail.runs ?? [],
      comments,
      sessions,
      fallbackAt: detail.workItem.createdAt,
    }) : []),
    [detail, viewer, comments, sessions],
  )
  return { items, count: items.filter((item) => item.kind !== "comment").length }
}

export function HistorySection({ feed, byName, isDark }: {
  feed: ActivityModel
  byName: Map<string, Employee>
  isDark: boolean
}) {
  const days = groupByDay(feed.items, new Date())
  return (
    <div data-testid="task-activity">
      {days.length === 0 && <p className="py-3 text-[13px] text-[var(--text-tertiary)]">Nothing has happened here yet.</p>}
      {days.map((day) => (
        <section key={day.label} aria-label={day.label}>
          <h3 className="m-0 flex items-center gap-2.5 pb-1 pt-4 text-[length:var(--text-caption1)] font-bold text-[var(--text-primary)] after:h-px after:flex-1 after:bg-[var(--separator)] after:content-['']">
            {day.label}
          </h3>
          {day.rows.map((row) => (
            <FeedRow key={row.kind === "item" ? row.item.id : row.id} row={row} byName={byName} isDark={isDark} />
          ))}
        </section>
      ))}
    </div>
  )
}
