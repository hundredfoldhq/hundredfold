/* The Review tab's reads and its one write. Nothing tells the page that a suggestion was raised, on purpose, so the list
 * is read when the tab is opened, when the window is returned to, and after a decision. */
import { useEffect, useMemo } from "react"
import { useMutationState, useQuery, useQueryClient, type InfiniteData, type QueryClient } from "@tanstack/react-query"
import { memoryApi, MemoryApiError, type MemoryReviewWire, type SuggestionCounts, type SuggestionKind } from "@/lib/memory-api"
import { refreshMemory, refused } from "@/lib/memory-refresh"
import { reviewCountsKey, useOnReturn } from "../review-counts"
import { EVERY_TIME, MEMORY_KEY, useCursorPages } from "../use-memory"
import { PAGE_SIZE } from "../filters"
import { readReview, writeReview, type Miss } from "./state"
import type { Plan } from "./words"

const NO_COUNTS: SuggestionCounts = { move: 0, personal: 0, duplicate: 0 }

function listQuery(store: string | null, kind: SuggestionKind | null, cursor: string | undefined): URLSearchParams {
  const query = new URLSearchParams({ limit: String(PAGE_SIZE) })
  if (store) query.set("store", store)
  if (kind) query.set("kind", kind)
  if (cursor) query.set("cursor", cursor)
  return query
}

export function useReviewList(store: string | null, kind: SuggestionKind | null) {
  const client = useQueryClient()
  const key = JSON.stringify([store, kind])
  const { pages, ...list } = useCursorPages({
    name: "review", key, enabled: true, fresh: EVERY_TIME,
    read: (cursor) => memoryApi.review(listQuery(store, kind, cursor)),
  })
  const gone = refused(list.error)
  const rows = useMemo(() => (gone ? [] : pages?.flatMap((page) => page.suggestions) ?? []), [pages, gone])
  const counts = gone ? NO_COUNTS : pages?.[0]?.counts
  // The tab's own count says what the list just read says.
  useEffect(() => {
    if (counts) client.setQueryData(reviewCountsKey(store), counts)
  }, [client, store, counts])
  // A read on its way is joined, not cancelled: it may be the next page.
  useOnReturn(() => void client.refetchQueries({ queryKey: [...MEMORY_KEY, "review", key], exact: true }, { cancelRefetch: false }), !gone)
  // A kind narrows the list and not the counts, so those last read for the store stand until this list is in.
  const shown = counts ?? client.getQueryData<SuggestionCounts>(reviewCountsKey(store)) ?? NO_COUNTS
  return { ...list, rows, counts: shown, hasMore: !gone && list.hasMore }
}

/** The entry a duplicate repeats, to be shown beside it. */
export function useOlder(id: string | null) {
  return useQuery({ queryKey: [...MEMORY_KEY, "older", id], queryFn: () => memoryApi.entry(id!), enabled: id !== null, ...EVERY_TIME })
}

const decideKey = (viewer: string) => [...MEMORY_KEY, "decide", viewer]

/** Takes the decided rows out of every list already read, rather than leaving them up until the next answer. */
function drop(client: QueryClient, ids: ReadonlySet<string>): void {
  const without = (page: MemoryReviewWire): MemoryReviewWire => ({ ...page, suggestions: page.suggestions.filter((row) => !ids.has(row.id)) })
  client.setQueriesData<InfiniteData<MemoryReviewWire>>({ queryKey: [...MEMORY_KEY, "review"] }, (data) => data && { ...data, pages: data.pages.map(without) })
}

/** What was decided, and the list as it stood then. */
export type Sent = Plan & { listed: readonly string[] }

async function succeeded(client: QueryClient, viewer: string, made: Sent, results: readonly { id: string; ok: boolean; code?: string }[]): Promise<void> {
  const answered = new Map(results.map((result) => [result.id, result]))
  const misses: Miss[] = []
  const gone = new Set<string>()
  for (const suggestion of made.sent) {
    const result = answered.get(suggestion.id)
    if (result?.ok) gone.add(suggestion.id)
    else misses.push({ suggestion, verb: made.verb, code: result?.code ?? "", above: made.listed.slice(0, made.listed.indexOf(suggestion.id)) })
  }
  // A stale one is no longer listed; its row is kept by the tab, to say so beside.
  for (const miss of misses) if (miss.code === "stale") gone.add(miss.suggestion.id)
  // A read still on its way may have been asked before the decision, and would put the rows back.
  await client.cancelQueries({ queryKey: [...MEMORY_KEY, "review"] })
  drop(client, gone)
  const tried = new Set(made.sent.map((row) => row.id))
  writeReview(viewer, {
    ask: null,
    result: { verb: made.verb, target: made.target, done: made.sent.length - misses.length, missed: misses.length, skipped: made.skipped },
    misses: [...misses, ...readReview(viewer).misses.filter((miss) => !tried.has(miss.suggestion.id))],
  })
  refreshMemory(client)
}

function failedWords(error: unknown): string {
  if (error instanceof MemoryApiError && error.status < 500) return `Nothing was decided. ${error.message}`
  return "The gateway did not answer, so this may not have been done. Look at the list before trying again."
}

function failed(client: QueryClient, viewer: string, made: Sent, error: unknown): void {
  // Nothing was done, rejections included: it is a question.
  if (error instanceof MemoryApiError && error.code === "confirm_move") {
    return writeReview(viewer, { result: null, ask: { ...made, readers: error.readers ?? [], otherReaders: error.otherReaders ?? 0 } })
  }
  writeReview(viewer, {
    ask: null,
    result: { verb: made.verb, done: 0, missed: 0, skipped: made.skipped, failed: failedWords(error) },
  })
  refreshMemory(client)
}

/** True once the decisions are answered, false when what came of them is a question or a failure. Null while one is on its way. */
function send(client: QueryClient, viewer: string, made: Sent, confirm?: true): Promise<boolean> | null {
  const mutationKey = decideKey(viewer)
  if (client.isMutating({ mutationKey, exact: true }) > 0) return null
  const mutation = client.getMutationCache().build<{ results: { id: string; ok: boolean; code?: string }[] }, unknown, Sent, unknown>(client, {
    mutationKey,
    // All skipped: there is nothing to ask.
    mutationFn: async () => (made.decisions.length === 0 ? { results: [] } : memoryApi.decide(made.decisions, confirm)),
    onSuccess: ({ results }) => succeeded(client, viewer, made, results),
    onError: (error) => failed(client, viewer, made, error),
  })
  return mutation.execute(made).then(() => true, () => false)
}

export function useDecide(viewer: string) {
  const client = useQueryClient()
  const pending = useMutationState({ filters: { mutationKey: decideKey(viewer), exact: true, status: "pending" }, select: () => true }).length > 0
  return { pending, send: (made: Sent, confirm?: true) => send(client, viewer, made, confirm) }
}
