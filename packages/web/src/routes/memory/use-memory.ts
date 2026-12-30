/* The page's reads. Every key starts with `memory`, which is what a live update and a reconnect invalidate
 * (hooks/use-query-invalidation.ts). */
import { useMemo, useRef, useState } from "react"
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query"
import { memoryApi, type MemoryEntryWire, type MemoryListWire, type MemoryWho } from "@/lib/memory-api"
import { recorded, refused, REPEATS, reread } from "@/lib/memory-refresh"
import { isMasked } from "./labels"
import { listQuery, MAX_FOUND, PAGE_SIZE, searchText, type MemoryFilters, type MemoryState } from "./filters"

export const MEMORY_KEY = ["memory"] as const

/** A return to the page reads it again: what agents remember changes while nobody is looking. A refusal that was
 *  recorded is not repeated (lib/memory-refresh.ts). */
export const FRESH = { staleTime: 10_000, refetchOnMount: true, ...REPEATS } as const

/** For what nothing tells the page about: read on every opening and return, unless the gateway has said no. */
export const EVERY_TIME = {
  staleTime: 0,
  refetchOnMount: (query: Parameters<typeof REPEATS.refetchOnWindowFocus>[0]) => (REPEATS.refetchOnWindowFocus(query) ? "always" as const : false),
  refetchOnWindowFocus: (query: Parameters<typeof REPEATS.refetchOnWindowFocus>[0]) => (REPEATS.refetchOnWindowFocus(query) ? "always" as const : false),
}

/**
 * Why there is nothing to show, for as long as that is so. The library forgets it while the read is tried again, which
 * would take the "Try again" that asked, and the focus on it, off the page.
 */
export function useStanding(read: { data: unknown; error: unknown }, key: string): unknown {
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
    /** The latest read to be answered was answered with the stores. A list kept from an earlier one is not that. */
    answered: read.isSuccess,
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
export function useMore(key: string, ask: () => Promise<unknown>) {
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

interface Asked {
  filters: MemoryFilters
  state: MemoryState
  /** The two of them, as one word to file a read under. */
  key: string
}

/** Pages of a list by cursor, as the entries and Activity are read. */
export function useCursorPages<Page extends { nextCursor: string | null }>({ name, key, read, enabled, fresh }: {
  name: "list" | "activity" | "review"
  key: string
  read: (cursor: string | undefined) => Promise<Page>
  enabled: boolean
  /** Where a section reads again more often than the rest. */
  fresh?: typeof EVERY_TIME
}) {
  const client = useQueryClient()
  const queryKey = [...MEMORY_KEY, name, key]
  const pages = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam }) => read(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page: Page) => page.nextCursor ?? undefined,
    enabled,
    ...FRESH,
    ...fresh,
  })
  const more = useMore(key, () => {
    const query = client.getQueryCache().find({ queryKey, exact: true })
    const cut = !!query && query.state.fetchStatus !== "idle"
    const next = pages.fetchNextPage({ throwOnError: true })
    // Asking for the next page drops a read that was on its way, and with it whatever that read was for.
    if (cut) reread(client, query)
    return next
  })
  return {
    pages: pages.data?.pages, isPending: pages.isPending, error: useStanding(pages, key), retrying: pages.isFetching,
    hasMore: pages.hasNextPage, ...more, retry: () => void pages.refetch(),
  }
}

function usePagedList({ filters, state, key }: Asked, enabled: boolean): MemoryList {
  const { pages, ...list } = useCursorPages({
    name: "list", key, enabled,
    read: (cursor) => memoryApi.list(listQuery(filters, { limit: PAGE_SIZE, cursor, now: new Date(), state })),
  })
  const entries = useMemo(() => pages?.flatMap((page) => page.entries) ?? [], [pages])
  return { ...list, entries, total: pages?.at(-1)?.total ?? null, degraded: false, searching: false }
}

function useSearchedList({ filters, state, key }: Asked, enabled: boolean): MemoryList {
  const client = useQueryClient()
  // How far this search reaches: a new one starts short again. It moves on once the longer answer is in, so the rows on
  // screen stay the ones that are kept up to date.
  const [reach, setReach] = useState({ key, limit: PAGE_SIZE })
  const limit = reach.key === key ? reach.limit : PAGE_SIZE
  const upTo = (most: number) => ({
    queryKey: [...MEMORY_KEY, "search", key, most],
    queryFn: () => memoryApi.list(listQuery(filters, { limit: most, now: new Date(), state })),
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

/** The entries these filters name: pages of a list by cursor, or a search that reaches further by asking for more. */
export function useMemoryList(filters: MemoryFilters, state: MemoryState = "live", enabled = true): MemoryList {
  const searching = searchText(filters) !== ""
  const asked: Asked = { filters, state, key: JSON.stringify([state, filters]) }
  const paged = usePagedList(asked, enabled && !searching)
  const searched = useSearchedList(asked, enabled && searching)
  const list = searching ? searched : paged
  // Rows outlive a gateway that does not answer, but not the right to read them.
  return refused(list.error) ? { ...list, entries: [], total: null, hasMore: false } : list
}

/**
 * The writers on the entries loaded so far, by id. The API has no list of them, and a filter by one leaves only theirs
 * loaded, so what has been seen is kept for as long as the page is up. Someone the viewer is not told of is nobody in
 * particular.
 */
export function useSeenWriters(entries: readonly MemoryEntryWire[]): ReadonlyMap<string, MemoryWho> {
  const [seen] = useState(() => new Map<string, MemoryWho>())
  for (const { writer } of entries) if (writer.id !== null && !isMasked(writer.id)) seen.set(writer.id, writer)
  return seen
}

/** Why the search server cannot be used, for the operator. Asked again while it cannot, so the notice goes when it can. */
export function useMemoryStatus(enabled: boolean) {
  return useQuery({
    queryKey: [...MEMORY_KEY, "status"],
    queryFn: memoryApi.status,
    enabled,
    ...FRESH,
    refetchInterval: (query) => (!recorded(query.state.error) && query.state.data && query.state.data.backend.state !== "ok" ? 30_000 : false),
  })
}
