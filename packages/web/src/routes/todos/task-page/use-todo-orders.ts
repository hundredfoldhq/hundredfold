import type { MouseEvent } from "react"
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { WorkItemDetailWire } from "@/lib/api"
import { draftOps, NO_ORDERS, writeTodoOrders, type OrderDraft, type OrdersWire } from "@/lib/orders"
import { getTodoSchedule, type TodoScheduleWire } from "@/lib/todo-schedule-api"
import { invalidateTodoCaches } from "../todo-edit-request"
import { useOpenRepeat } from "./schedule/repeat-line"
import { useCalendarEnabled } from "./schedule/use-calendar-enabled"
import { latestTodoVersion, todoWriteScope } from "./todo-write-queue"

/** A Todo's orders as its page holds them, and the one way to change them. */
export interface TodoOrders {
  orders: OrdersWire
  /** Saved as it is chosen. Rejects with the gateway's refusal. */
  apply: (drafts: OrderDraft[]) => Promise<void>
  /** Opens the repeat this day's Todo is of; absent where the reader is not told of one. */
  openRepeat?: (event: MouseEvent<HTMLElement>) => void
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
 * Undefined where nothing of orders shows: the calendar is off, the reader may not change this Todo's schedule, or the
 * answer has not come. The same read, under the same key, as the rail's Schedule group makes.
 */
export function useTodoOrders(detail: WorkItemDetailWire | undefined, orderable: boolean): TodoOrders | undefined {
  const on = useCalendarEnabled() && orderable
  const id = detail?.workItem.id ?? ""
  const version = detail?.workItem.version
  const { data } = useQuery({
    queryKey: ["work-item", id, "schedule", version],
    queryFn: () => getTodoSchedule(id),
    enabled: on && id !== "",
    placeholderData: keepPreviousData,
  })
  const apply = useOrderWrite(id, version)
  const openRepeat = useOpenRepeat()
  // Kept data of the Todo that was open before is not this one's.
  return on && data?.todoId === id ? viewOf(data, apply, openRepeat) : undefined
}

function viewOf({ orders, repeat }: TodoScheduleWire, apply: TodoOrders["apply"], openRepeat: ReturnType<typeof useOpenRepeat>): TodoOrders {
  return { orders: orders ?? NO_ORDERS, apply, openRepeat: repeat ? (event) => openRepeat(repeat, event) : undefined }
}
