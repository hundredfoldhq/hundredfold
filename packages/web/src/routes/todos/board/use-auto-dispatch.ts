import { useMutation, useQueryClient } from "@tanstack/react-query"
import { ApiError } from "@/lib/api"
import { setTodoAutoStart } from "@/lib/api-dispatch-config"
import { TODO_WRITE_KEY } from "@/lib/query-keys"
import { operatorSafeTodoError } from "@/lib/todos"
import { invalidateTodoCaches, patchTodoInListCaches } from "../todo-edit-request"
import { raiseNotice } from "@/lib/notices"

/** Turn a Todo's auto-dispatch on or off from a board card or list row: the Todo page's own write (`{ autoStart }`
 *  only, so the engine, model and skills it pins are kept). The row shows the new state at once; every Todo cache is
 *  then read again so it follows the gateway. A refusal puts the row back and is said in a notice;
 *  nothing else would show it. */
export function useAutoDispatchWorkItem() {
  const qc = useQueryClient()
  return useMutation({
    mutationKey: TODO_WRITE_KEY,
    mutationFn: ({ id, autoStart }: { id: string; autoStart: boolean }) => setTodoAutoStart(id, autoStart),
    onMutate: async ({ id, autoStart }) => {
      await qc.cancelQueries({ queryKey: ["work-items"] })
      return { restore: patchTodoInListCaches(qc, id, { autoStart }) }
    },
    onError: (error, { id }, context) => {
      context?.restore()
      raiseNotice({
        level: "error",
        title: error instanceof ApiError && error.status === 403
          ? `${id}: you can't change auto-dispatch for this Todo`
          : `${id}: ${operatorSafeTodoError(error, "couldn't change auto-dispatch")}`,
      })
    },
    onSettled: (_data, _error, { id }) => invalidateTodoCaches(qc, id),
  })
}
