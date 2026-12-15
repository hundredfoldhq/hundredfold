import { useMemo, useState } from "react"
import { skipToken, useQuery } from "@tanstack/react-query"
import { api, type Employee, type LinkedSessionWire, type WorkItemDetailWire } from "@/lib/api"
import { useViewer, withCreatorActor } from "../attribution"
import { buildActivity, filterActivity, groupByDay, type ActivityFilter, type ActivityItem } from "./activity-feed"
import { commentHeadRequest, mergeCommentPages } from "./comment-window"
import { FeedRow } from "./feed-rows"

/* The Activity tab: a segmented filter over one feed, cut into days, oldest
 * first. The model is activity-feed.ts; the rows are feed-rows.tsx. */

export interface ActivityModel {
  items: ActivityItem[]
  /** The tab's badge: what happened to the Todo. Comments are counted on their own tab. */
  count: number
  filter: ActivityFilter
  setFilter: (filter: ActivityFilter) => void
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
  // Kept per Todo, outside the tab, so a switch to another tab and back does not lose the choice.
  const id = detail?.workItem.id ?? ""
  const [filters, setFilters] = useState<Record<string, ActivityFilter>>({})
  return {
    items,
    count: items.filter((item) => item.kind !== "comment").length,
    filter: filters[id] ?? "all",
    setFilter: (filter) => setFilters((current) => ({ ...current, [id]: filter })),
  }
}

const FILTERS: ReadonlyArray<{ id: ActivityFilter; label: string; empty: string }> = [
  { id: "all", label: "All", empty: "Nothing has happened here yet." },
  { id: "history", label: "History", empty: "No changes yet." },
  { id: "runs", label: "Runs", empty: "No runs yet." },
  { id: "sessions", label: "Sessions", empty: "No linked sessions." },
]

function FilterControl({ value, onChange }: { value: ActivityFilter; onChange: (filter: ActivityFilter) => void }) {
  return (
    <div role="group" aria-label="Filter activity" className="flex w-full max-w-[360px] gap-0.5 rounded-full bg-[var(--fill-tertiary)] p-0.5">
      {FILTERS.map((filter) => (
        <button
          key={filter.id}
          type="button"
          aria-pressed={filter.id === value}
          onClick={() => onChange(filter.id)}
          className={`focus-outline min-h-8 min-w-0 flex-1 rounded-full px-2 text-[length:var(--text-footnote)] font-medium outline-none transition-colors max-[700px]:min-h-10 ${
            filter.id === value
              ? "bg-[var(--surface)] text-[var(--text-primary)] shadow-[var(--shadow-subtle)]"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          {filter.label}
        </button>
      ))}
    </div>
  )
}

export function HistorySection({ feed, byName, isDark }: {
  feed: ActivityModel
  byName: Map<string, Employee>
  isDark: boolean
}) {
  const days = groupByDay(filterActivity(feed.items, feed.filter), new Date())
  return (
    <div data-testid="task-activity" className="pt-3">
      <FilterControl value={feed.filter} onChange={feed.setFilter} />
      {days.length === 0 && <p className="py-3 text-[13px] text-[var(--text-tertiary)]">{FILTERS.find((filter) => filter.id === feed.filter)?.empty}</p>}
      {/* Keyed by filter, so each one loads its groups afresh. */}
      <div key={feed.filter}>
        {days.map((day) => (
          <section key={day.label} aria-label={day.label}>
            <h3 className="m-0 flex items-center gap-2.5 pb-1 pt-4 text-[length:var(--text-caption1)] font-bold text-[var(--text-primary)] after:h-px after:flex-1 after:bg-[var(--separator)] after:content-['']">
              {day.label}
            </h3>
            {day.rows.map((row) => (
              <FeedRow key={row.kind === "item" ? row.item.id : row.id} row={row} openFields={feed.filter === "history"} byName={byName} isDark={isDark} />
            ))}
          </section>
        ))}
      </div>
    </div>
  )
}
