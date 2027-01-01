import type { QueryClient } from "@tanstack/react-query"
import { getCalendar, undoChange, type CalendarWire } from "@/lib/calendar-api"
import { OUT_OF_ORDER, shouldFollow, type OrdersWire } from "@/lib/orders"
import { dismissNotice, raiseNotice } from "@/lib/notices"
import { getTodoSchedule } from "@/lib/todo-schedule-api"
import { told } from "../mark-done"
import { refreshCalendar } from "../use-calendar"
import { runForTodo } from "./run-for-todo"

/* What is told after a block of an ordered Todo is moved: that it is out of order where it is, and the way back (FR-043). */

const KEY = "calendar-move"
/** Which move is the last one made, so that what is read of an earlier one is never told over it. */
let latest = 0

export interface Moved {
  owner: string | undefined
  todoId: string
  blockId: string
  title: string
  /** The day it was moved to. */
  day: string
  /** What the write was recorded as, which undoing takes back, with whatever moved along. */
  changeId: string
  mayUndo: (board: string | undefined) => boolean
}

const counts = (orders: OrdersWire | undefined): boolean => [...(orders?.after ?? []), ...(orders?.before ?? [])].some((entry) => entry.state === "counts")

/** Every order the calendar says is not kept that this Todo is one end of, each as one line. */
const brokenBy = (data: CalendarWire, todoId: string): string[] => data.atRisk.flatMap((item) => (
  item.kind === "out_of_order" && (item.todoId === todoId || item.earlier?.id === todoId)
    ? shouldFollow([item.todoId, item.title].filter(Boolean).join(" "), item.earlier) : []
))

async function read({ owner, todoId, blockId, day }: Moved) {
  const [schedule, data] = await Promise.all([
    // Without its orders there is still what the calendar says of it.
    getTodoSchedule(todoId).catch(() => undefined),
    getCalendar({ owner, from: day, to: day }),
  ])
  const block = data.blocks.find((one) => one.id === blockId)
  const broken = brokenBy(data, todoId)
  const out = broken.length > 0 || block?.outOfOrder === true
  return { out, broken, board: block?.board, ordered: out || counts(schedule?.orders) }
}

function takeBack(qc: QueryClient, { todoId, title, changeId }: Moved): void {
  void told(runForTodo(qc, todoId, () => undoChange(changeId)), `Couldn't undo: ${title}`)
    .catch(() => {})
    .finally(() => refreshCalendar(qc))
}

/** Call once the move is saved. A move of a Todo with no order says nothing, as before there were any. */
export async function tellMoved(qc: QueryClient, moved: Moved): Promise<void> {
  const turn = ++latest
  // The way back of the move before this one is no longer the way to where things were.
  dismissNotice(KEY)
  const after = await read(moved).catch(() => undefined)
  if (turn !== latest || !after?.ordered) return
  raiseNotice({
    key: KEY,
    level: after.out ? "warning" : "success",
    title: after.out ? `${OUT_OF_ORDER}: ${moved.title}` : `Moved: ${moved.title}`,
    ...(after.broken.length > 0 ? { description: after.broken.join(". ") } : {}),
    ...(moved.mayUndo(after.board) ? { action: { label: "Undo", run: () => takeBack(qc, moved) } } : {}),
  })
}
