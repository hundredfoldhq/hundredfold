import { useCallback } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { api, ApiError, isPositiveTodoVersion, type WorkItemCompactWire } from "@/lib/api"
import { TODO_WRITE_KEY } from "@/lib/query-keys"
import { operatorSafeTodoError } from "@/lib/todos"
import { personLane } from "../task-page/person-route"
import { OPERATOR_ASSIGNEE } from "../util"
import {
  invalidateTodoCaches,
  maximumTodoVersion,
  mergeTodoIntoCaches,
  newTodoEditRequest,
  patchTodoInListCaches,
  saveTodoDetailRemote,
} from "../todo-edit-request"
import { raiseNotice } from "@/lib/notices"

/* Assign a Todo from the board, without opening it: the right-click menu's "Assign to" rows and the card's assignee circle
 * (board/assign-menu.tsx). The two slots a Todo has are written the way the Todo page writes them (task-page/use-task-pickers.tsx),
 * so a choice here and a choice there agree after a refetch:
 *
 *  - an employee goes through the assign route, which checks the roster, leaves the status alone and starts nothing;
 *  - clearing, and a person other than the plain operator, go through the version-fenced edit lane, because the assign route
 *    cannot clear a slot or name a person;
 *  - the operator as the person of a Todo that has nobody is the assign route again, and clearing the operator off a Todo that
 *    holds nothing else is the edit lane (`personLane`).
 *
 * The card shows the change at once in every list the Todo is in, and puts it back, with the gateway's words, if it is refused. */

export type AssignChange =
  | { kind: "employee"; employee: string | null }
  | { kind: "person"; person: string | null }

interface AssignVariables {
  item: WorkItemCompactWire
  change: AssignChange
}

const REFUSED = "The gateway refused the assignment"

/** What the card reads as soon as the choice is made, before the gateway answers. */
function shownAfter(item: WorkItemCompactWire, change: AssignChange): Partial<WorkItemCompactWire> {
  if (change.kind === "employee") return { assignee: change.employee }
  const lane = personLane(item, change.person)
  if (lane === "assign-operator") return { assignee: OPERATOR_ASSIGNEE, humanAssignee: OPERATOR_ASSIGNEE }
  if (lane === "unassign") return { assignee: null, humanAssignee: null }
  return { humanAssignee: change.person }
}

export function useAssignWorkItem() {
  const qc = useQueryClient()

  const mutation = useMutation({
    mutationKey: TODO_WRITE_KEY,
    mutationFn: async ({ item, change }: AssignVariables) => {
      const { id } = item
      const assignee = change.kind === "employee" ? change.employee : undefined
      const lane = change.kind === "person" ? personLane(item, change.person) : null
      if (assignee) {
        mergeTodoIntoCaches(qc, (await api.assignWorkItem(id, assignee)).workItem)
        return
      }
      if (lane === "assign-operator") {
        mergeTodoIntoCaches(qc, (await api.assignWorkItem(id, OPERATOR_ASSIGNEE)).workItem)
        return
      }
      // The edit lane is version-fenced: the newest revision any list holds, since a write in flight may have moved it on.
      const version = maximumTodoVersion(qc, id) ?? item.version
      if (!isPositiveTodoVersion(version)) throw new ApiError(409, "This Todo is missing an authoritative version. Open it to change who it is assigned to.")
      const patch = change.kind === "employee" ? { assignee: null } : lane === "unassign" ? { assignee: null } : { humanAssignee: change.person }
      await saveTodoDetailRemote(qc, id, newTodoEditRequest(patch, version))
    },
    onMutate: ({ item, change }) => ({ undo: patchTodoInListCaches(qc, item.id, shownAfter(item, change)) }),
    onError: (cause, _variables, context) => {
      context?.undo()
      raiseNotice({ level: "error", title: operatorSafeTodoError(cause, cause instanceof ApiError ? cause.message : REFUSED) })
    },
    onSettled: (_data, _error, { item }) => {
      void invalidateTodoCaches(qc, item.id)
    },
  })
  const { mutate } = mutation

  const employee = useCallback((item: WorkItemCompactWire, name: string | null) => mutate({ item, change: { kind: "employee", employee: name } }), [mutate])
  // On a personal board the person is the board's owner and the gateway refuses any other: nothing is sent for one.
  const person = useCallback((item: WorkItemCompactWire, who: string | null) => {
    if (item.personalBoard) return
    mutate({ item, change: { kind: "person", person: who } })
  }, [mutate])
  return { employee, person }
}
