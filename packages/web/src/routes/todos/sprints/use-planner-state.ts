import { useCallback, useContext, useState } from "react"
import { TabHostContext, useTabState } from "@/components/shell/tabs/tab-state"
import { useBoardTabId } from "../board/board-tab"

/* Whether the sprint planner is open over a board, and which sprint it is completing. In a layout tab that is the tab's
 * own state (layout `tabState`, under `planner`), so a tab switch and a reload bring the planner back where it was; the
 * rest of the tab's state (the Todos tab's board) is kept as it is. A board in no tab holds it for its own life. */

export interface PlannerState {
  /** The sprint whose complete step is showing; absent on the list. */
  completing?: string
}

const PLANNER_KEY = "planner"

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

/** The planner a tab's state holds, or null for none; a malformed entry is none. */
export function plannerFromTabState(state: unknown): PlannerState | null {
  const held = record(state)[PLANNER_KEY]
  if (held === null || typeof held !== "object" || Array.isArray(held)) return null
  const completing = (held as { completing?: unknown }).completing
  return typeof completing === "string" && completing ? { completing } : {}
}

/** The tab's state with the planner set (or, for null, taken out), the rest kept. */
export function withPlanner(state: unknown, planner: PlannerState | null): Record<string, unknown> {
  const next = { ...record(state) }
  if (planner) next[PLANNER_KEY] = planner.completing ? { completing: planner.completing } : {}
  else delete next[PLANNER_KEY]
  return next
}

export function usePlannerState(): { planner: PlannerState | null; setPlanner: (next: PlannerState | null) => void } {
  const tabId = useBoardTabId()
  const host = useContext(TabHostContext)
  const tabState = useTabState(tabId ?? "")
  const [local, setLocal] = useState<PlannerState | null>(null)
  const inTab = tabId !== null && host !== null
  const setPlanner = useCallback((next: PlannerState | null) => {
    if (inTab) host.setTabState(tabId, withPlanner(tabState, next))
    else setLocal(next)
  }, [host, inTab, tabId, tabState])
  return { planner: inTab ? plannerFromTabState(tabState) : local, setPlanner }
}
