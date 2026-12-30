import { useCallback, useMemo } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { ApiError, isPositiveTodoVersion, type WorkItemCompactWire } from "@/lib/api"
import { useProjectList } from "@/hooks/use-projects"
import type { ProjectWire } from "@/lib/project-api"
import { noProjectRef } from "@/lib/project-ref"
import { TODO_WRITE_KEY } from "@/lib/query-keys"
import { operatorSafeTodoError } from "@/lib/todos"
import { invalidateTodoCaches, maximumTodoVersion, newTodoEditRequest, patchTodoInListCaches, saveTodoDetailRemote } from "../todo-edit-request"
import type { CardProjects } from "./project-menu"
import { raiseNotice } from "@/lib/notices"

/* Put a Todo in a project from the board: the Todo page's own write (a ref in `department`, through the version-fenced
 * edit lane), shown on the card at once and put back, with the gateway's words, if it is refused. */

interface Move {
  item: WorkItemCompactWire
  project: ProjectWire | null
}

export function useMoveToProject(sheet: boolean): CardProjects {
  const qc = useQueryClient()
  const list = useProjectList()
  const { mutate } = useMutation({
    mutationKey: TODO_WRITE_KEY,
    mutationFn: async ({ item, project }: Move) => {
      const version = maximumTodoVersion(qc, item.id) ?? item.version
      if (!isPositiveTodoVersion(version)) throw new ApiError(409, "This Todo is missing an authoritative version. Open it to change its project.")
      const department = project?.ref ?? noProjectRef(item.department ?? "")
      await saveTodoDetailRemote(qc, item.id, newTodoEditRequest({ department }, version))
    },
    onMutate: ({ item, project }) => ({
      undo: patchTodoInListCaches(qc, item.id, { project: project && { id: project.id, ref: project.ref, name: project.name, archived: project.archived } }),
    }),
    onError: (cause, _variables, context) => {
      context?.undo()
      raiseNotice({ level: "error", title: operatorSafeTodoError(cause, cause instanceof ApiError ? cause.message : "Couldn't move it to that project") })
    },
    onSettled: (_data, _error, { item }) => {
      void invalidateTodoCaches(qc, item.id)
    },
  })
  const move = useCallback((item: WorkItemCompactWire, project: ProjectWire | null) => mutate({ item, project }), [mutate])
  return useMemo(() => ({ list, move, sheet }), [list, move, sheet])
}
