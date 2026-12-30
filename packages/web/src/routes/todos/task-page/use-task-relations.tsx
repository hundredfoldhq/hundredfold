import { useEffect, useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { api, ApiError, type WorkItemDetailWire, type WorkItemRelationKindWire, type WorkItemRelationWire } from "@/lib/api"
import { onComposerFocusRequest } from "./composer-focus"
import { RelationsSection, type RelationOrders } from "./relations"
import { useTodoOrders, type TodoOrders } from "./use-todo-orders"

const pageOf = (detail: WorkItemDetailWire | undefined): { id?: string; relations?: WorkItemRelationWire[] } =>
  ({ id: detail?.workItem.id, relations: detail?.relations })

const mayChange = (todo: TodoOrders | undefined): boolean => todo?.apply !== undefined

/** "Cancel this one too". The gateway cancels nothing over open sub-Todos, and it cascades only a Done. */
export function cancelChoice(openChildren: number, run: () => void): RelationOrders["cancel"] {
  return { run, blocked: openChildren > 0 ? `${openChildren} sub-Todo${openChildren === 1 ? "" : "s"} still open` : undefined }
}

/**
 * The task page's relations: the section (absent while there is nothing to show) and, for a reader who may
 * link Todos or order this one on the calendar, the request that opens the add form. A link made or removed
 * elsewhere arrives with the Todo's own refetch.
 */
export function useTaskRelations({
  detail,
  editable,
  orderable,
  cancel,
  failWith,
}: {
  detail: WorkItemDetailWire | undefined
  editable: boolean
  /** May change this Todo's schedule, so may order it. Its orders are shown to whoever reads its schedule. */
  orderable: boolean
  /** Cancels this Todo, for who may. */
  cancel?: RelationOrders["cancel"]
  failWith: (fallback: string) => (error: unknown) => void
}) {
  const { id, relations = [] } = pageOf(detail)
  const [addRequest, setAddRequest] = useState(0)
  // A form left open belongs to the Todo it was opened on.
  useEffect(() => setAddRequest(0), [id])
  // A move into Blocked asks for the comment composer, which the form holds aside on a phone.
  useEffect(() => onComposerFocusRequest((requested) => { if (requested === id) setAddRequest(0) }), [id])
  const { add, remove } = useRelationMutations(id, failWith)

  const onStartAdd = () => setAddRequest((requests) => requests + 1)
  const todo = useTodoOrders(detail, orderable)
  const links = editable ? { onAdd: add, onRemove: remove } : undefined
  // Orders that can only be read open no form.
  const open = links !== undefined || mayChange(todo)
  const editing = open ? { addRequest, onStartAdd, onCancelAdd: () => setAddRequest(0), ...links } : undefined
  const orders = todo && { todo, cancel, fail: failWith("Couldn't change the order") }

  return {
    adding: open && addRequest > 0,
    startAdding: open && id ? onStartAdd : undefined,
    section: id ? <RelationsSection key={id} id={id} relations={relations} editing={editing} orders={orders} /> : null,
  }
}

function useRelationMutations(id: string | undefined, failWith: (fallback: string) => (error: unknown) => void) {
  const qc = useQueryClient()
  // Both ends of a link change, and a `blocks` link changes what the boards show.
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["work-item"] })
    void qc.invalidateQueries({ queryKey: ["work-item-tree"] })
    void qc.invalidateQueries({ queryKey: ["work-items"] })
  }
  const adding = useMutation({
    mutationFn: ({ srcId, kind, dstId }: { srcId: string; kind: WorkItemRelationKindWire; dstId: string }) =>
      api.addWorkItemRelation(srcId, kind, dstId),
    onError: failWith("Couldn't add the relation"),
    onSettled: refresh,
  })
  const removing = useMutation({
    mutationFn: (relation: WorkItemRelationWire) =>
      relation.direction === "in"
        ? api.removeWorkItemRelation(relation.other.id, relation.kind, id!)
        : api.removeWorkItemRelation(id!, relation.kind, relation.other.id),
    // Not found: the link is already gone, which the refetch shows.
    onError: (error) => {
      if (!(error instanceof ApiError && error.status === 404)) failWith("Couldn't remove the relation")(error)
    },
    onSettled: refresh,
  })
  return {
    add: (srcId: string, kind: WorkItemRelationKindWire, dstId: string) => adding.mutate({ srcId, kind, dstId }),
    remove: (relation: WorkItemRelationWire) => removing.mutate(relation),
  }
}
