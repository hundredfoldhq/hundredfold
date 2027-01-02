import { useQuery } from '@tanstack/react-query'
import { queryKeys } from '@/lib/query-keys'
import { api } from '@/lib/api'

/** `enabled` is false where the roster is not the reader's to ask for: a board member's app. */
export function useOrg(enabled = true) {
  return useQuery({
    queryKey: queryKeys.org.all,
    queryFn: () => api.getOrg(),
    enabled,
  })
}
