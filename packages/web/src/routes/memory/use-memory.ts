/* The page's reads. Every key starts with `memory`, which is what a live update and a reconnect invalidate
 * (hooks/use-query-invalidation.ts). */
import { useMemo, useRef, useState } from "react"
import { useInfiniteQuery, useQuery } from "@tanstack/react-query"
import { memoryApi, type MemoryEntryWire, type MemoryListWire, type MemoryWho } from "@/lib/memory-api"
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
  /** The next ones were asked for and did not come. The rows already here stay. */
  moreFailed: boolean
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

/** The last answer to this search, so that a longer one that fails does not take the rows with it. */
function useLastAnswer(search: ReturnType<typeof useSearch>, key: string): MemoryListWire | undefined {
  const last = useRef<{ key: string; data: MemoryListWire } | null>(null)
  if (search.data && !search.isPlaceholderData) last.current = { key, data: search.data }
  return search.data ?? (last.current?.key === key ? last.current.data : undefined)
}

/** How far this search has been asked to reach: a new one starts short again. */
function useReach(key: string): [number, () => void] {
  const [reach, setReach] = useState({ key, limit: PAGE_SIZE })
  const limit = reach.key === key ? reach.limit : PAGE_SIZE
  return [limit, () => setReach({ key, limit: Math.min(limit + PAGE_SIZE, MAX_FOUND) })]
}

/** What a search answered, and whether a longer answer to it is on its way or has failed. */
function searchAnswer(search: ReturnType<typeof useSearch>, data: MemoryListWire | undefined) {
  if (!data) return { entries: [], degraded: false, short: false, moreFailed: false, isPending: search.isPending }
  // The rows on screen are from a shorter reach than the one asked for.
  const short = search.data === undefined || search.isPlaceholderData
  return { entries: data.entries, degraded: data.degraded, short, moreFailed: short && !!search.error, isPending: false }
}

function useSearchedList(filters: MemoryFilters, key: string, searching: boolean): MemoryList {
  const [limit, reachFurther] = useReach(key)
  const search = useSearch(filters, key, limit, searching)
  const data = useLastAnswer(search, key)
  const { entries, degraded, short, moreFailed, isPending } = searchAnswer(search, data)
  const retry = () => void search.refetch()
  return {
    entries, total: null, degraded, searching: true, isPending, error: search.error, moreFailed, retry,
    hasMore: moreFailed || canReach(data, limit), loadingMore: short && search.isFetching,
    loadMore: moreFailed ? retry : reachFurther,
  }
}

/** Whether asking for more would bring more. */
const canReach = (data: MemoryListWire | undefined, limit: number): boolean => !!data && limit < MAX_FOUND && data.total > data.entries.length

function usePagedList(filters: MemoryFilters, key: string, enabled: boolean): MemoryList {
  const pages = useListPages(filters, key, enabled)
  // Kept here: the list is read again after a write, which forgets that its next page failed.
  const [failed, setFailed] = useState<string | null>(null)
  const entries = useMemo(() => pages.data?.pages.flatMap((page) => page.entries) ?? [], [pages.data])
  return {
    entries, total: pages.data?.pages.at(-1)?.total ?? null, degraded: false, searching: false, isPending: pages.isPending,
    error: pages.error, hasMore: pages.hasNextPage, loadingMore: pages.isFetchingNextPage, moreFailed: failed === key,
    loadMore: () => {
      setFailed(null)
      void pages.fetchNextPage({ throwOnError: true }).catch(() => setFailed(key))
    },
    retry: () => void pages.refetch(),
  }
}

/** The entries these filters name: pages of a list by cursor, or a search that reaches further by asking for more. */
export function useMemoryList(filters: MemoryFilters): MemoryList {
  const searching = searchText(filters) !== ""
  const key = JSON.stringify(filters)
  const paged = usePagedList(filters, key, !searching)
  const searched = useSearchedList(filters, key, searching)
  return searching ? searched : paged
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
