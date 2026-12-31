import { useQuery } from "@tanstack/react-query"
import { heldBy, heldQuestion, type OrdersWire } from "@/lib/orders"
import { TODO_QUERY_FRESHNESS } from "@/lib/query-keys"
import { getTodoSchedule } from "@/lib/todo-schedule-api"

/** What a held card says: what was cancelled, and where it is the repeat that waits, that it is and where the choice is. */
export function heldWords(orders: OrdersWire): string | undefined {
  const own = heldBy(orders)
  if (own.length > 0) return `${heldQuestion(own.map((entry) => entry.earlier), "todo", true)} Open it to choose.`
  const repeats = orders.after.filter((entry) => entry.state === "held")
  if (repeats.length === 0) return undefined
  return `It is its repeat that waits. ${heldQuestion(repeats.map((entry) => entry.earlier), "series", true)} Open it, then Open the repeat.`
}

/** Read from the Todo's orders, which only a held card asks for. */
export function useHeldQuote(todoId: string, held: boolean): string | undefined {
  const view = useQuery({ queryKey: ["work-item", todoId, "schedule", "calendar"], queryFn: () => getTodoSchedule(todoId), ...TODO_QUERY_FRESHNESS, enabled: held }).data
  return view?.orders && heldWords(view.orders)
}
