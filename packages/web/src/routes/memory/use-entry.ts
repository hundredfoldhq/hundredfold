/* One entry with its history and what the viewer may do to it. */
import { useQuery } from "@tanstack/react-query"
import { memoryApi } from "@/lib/memory-api"
import { entryKey } from "./entry-actions"
import { FRESH, refused, useStanding } from "./use-memory"

/** `leaving`: it is being deleted, or has been. Asking for it then would be recorded as a refused request. */
export function useEntry(id: string, leaving: boolean) {
  const read = useQuery({
    queryKey: entryKey(id),
    queryFn: () => memoryApi.entry(id),
    enabled: !leaving,
    retry: (failures, error) => !refused(error) && failures < 1,
    ...FRESH,
  })
  const error = useStanding(read, id)
  // The details outlive a gateway that does not answer, but not the right to read them.
  const gone = refused(error)
  return {
    data: gone ? undefined : read.data,
    gone,
    failed: !gone && !read.data && error !== null,
    retrying: read.isFetching,
    retry: () => void read.refetch(),
  }
}
