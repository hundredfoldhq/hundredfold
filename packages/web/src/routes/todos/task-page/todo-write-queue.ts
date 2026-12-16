import { useCallback } from "react"
import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query"
import { api, type WorkItemDetailWire, type WorkItemEditPatch } from "@/lib/api"
import { BoardMoveCancelled } from "@/lib/private-board-move-confirm"
import { invalidateTodoCaches, newTodoEditRequest, saveTodoDetailRemote } from "../todo-edit-request"

/* Every write that names the version of a Todo it edits (its dates and fields, and its scheduling fields) waits
 * in one line per Todo, so each reads the version the one before it left. Two sent at once would both name the
 * same one, and the gateway would refuse the second. */

export const todoWriteScope = (id: string | undefined) => ({ id: `todo-write:${id}` })

interface QueuedTodoEdit { todoId: string; patch: WorkItemEditPatch; version: number }

/** The version the page's copy of the Todo is at when a queued write's turn comes. */
export function latestTodoVersion(qc: QueryClient, id: string, fallback: number): number {
  return qc.getQueryData<WorkItemDetailWire>(["work-item", id])?.workItem.version ?? fallback
}

/** The task page's edit of one Todo's own fields, queued. `onRefused` is told of a write the gateway would not take.
 *  The answer is whether the edit was saved. */
export function useQueuedTodoEdit(id: string | undefined, onRefused: (error: unknown) => void) {
  const qc = useQueryClient()
  const { mutateAsync } = useMutation({
    scope: todoWriteScope(id),
    mutationFn: (edit: QueuedTodoEdit) =>
      saveTodoDetailRemote(qc, edit.todoId, newTodoEditRequest(edit.patch, latestTodoVersion(qc, edit.todoId, edit.version))),
    onError: (error, { todoId }) => {
      // A move the person declined is not a failure to report; the page just goes back to what is saved.
      if (!(error instanceof BoardMoveCancelled)) onRefused(error)
      void invalidateTodoCaches(qc, todoId)
    },
  })
  return useCallback((edit: QueuedTodoEdit) => mutateAsync(edit).then(() => true, () => false), [mutateAsync])
}

/** Schedule a Todo's dispatch, in the same line as its edits: it writes the start date, so the edit after it must read
 *  the version it left. The answer names none, so the page's copy is read again before the next one goes. */
export function useQueuedDispatchLater(id: string | undefined) {
  const qc = useQueryClient()
  const { mutateAsync } = useMutation({
    scope: todoWriteScope(id),
    mutationFn: async ({ todoId, at }: { todoId: string; at: string }) => {
      try {
        await api.scheduleDispatch(todoId, at)
      } finally {
        await qc.invalidateQueries({ queryKey: ["work-item", todoId] })
      }
    },
    onSettled: (_done, _error, { todoId }) => void invalidateTodoCaches(qc, todoId),
  })
  return mutateAsync
}
