import { useCallback, useLayoutEffect, useRef, type ReactNode } from "react"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"

/* Todo detail's one tab row (spec 014 FR-040): Comments · Activity · Sub-tasks ·
 * Sessions · Files, under the description, the same at the route, in a Todo tab of any width and on the phone. There is
 * no second row under any of them. Only the selected tab's content is mounted.
 *
 * Choosing a tab does not move the page. Only the selected tab's content is mounted, so a shorter tab shrinks the page
 * and the browser would pull the scroll offset up to the new bottom, carrying the tab row from under the pointer. The
 * panel keeps the room the offset needs until the reader scrolls back up into the page's own height, then lets it go. */

const SCROLLER = "[data-scrollable]"

export type TaskTabId = "comments" | "activity" | "subtasks" | "sessions" | "files"

export const TASK_TABS: ReadonlyArray<{ id: TaskTabId; label: string }> = [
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

/** Keeps the scroll offset a tab change would lose: `hold` notes it as the reader chooses, and once the new tab is in the DOM the panel is given the room it needs. */
function useScrollHold(value: TaskTabId) {
  const root = useRef<HTMLDivElement>(null)
  const held = useRef<{ scroller: HTMLElement; top: number } | null>(null)
  const watching = useRef<(() => void) | null>(null)
  const hold = useCallback(() => {
    const scroller = root.current?.closest<HTMLElement>(SCROLLER)
    held.current = scroller ? { scroller, top: scroller.scrollTop } : null
  }, [])
  useLayoutEffect(() => {
    const pending = held.current
    held.current = null
    watching.current?.()
    root.current?.querySelectorAll<HTMLElement>("[data-tab-panel]").forEach((other) => { other.style.minHeight = "" })
    const panel = root.current?.querySelector<HTMLElement>(`[data-testid="task-tab-${value}"]`)
    const body = panel?.firstElementChild as HTMLElement | null
    if (!pending || !panel || !body) return
    const { scroller, top } = pending
    // What the page is short of, once the new tab is in: the offset the browser would otherwise clamp.
    const short = top - Math.max(0, scroller.scrollHeight - scroller.clientHeight)
    if (short <= 0) return
    panel.style.minHeight = `${Math.ceil(body.offsetHeight + short)}px`
    scroller.scrollTop = top
    // Held only while the reader is below the page's own end: scrolling up out of the borrowed room lets it go.
    const release = () => {
      const borrowed = panel.offsetHeight - body.offsetHeight
      if (scroller.scrollTop + scroller.clientHeight > scroller.scrollHeight - borrowed) return
      panel.style.minHeight = ""
      stop()
    }
    const stop = () => { scroller.removeEventListener("scroll", release); watching.current = null }
    scroller.addEventListener("scroll", release, { passive: true })
    watching.current = stop
  }, [value])
  useLayoutEffect(() => () => watching.current?.(), [])
  return { root, hold }
}

export function TaskTabs({ value, onChange, counts, mobile, panels }: {
  value: TaskTabId
  onChange: (tab: TaskTabId) => void
  counts: TaskTabCounts
  mobile: boolean
  panels: Record<TaskTabId, () => ReactNode>
}) {
  const { root, hold } = useScrollHold(value)
  return (
    <div ref={root}>
      <Tabs value={value} onValueChange={(next) => { if (next !== value) hold(); onChange(next as TaskTabId) }} className="mt-5">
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
            <div data-testid={`task-tab-${tab.id}`} data-tab-panel>{value === tab.id ? <div className="flow-root">{panels[tab.id]()}</div> : null}</div>
          </TabsContent>
        ))}
      </Tabs>
    </div>
  )
}
