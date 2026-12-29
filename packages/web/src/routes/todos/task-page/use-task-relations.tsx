import { useEffect, useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { api, ApiError, type WorkItemDetailWire, type WorkItemRelationKindWire, type WorkItemRelationWire } from "@/lib/api"
import { onComposerFocusRequest } from "./composer-focus"
import { RelationsSection } from "./relations"

/**
 * The task page's relations: the section (absent while there is nothing to show) and, for a reader who may
 * link Todos, the request that opens the add form. A link made or removed elsewhere arrives with the Todo's
 * own refetch.
 */
export function useTaskRelations({
  detail,
  editable,
  failWith,
}: {
  detail: WorkItemDetailWire | undefined
  editable: boolean
  failWith: (fallback: string) => (error: unknown) => void
}) {
  const id = detail?.workItem.id
  const [addRequest, setAddRequest] = useState(0)
  // A form left open belongs to the Todo it was opened on.
  useEffect(() => setAddRequest(0), [id])
  // A move into Blocked asks for the comment composer, which the form holds aside on a phone.
  useEffect(() => onComposerFocusRequest((requested) => { if (requested === id) setAddRequest(0) }), [id])
  const { add, remove } = useRelationMutations(id, failWith)

  const onStartAdd = () => setAddRequest((requests) => requests + 1)
  const relations = detail?.relations ?? []
  const editing = editable
    ? { addRequest, onStartAdd, onCancelAdd: () => setAddRequest(0), onAdd: add, onRemove: remove }
    : undefined

  return {
    adding: editable && addRequest > 0,
    startAdding: editable && id ? onStartAdd : undefined,
    section: id ? <RelationsSection key={id} id={id} relations={relations} editing={editing} /> : null,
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
