import { useCallback, useMemo } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { api } from "@/lib/api"
import { closeGateCounts, type CloseGateCounts } from "@/lib/legal-targets"
import { PickerNote } from "./picker-shell"

/* The close gate's pre-check, for a status picker on a surface that does not already hold the Todo's sub-tasks. */

/** One Todo's own tree: the single read and cache entry behind both ways of asking below. */
const treeQuery = (id: string) => ({
  queryKey: ["work-item-tree", id],
  queryFn: () => api.getWorkItemTree(id),
  staleTime: 10_000,
})

/** legalTargets() needs the sub-task counts or it offers a Done the gateway will refuse. Asked for only while it is needed, and
 *  a failed read is reported rather than counted as zero — defaulting to zero would enable a close the gateway is about to refuse
 *  and blame the write for a read that never landed. */
export function useCloseGate(id: string | undefined, active: boolean) {
  const tree = useQuery({ ...treeQuery(id ?? ""), enabled: !!id && active })
  // The whole subtree is in hand here, so the cascade row can name what it closes rather than counting only the children one level
  // down. Memoized because a picker's content callback takes the counts as a dependency.
  const counts = useMemo(() => closeGateCounts(tree.data?.tree.root), [tree.data])
  return { counts, pending: tree.isPending, failed: tree.isError }
}

/** The close gate for one card's move menu. A surface that already holds the card's tree passes its counts as `held`; otherwise
 *  the Todo's own tree is read, and `counts` stays absent until it has been, so nothing reads as "no open sub-tasks" unread. */
export function useCardCloseGate(id: string, held: CloseGateCounts | undefined): { counts: CloseGateCounts | undefined; failed: boolean } {
  const read = useCloseGate(id, !held)
  if (held) return { counts: held, failed: false }
  return { counts: read.pending || read.failed ? undefined : read.counts, failed: read.failed }
}

/** The same read on demand, for a gesture that cannot wait on a hook (a card being lifted). */
export function useReadCloseGate(): (id: string) => Promise<CloseGateCounts> {
  const client = useQueryClient()
  return useCallback(async (id) => closeGateCounts((await client.fetchQuery(treeQuery(id))).tree.root), [client])
}

/** What a status picker shows in place of its rows until the gate has been read: they wait for the counts rather than offering a
 *  Done that may not be legal. */
export function CloseGateNote({ failed }: { failed: boolean }) {
  return (
    <PickerNote>
      {failed
        ? "This Todo's sub-Todos could not be read, so its moves cannot be checked against the close gate. Close the picker to try again, or open the Todo full to move it."
        : "Checking sub-Todos…"}
    </PickerNote>
  )
}
