import type { ReactNode } from "react"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"

/* Todo detail's one tab row (spec 014 FR-040): Overview · Comments · Activity · Sub-tasks ·
 * Sessions · Files, the same at the route, in a Todo tab of any width and on the phone. There is
 * no second row under any of them. Only the selected tab's content is mounted. */

export type TaskTabId = "overview" | "comments" | "activity" | "subtasks" | "sessions" | "files"

export const TASK_TABS: ReadonlyArray<{ id: TaskTabId; label: string }> = [
  { id: "overview", label: "Overview" },
  { id: "comments", label: "Comments" },
  { id: "activity", label: "Activity" },
  { id: "subtasks", label: "Sub-tasks" },
  { id: "sessions", label: "Sessions" },
  { id: "files", label: "Files" },
]

export type TaskTabCounts = Partial<Record<TaskTabId, string | number>>

function TabLabel({ label, count }: { label: string; count: string | number | undefined }) {
  return (
    <span className="flex items-center gap-1.5 whitespace-nowrap">
      <span data-tab-label>{label}</span>
      {count !== undefined && count !== 0 && (
        <span className="rounded-full bg-[var(--fill-tertiary)] px-1.5 text-[length:var(--text-caption1)] tabular-nums text-[var(--text-secondary)]">{count}</span>
      )}
    </span>
  )
}

export function TaskTabs({ value, onChange, counts, mobile, panels }: {
  value: TaskTabId
  onChange: (tab: TaskTabId) => void
  counts: TaskTabCounts
  mobile: boolean
  panels: Record<TaskTabId, () => ReactNode>
}) {
  return (
    <Tabs value={value} onValueChange={(next) => onChange(next as TaskTabId)} className="mt-5">
      {/* One row that scrolls sideways rather than wrapping; a phone's targets are 44px tall. */}
      <TabsList variant="line" aria-label="Todo sections" className="max-w-full overflow-x-auto">
        {TASK_TABS.map((tab) => (
          <TabsTrigger key={tab.id} value={tab.id} className={mobile ? "min-h-11" : undefined}>
            <TabLabel label={tab.label} count={counts[tab.id]} />
          </TabsTrigger>
        ))}
      </TabsList>
      {TASK_TABS.map((tab) => (
        <TabsContent key={tab.id} value={tab.id}>
          <div data-testid={`task-tab-${tab.id}`}>{value === tab.id ? panels[tab.id]() : null}</div>
        </TabsContent>
      ))}
    </Tabs>
  )
}
