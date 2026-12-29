import { keepPreviousData, useQuery } from "@tanstack/react-query"
import type { WorkItemDetailWire } from "@/lib/api"
import { getTodoSchedule, type RepeatWire } from "@/lib/todo-schedule-api"
import { useCalendarEnabled } from "./use-calendar-enabled"

/**
 * The repeating Todo that made this one, as the gateway tells this reader of it (nothing for a reader who may not see it, or a Todo
 * no repeat made). The same read, under the same key, as the rail's Schedule group makes, so the page's title bar costs no request.
 */
export function useTodoRepeat(detail: WorkItemDetailWire | undefined): RepeatWire | null {
  const on = useCalendarEnabled()
  const id = detail?.workItem.id
  const { data } = useQuery({
    queryKey: ["work-item", id, "schedule", detail?.workItem.version],
    queryFn: () => getTodoSchedule(id!),
    enabled: on && id !== undefined,
    placeholderData: keepPreviousData,
  })
  return data?.repeat ?? null
}
