import { useMutation, useQueryClient } from "@tanstack/react-query"
import { ApiError } from "@/lib/api"
import { setTodoAutoStart } from "@/lib/api-dispatch-config"
import { TODO_WRITE_KEY } from "@/lib/query-keys"
import { operatorSafeTodoError } from "@/lib/todos"
import { invalidateTodoCaches } from "../todo-edit-request"

/** Turn a Todo's auto-dispatch on or off from a board card or list row: the Todo page's own write (`{ autoStart }`
 *  only, so the engine, model and skills it pins are kept), then every Todo cache is read again so the row follows.
 *  A refusal is announced in the board's callout; nothing else would show it. */
export function useAutoDispatchWorkItem(announce: (message: string) => void) {
  const qc = useQueryClient()
  return useMutation({
    mutationKey: TODO_WRITE_KEY,
    mutationFn: ({ id, autoStart }: { id: string; autoStart: boolean }) => setTodoAutoStart(id, autoStart),
    onError: (error, { id }) => announce(
      error instanceof ApiError && error.status === 403
        ? `${id}: you can't change auto-dispatch for this Todo`
        : `${id}: ${operatorSafeTodoError(error, "couldn't change auto-dispatch")}`,
    ),
    onSettled: (_data, _error, { id }) => invalidateTodoCaches(qc, id),
  })
}
