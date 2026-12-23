import { useMemo } from "react"
import { useQuery } from "@tanstack/react-query"
import { api } from "@/lib/api"
import { closeGateCounts } from "@/lib/legal-targets"
import { PickerNote } from "./picker-shell"

/* The close gate's pre-check, for a status picker on a surface that does not already hold the Todo's sub-tasks. */

/** legalTargets() needs the sub-task counts or it offers a Done the gateway will refuse. Asked for only while it is needed, and
 *  a failed read is reported rather than counted as zero — defaulting to zero would enable a close the gateway is about to refuse
 *  and blame the write for a read that never landed. */
export function useCloseGate(id: string | undefined, active: boolean) {
  const tree = useQuery({
    queryKey: ["work-item-tree", id ?? ""],
    queryFn: () => api.getWorkItemTree(id!),
    enabled: !!id && active,
    staleTime: 10_000,
  })
  // The whole subtree is in hand here, so the cascade row can name what it closes rather than counting only the children one level
  // down. Memoized because a picker's content callback takes the counts as a dependency.
  const counts = useMemo(() => closeGateCounts(tree.data?.tree.root), [tree.data])
  return { counts, pending: tree.isPending, failed: tree.isError }
}

/** What a status picker shows in place of its rows until the gate has been read: they wait for the counts rather than offering a
 *  Done that may not be legal. */
export function CloseGateNote({ failed }: { failed: boolean }) {
  return (
    <PickerNote>
      {failed
        ? "This Todo's sub-tasks could not be read, so its moves cannot be checked against the close gate. Close the picker to try again, or open the Todo full to move it."
        : "Checking sub-tasks…"}
    </PickerNote>
  )
}
