/* How many suggestions wait, for the Review tab's label. It is read with the page, so it is kept apart from the tab,
 * which is loaded only when it is opened. */
import { useEffect, useRef } from "react"
import { useQuery } from "@tanstack/react-query"
import { memoryApi, type SuggestionCounts, type SuggestionKind } from "@/lib/memory-api"
import { refused } from "@/lib/memory-refresh"
import { EVERY_TIME, MEMORY_KEY } from "./use-memory"

export const SUGGESTION_KINDS: readonly SuggestionKind[] = ["move", "personal", "duplicate"]

export const reviewCountsKey = (store: string | null) => [...MEMORY_KEY, "review-counts", store]

/** Reads again when the window is returned to. The query library only sees a tab being shown, not a window taking focus. */
export function useOnReturn(read: () => void, on: boolean): void {
  const latest = useRef(read)
  latest.current = read
  useEffect(() => {
    if (!on) return
    const again = () => latest.current()
    window.addEventListener("focus", again)
    return () => window.removeEventListener("focus", again)
  }, [on])
}

/** `enabled` is false for a store the viewer is not known to read: asking would be recorded as a refused request. */
export function useReviewCount(store: string | null, enabled: boolean): number {
  const read = useQuery({
    queryKey: reviewCountsKey(store),
    queryFn: async (): Promise<SuggestionCounts> => (await memoryApi.review(new URLSearchParams({ limit: "1", ...(store ? { store } : {}) }))).counts,
    enabled,
    ...EVERY_TIME,
  })
  useOnReturn(() => void read.refetch({ cancelRefetch: false }), enabled && !refused(read.error))
  if (!enabled || refused(read.error) || !read.data) return 0
  return SUGGESTION_KINDS.reduce((sum, kind) => sum + read.data[kind], 0)
}
