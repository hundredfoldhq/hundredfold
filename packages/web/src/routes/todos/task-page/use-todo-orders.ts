import type { MouseEvent } from "react"
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { WorkItemDetailWire } from "@/lib/api"
import { draftOps, writeTodoOrders, type OrderDraft, type OrdersWire } from "@/lib/orders"
import { getTodoSchedule, type TodoScheduleWire } from "@/lib/todo-schedule-api"
import { invalidateTodoCaches } from "../todo-edit-request"
import { useOpenRepeat } from "./schedule/repeat-line"
import { useCalendarEnabled } from "./schedule/use-calendar-enabled"
import { latestTodoVersion, todoWriteScope } from "./todo-write-queue"

/** A Todo's orders as its page holds them, and the one way to change them, for who may. */
export interface TodoOrders {
  orders: OrdersWire
  /** Saved as it is chosen. Rejects with the gateway's refusal. Absent for who may only read them. */
  apply?: (drafts: OrderDraft[]) => Promise<void>
  /** Opens the repeat this day's Todo is of; absent where the reader is not told of one. */
  openRepeat?: (event: MouseEvent<HTMLElement>) => void
  /** The Todo itself is done or cancelled, so nothing of it goes ahead. */
  closed: boolean
}

function useOrderWrite(id: string, version: number | undefined) {
  const qc = useQueryClient()
  const write = useMutation({
    scope: todoWriteScope(id),
    mutationFn: (drafts: OrderDraft[]) => writeTodoOrders(id, draftOps(drafts), latestTodoVersion(qc, id, version!)),
    onSuccess: async (written: TodoScheduleWire) => {
      qc.setQueryData(["work-item", id, "schedule", written.version], written)
      qc.setQueryData<WorkItemDetailWire>(["work-item", id], (current) =>
        current ? { ...current, workItem: { ...current.workItem, version: written.version } } : current)
      await invalidateTodoCaches(qc, id)
    },
    onError: () => invalidateTodoCaches(qc, id),
  })
  return async (drafts: OrderDraft[]) => { await write.mutateAsync(drafts) }
}

/**
 * Undefined where nothing of orders shows: the calendar is off, the read was refused or told of no orders, or its answer
 * has not come. The same read, under the same key, as the rail's Schedule group makes, for whoever reads the Todo.
 * `orderable`: may change its schedule, so its orders too.
 */
export function useTodoOrders(detail: WorkItemDetailWire | undefined, orderable: boolean): TodoOrders | undefined {
  const on = useCalendarEnabled()
  const id = detail?.workItem.id ?? ""
  const version = detail?.workItem.version
  const { data } = useQuery({
    queryKey: ["work-item", id, "schedule", version],
    queryFn: () => getTodoSchedule(id),
    enabled: on && id !== "",
    placeholderData: keepPreviousData,
  })
  const write = useOrderWrite(id, version)
  const openRepeat = useOpenRepeat()
  // Kept data of the Todo that was open before is not this one's.
  return on && data?.todoId === id ? viewOf(data, { apply: orderable ? write : undefined, closed: isClosed(detail) }, openRepeat) : undefined
}

const isClosed = (detail: WorkItemDetailWire | undefined): boolean =>
  detail?.workItem.status === "done" || detail?.workItem.status === "cancelled"

function viewOf({ orders, repeat }: TodoScheduleWire, page: Pick<TodoOrders, "apply" | "closed">, openRepeat: ReturnType<typeof useOpenRepeat>): TodoOrders | undefined {
  return orders && { orders, ...page, openRepeat: repeat ? (event) => openRepeat(repeat, event) : undefined }
}
