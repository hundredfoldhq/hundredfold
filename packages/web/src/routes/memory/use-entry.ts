/* One entry with its history and what the viewer may do to it. */
import { useQuery } from "@tanstack/react-query"
import { memoryApi } from "@/lib/memory-api"
import { recorded, refused } from "@/lib/memory-refresh"
import { owedRead, placeEdit, settleFailedEdit } from "./edit-draft"
import { entryKey } from "./entry-actions"
import { FRESH, useStanding } from "./use-memory"

/** The entry, which also settles an edit whose save went unanswered (edit-draft.ts). Only a read that began after that
 *  save, the latest, can: an earlier one may show the entry as it was. */
async function readEntry(viewer: string, id: string) {
  const owed = owedRead(viewer, id)
  const detail = await memoryApi.entry(id)
  if (owed && owedRead(viewer, id) === owed) settleFailedEdit(viewer, id, detail.entry)
  placeEdit(viewer, id, detail.entry)
  return detail
}

/** `leaving`: it is being deleted, or has been. Asking for it then would be recorded as a refused request. */
export function useEntry(viewer: string, id: string, leaving: boolean) {
  const read = useQuery({
    queryKey: entryKey(id),
    queryFn: () => readEntry(viewer, id),
    enabled: !leaving,
    ...FRESH,
  })
  const error = useStanding(read, id)
  // The details outlive a gateway that does not answer, but not the right to read them.
  const gone = refused(error)
  return {
    data: gone ? undefined : read.data,
    gone,
    /** The gateway said so by a rule of memory's: a plain 404 is also what memory that is off answers. */
    ruledOut: gone && recorded(error),
    failed: !gone && !read.data && error !== null,
    retrying: read.isFetching,
    retry: () => void read.refetch(),
  }
}
