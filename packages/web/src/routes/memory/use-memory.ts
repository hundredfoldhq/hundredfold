/* The page's reads. Every key starts with `memory`, which is what a live update and a reconnect invalidate
 * (hooks/use-query-invalidation.ts). */
import { useMemo, useRef, useState } from "react"
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query"
import { ApiError } from "@/lib/api"
import { memoryApi, type MemoryEntryWire, type MemoryListWire, type MemoryWho } from "@/lib/memory-api"
import { reread } from "@/lib/memory-refresh"
import { listQuery, MAX_FOUND, PAGE_SIZE, searchText, type MemoryFilters } from "./filters"

export const MEMORY_KEY = ["memory"] as const

/** A return to the page reads it again: what agents remember changes while nobody is looking. */
const FRESH = { staleTime: 10_000, refetchOnMount: true } as const

/**
 * Why there is nothing to show, for as long as that is so. The library forgets it while the read is tried again, which
 * would take the "Try again" that asked, and the focus on it, off the page.
 */
function useStanding(read: { data: unknown; error: unknown }, key: string): unknown {
  const standing = useRef<{ key: string; error: unknown } | null>(null)
  if (read.data !== undefined) standing.current = null
  else if (read.error) standing.current = { key, error: read.error }
  return read.error ?? (standing.current?.key === key ? standing.current.error : null)
}

export function useMemoryStores() {
  const read = useQuery({ queryKey: [...MEMORY_KEY, "stores"], queryFn: memoryApi.stores, ...FRESH })
  const failed = useStanding(read, "stores") !== null
  return {
    stores: read.data ?? [],
    unread: read.data ? null : failed ? "failed" as const : "loading" as const,
    retrying: read.isFetching,
    retry: () => void read.refetch(),
  }
}

export interface MemoryList {
  entries: MemoryEntryWire[]
  /** A list's true count. A search has none to show, so it is null. */
  total: number | null
  degraded: boolean
  searching: boolean
  isPending: boolean
  error: unknown
  /** It is being read, for the first time or again. */
  retrying: boolean
  hasMore: boolean
  loadingMore: boolean
  /** The next ones were asked for and did not come. The rows already here stay. */
  moreFailed: boolean
  loadMore: () => void
  retry: () => void
}

/** Asking for more under what is shown now: on its way, or failed and to be asked for again. */
function useMore(key: string, ask: () => Promise<unknown>) {
  // Kept here: the list is read again after a write, which forgets that its next page failed.
  const [more, setMore] = useState<{ key: string; failed: boolean } | null>(null)
  const mine = more?.key === key ? more : null
  const settle = (next: typeof more) => setMore((now) => (now?.key === key ? next : now))
  return {
    loadingMore: mine?.failed === false,
    moreFailed: mine?.failed === true,
    loadMore: () => {
      setMore({ key, failed: false })
      void ask().then(() => settle(null), () => settle({ key, failed: true }))
    },
  }
}

function usePagedList(filters: MemoryFilters, key: string, enabled: boolean): MemoryList {
  const client = useQueryClient()
  const queryKey = [...MEMORY_KEY, "list", key]
  const pages = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam }) => memoryApi.list(listQuery(filters, { limit: PAGE_SIZE, cursor: pageParam, now: new Date() })),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled,
    ...FRESH,
  })
  const entries = useMemo(() => pages.data?.pages.flatMap((page) => page.entries) ?? [], [pages.data])
  const more = useMore(key, () => {
    const query = client.getQueryCache().find({ queryKey, exact: true })
    const cut = !!query && query.state.fetchStatus !== "idle"
    const next = pages.fetchNextPage({ throwOnError: true })
    // Asking for the next page drops a read that was on its way, and with it whatever that read was for.
    if (cut) reread(client, query)
    return next
  })
  return {
    entries, total: pages.data?.pages.at(-1)?.total ?? null, degraded: false, searching: false, isPending: pages.isPending,
    error: useStanding(pages, key), retrying: pages.isFetching, hasMore: pages.hasNextPage, ...more,
    retry: () => void pages.refetch(),
  }
}

function useSearchedList(filters: MemoryFilters, key: string, enabled: boolean): MemoryList {
  const client = useQueryClient()
  // How far this search reaches: a new one starts short again. It moves on once the longer answer is in, so the rows on
  // screen stay the ones that are kept up to date.
  const [reach, setReach] = useState({ key, limit: PAGE_SIZE })
  const limit = reach.key === key ? reach.limit : PAGE_SIZE
  const upTo = (most: number) => ({
    queryKey: [...MEMORY_KEY, "search", key, most],
    queryFn: () => memoryApi.list(listQuery(filters, { limit: most, now: new Date() })),
    ...FRESH,
  })
  const search = useQuery({ ...upTo(limit), enabled })
  const shown = useRef(key)
  shown.current = key
  const more = useMore(key, async () => {
    const further = Math.min(limit + PAGE_SIZE, MAX_FOUND)
    await client.fetchQuery(upTo(further))
    if (shown.current === key) setReach({ key, limit: further })
  })
  const { data } = search
  return {
    entries: data?.entries ?? [], total: null, degraded: data?.degraded ?? false, searching: true, isPending: search.isPending,
    error: useStanding(search, key), retrying: search.isFetching, hasMore: canReach(data, limit), ...more,
    retry: () => void search.refetch(),
  }
}

/** Whether asking for more would bring more. */
const canReach = (data: MemoryListWire | undefined, limit: number): boolean => !!data && limit < MAX_FOUND && data.total > data.entries.length

const refused = (error: unknown): boolean => error instanceof ApiError && (error.status === 403 || error.status === 404)

/** The entries these filters name: pages of a list by cursor, or a search that reaches further by asking for more. */
export function useMemoryList(filters: MemoryFilters): MemoryList {
  const searching = searchText(filters) !== ""
  const key = JSON.stringify(filters)
  const paged = usePagedList(filters, key, !searching)
  const searched = useSearchedList(filters, key, searching)
  const list = searching ? searched : paged
  // Rows outlive a gateway that does not answer, but not the right to read them.
  return refused(list.error) ? { ...list, entries: [], total: null, hasMore: false } : list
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
