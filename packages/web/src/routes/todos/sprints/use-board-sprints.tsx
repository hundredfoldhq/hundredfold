import { lazy, Suspense, useCallback, useMemo } from "react"
import { LoadBoundary } from "@/components/ui/lazy-overlay"
import { fieldOf, withField, type TodoFilters } from "@/lib/todo-filters"
import { SprintStrip } from "./sprint-strip"
import type { CardSprints } from "./sprint-card-menu"
import { usePlannerState } from "./use-planner-state"
import { sprintErrorMessage, useSetWorkItemSprint, useSprints } from "./use-sprints"
import { raiseNotice } from "@/lib/notices"

/* The planner is only needed once someone opens it, so it stays out of the board chunk and loads on first open. */
const SprintsPanel = lazy(() => import("./sprints-panel").then((module) => ({ default: module.SprintsPanel })))

const QUIET_TEXT_CLASS = "px-[var(--space-3)] py-3 text-[length:var(--text-footnote)] text-[var(--text-tertiary)] md:px-[var(--space-10)]"

/* Everything the board needs for sprints, in one place: the strip under the filter row while a sprint filter is set,
 * the planner panel that takes the board's body while it is open, and the card sprints a card's right-click menu
 * offers. The board mounts `strip`, draws `planner` in place of its body when there is one, hands `openPlanner` to its
 * filter controls, and gives `cardSprints` to the card menu. */

export function useBoardSprints({ filters, setFilters, mobile }: {
  filters: TodoFilters
  setFilters: (next: TodoFilters) => void
  mobile: boolean
}) {
  const { planner: plannerState, setPlanner } = usePlannerState()
  const sprints = useSprints(!mobile)
  const openSprints = useMemo(() => (sprints.data ?? []).filter((sprint) => sprint.status !== "closed"), [sprints.data])
  const onMoveError = useCallback(
    (error: unknown) => raiseNotice({ level: "error", title: sprintErrorMessage(error, "The gateway refused to move the Todo to that sprint") }),
    [],
  )
  const setSprint = useSetWorkItemSprint()
  const cardSprints = useMemo<CardSprints | undefined>(
    () => (mobile ? undefined : { sprints: openSprints, move: (item, sprint) => setSprint.mutate({ id: item.id, sprint }, { onError: onMoveError }) }),
    [mobile, openSprints, setSprint.mutate, onMoveError],
  )
  const openPlanner = useCallback(() => setPlanner({}), [setPlanner])
  const closePlanner = useCallback(() => setPlanner(null), [setPlanner])

  // The strip summarises one sprint; with several chosen, or "is not", there is no single one to describe.
  const sprintFilter = fieldOf(filters, "sprint")
  const stripFilter = sprintFilter && !sprintFilter.not && sprintFilter.values.length === 1 ? sprintFilter.values[0] : undefined
  const strip = stripFilter
    ? <SprintStrip filter={stripFilter} onManage={openPlanner} onComplete={(id) => setPlanner({ completing: id })} />
    : null
  // One that cannot load is closed, so the next open tries (and says so) again.
  const planner = plannerState === null ? null : (
    <LoadBoundary what="The sprint planner" onFailed={closePlanner}>
      <Suspense fallback={<div role="status" className={QUIET_TEXT_CLASS}>Loading sprints…</div>}>
        <SprintsPanel
          completing={plannerState.completing ?? null}
          onCompletingChange={(completing) => setPlanner(completing ? { completing } : {})}
          onClose={closePlanner}
          onShowOnBoard={(sprintId) => {
            closePlanner()
            setFilters(withField(filters, "sprint", { values: [sprintId] }))
          }}
        />
      </Suspense>
    </LoadBoundary>
  )
  return { strip, planner, openPlanner, cardSprints }
}
