/* The page's reads. Every key starts with `memory`, which is what a live update and a reconnect invalidate
 * (hooks/use-query-invalidation.ts). */
import { useMemo, useState } from "react"
import { useInfiniteQuery, useQuery } from "@tanstack/react-query"
import { memoryApi, type MemoryEntryWire, type MemoryWho } from "@/lib/memory-api"
import { listQuery, MAX_FOUND, PAGE_SIZE, searchText, type MemoryFilters } from "./filters"

export const MEMORY_KEY = ["memory"] as const

/** A return to the page reads it again: what agents remember changes while nobody is looking. */
const FRESH = { staleTime: 10_000, refetchOnMount: true } as const

export function useMemoryStores() {
  return useQuery({ queryKey: [...MEMORY_KEY, "stores"], queryFn: memoryApi.stores, ...FRESH })
}

export interface MemoryList {
  entries: MemoryEntryWire[]
  /** A list's true count. A search has none to show, so it is null. */
  total: number | null
  degraded: boolean
  searching: boolean
  isPending: boolean
  error: unknown
  hasMore: boolean
  loadingMore: boolean
  loadMore: () => void
  retry: () => void
}

function useListPages(filters: MemoryFilters, key: string, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: [...MEMORY_KEY, "list", key],
    queryFn: ({ pageParam }) => memoryApi.list(listQuery(filters, { limit: PAGE_SIZE, cursor: pageParam, now: new Date() })),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled,
    ...FRESH,
  })
}

function useSearch(filters: MemoryFilters, key: string, limit: number, enabled: boolean) {
  return useQuery({
    queryKey: [...MEMORY_KEY, "search", key, limit],
    queryFn: () => memoryApi.list(listQuery(filters, { limit, now: new Date() })),
    // A longer answer to the same search replaces the shorter one without the list going blank meanwhile.
    placeholderData: (previous, query) => (query?.queryKey[2] === key ? previous : undefined),
    enabled,
    ...FRESH,
  })
}

function searchedList(search: ReturnType<typeof useSearch>, limit: number, reachFurther: () => void): MemoryList {
  const entries = search.data?.entries ?? []
  return {
    entries, total: null, degraded: search.data?.degraded === true, searching: true, isPending: search.isPending,
    error: search.error, hasMore: !!search.data && limit < MAX_FOUND && search.data.total > entries.length,
    loadingMore: search.isPlaceholderData, loadMore: reachFurther, retry: () => void search.refetch(),
  }
}

function pagedList(pages: ReturnType<typeof useListPages>, entries: MemoryEntryWire[]): MemoryList {
  return {
    entries, total: pages.data?.pages.at(-1)?.total ?? null, degraded: false, searching: false, isPending: pages.isPending,
    error: pages.error, hasMore: pages.hasNextPage, loadingMore: pages.isFetchingNextPage,
    loadMore: () => void pages.fetchNextPage(), retry: () => void pages.refetch(),
  }
}

/** The entries these filters name: pages of a list by cursor, or a search that reaches further by asking for more. */
export function useMemoryList(filters: MemoryFilters): MemoryList {
  const searching = searchText(filters) !== ""
  const key = JSON.stringify(filters)
  const [reach, setReach] = useState({ key, limit: PAGE_SIZE })
  const limit = reach.key === key ? reach.limit : PAGE_SIZE
  const pages = useListPages(filters, key, !searching)
  const search = useSearch(filters, key, limit, searching)
  const listed = useMemo(() => pages.data?.pages.flatMap((page) => page.entries) ?? [], [pages.data])
  if (searching) return searchedList(search, limit, () => setReach({ key, limit: Math.min(limit + PAGE_SIZE, MAX_FOUND) }))
  return pagedList(pages, listed)
}

/**
 * The writers on the entries loaded so far, by id. The API has no list of them, and a filter by one leaves only theirs
 * loaded, so what has been seen is kept for as long as the page is up. "A member" is nobody in particular.
 */
export function useSeenWriters(entries: readonly MemoryEntryWire[]): ReadonlyMap<string, MemoryWho> {
  const [seen] = useState(() => new Map<string, MemoryWho>())
  for (const { writer } of entries) if (writer.id !== null && writer.id !== "member") seen.set(writer.id, writer)
  return seen
}

/** Why the search server cannot be used, for the operator. Asked again while it cannot, so the notice goes when it can. */
export function useMemoryStatus(enabled: boolean) {
  return useQuery({
    queryKey: [...MEMORY_KEY, "status"],
    queryFn: memoryApi.status,
    enabled,
    ...FRESH,
    refetchInterval: (query) => (query.state.data && query.state.data.backend.state !== "ok" ? 30_000 : false),
  })
}
