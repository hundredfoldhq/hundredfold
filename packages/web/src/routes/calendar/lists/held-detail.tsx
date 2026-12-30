import { useNavigate } from "react-router-dom"
import { useQueryClient } from "@tanstack/react-query"
import type { HeldRiskWire, SeriesWire } from "@/lib/calendar-api"
import { draftOps, heldBy, heldQuestion, writeSeriesOrders, writeTodoOrders, type OrderDraft, type OrderEnd, type OrdersWire } from "@/lib/orders"
import { raiseNotice } from "@/lib/notices"
import { useMember } from "@/hooks/use-principal"
import { useSetWorkItemStatus } from "@/routes/todos/use-todos"
import { useCloseGate } from "@/routes/todos/pickers/close-gate"
import { cancelChoice } from "@/routes/todos/task-page/use-task-relations"
import { invalidateTodoCaches } from "@/routes/todos/todo-edit-request"
import { latestTodoVersion } from "@/routes/todos/task-page/todo-write-queue"
import { useBlockSchedule } from "../detail/block-facts"
import { runForTodo } from "../grid/run-for-todo"
import { HeldChoices } from "../orders/held-choices"
import { refreshCalendar, writeError } from "../use-calendar"
import { useMayOrder } from "../use-may-order"
import { useSeries } from "../use-series"

/* A held Todo or repeat as At risk opens it: why it waits, and for who may, the three choices (FR-033). */

interface DetailProps {
  item: HeldRiskWire
  /** Every earlier one the calendar says it waits on, for one who only reads it. */
  ends: readonly (OrderEnd | null)[]
  sheet: boolean
  onClose: () => void
}

const QUESTION = "text-[13px] text-[var(--text-primary)]"
const OPEN = "cal-bt cal-bt--soft max-[700px]:!h-11 max-[700px]:flex-1"

/** The orders of its own that hold it, once they have been read; none while there is nothing to choose from. */
const choosable = (orders: OrdersWire | undefined) => (orders ? heldBy(orders) : [])

/**
 * "Cancel this one too", which is the operator's alone, as on the Todo's own page, and waits where the page's does: over
 * open sub-Todos, and until they have been counted.
 */
function useCancelDrop(todoId: string, offered: boolean, run: () => void) {
  const gate = useCloseGate(todoId, offered)
  if (!offered) return undefined
  const unread = gate.failed ? "Couldn't check its sub-Todos" : gate.pending ? "Checking sub-Todos…" : undefined
  const choice = cancelChoice(gate.counts.openChildren, run)!
  return { label: "Cancel this one too", run, blocked: unread ?? choice.blocked }
}

/** A day's Todo, or a Todo of no repeat. */
export function HeldTodo({ item, ends, sheet, onClose }: DetailProps) {
  const todoId = item.todoId!
  const qc = useQueryClient()
  const navigate = useNavigate()
  const mine = useMayOrder(item.board)
  const member = useMember() !== null
  const view = useBlockSchedule(todoId).data
  const status = useSetWorkItemStatus()
  const held = mine ? choosable(view?.orders) : []
  const apply = async (drafts: OrderDraft[]) => {
    try {
      await runForTodo(qc, todoId, () => writeTodoOrders(todoId, draftOps(drafts), latestTodoVersion(qc, todoId, view!.version)))
    } finally {
      await invalidateTodoCaches(qc, todoId)
    }
  }
  const cancel = () => status.mutate(
    { id: todoId, status: "cancelled" },
    { onError: (cause) => raiseNotice({ level: "error", title: `Couldn't cancel ${todoId}`, description: writeError(cause) }) },
  )
  const drop = useCancelDrop(todoId, !member && held.length > 0, cancel)
  return (
    <>
      {held.length > 0
        ? <HeldChoices held={held} later="todo" exclude={new Set([todoId])} sheet={sheet} apply={apply} drop={drop} />
        : <p className={QUESTION}>{heldQuestion(ends, "todo", mine)}</p>}
      <div className="cal-pop__f">
        <button type="button" className={OPEN} onClick={() => { onClose(); void navigate(`/todos/${encodeURIComponent(todoId)}`) }}>Open Todo</button>
      </div>
    </>
  )
}

const ownTodos = (series: SeriesWire): ReadonlySet<string> => new Set([series.id, ...series.occurrences.map((occurrence) => occurrence.todoId)])

interface SeriesDetailProps extends DetailProps {
  owner: string | undefined
  /** Opens the repeat's editor, the list's to open: this goes with its row. `ending` asks the delete question at once. */
  openRepeat: (series: SeriesWire, ending?: boolean) => void
}

/** A whole repeat, which is asked about once. */
export function HeldSeries({ item, ends, sheet, owner, openRepeat, onClose }: SeriesDetailProps) {
  const qc = useQueryClient()
  const series = useSeries(owner).data?.find((one) => one.id === item.seriesId)
  const mine = useMayOrder(item.board)
  const open = (ending?: boolean) => {
    onClose()
    openRepeat(series!, ending)
  }
  const apply = async (drafts: OrderDraft[]) => {
    try {
      await writeSeriesOrders(series!.id, draftOps(drafts))
    } finally {
      await refreshCalendar(qc)
    }
  }
  const held = mine && series ? choosable(series.orders) : []
  return (
    <>
      {held.length > 0
        ? <HeldChoices held={held} later="series" exclude={ownTodos(series!)} sheet={sheet} apply={apply} drop={{ label: "End the repeat", run: () => open(true) }} />
        : <p className={QUESTION}>{heldQuestion(ends, "series", mine)}</p>}
      <div className="cal-pop__f">
        <button type="button" className={OPEN} disabled={!series} onClick={() => open()}>Open the repeat</button>
      </div>
    </>
  )
}
