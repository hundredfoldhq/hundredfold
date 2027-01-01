/* The Review tab's reads and its one write. Nothing tells the page that a suggestion was raised, on purpose, so the list
 * is read when the tab is opened, when the window is returned to, and after a decision. */
import { useEffect, useMemo } from "react"
import { useMutationState, useQuery, useQueryClient, type InfiniteData, type QueryClient } from "@tanstack/react-query"
import { memoryApi, MemoryApiError, type MemoryReviewWire, type SuggestionCounts, type SuggestionKind } from "@/lib/memory-api"
import { recorded, refreshMemory, refused, REPEATS } from "@/lib/memory-refresh"
import { reviewCountsKey, useOnReturn } from "../review-counts"
import { EVERY_TIME, MEMORY_KEY, useCursorPages } from "../use-memory"
import { PAGE_SIZE } from "../filters"
import { readReview, writeReview, type Ask, type Miss } from "./state"
import { leavingPrivate, type Plan } from "./words"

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

/** A read that failed is made again on return, unless it was refused. One that answered stands. */
const unread = ({ state }: { state: { data: unknown; error: unknown } }) => state.data === undefined && !recorded(state.error)

/**
 * The entry a duplicate repeats, to be shown beside it. Read once for each suggestion: an edit, a move or an archive of
 * it takes the suggestion with it, so only a change of who may read what asks again (lib/memory-refresh.ts). The next
 * suggestion about the same entry reads it afresh, since its row may arrive in the answer that drops this one.
 */
export function useOlder(suggestion: string, id: string | null) {
  const read = useQuery({
    queryKey: [...MEMORY_KEY, "older", id, suggestion], queryFn: () => memoryApi.entry(id!), enabled: id !== null,
    staleTime: Infinity, gcTime: 0, retry: REPEATS.retry, refetchOnWindowFocus: unread, refetchOnReconnect: unread,
  })
  useOnReturn(() => void read.refetch({ cancelRefetch: false }), read.isError && !recorded(read.error))
  return read
}

const decideKey = (viewer: string) => [...MEMORY_KEY, "decide", viewer]

/** Takes the decided rows out of every list already read, rather than leaving them up until the next answer. */
function drop(client: QueryClient, ids: ReadonlySet<string>): void {
  const without = (page: MemoryReviewWire): MemoryReviewWire => ({ ...page, suggestions: page.suggestions.filter((row) => !ids.has(row.id)) })
  client.setQueriesData<InfiniteData<MemoryReviewWire>>({ queryKey: [...MEMORY_KEY, "review"] }, (data) => data && { ...data, pages: data.pages.map(without) })
}

/** What was decided, the list as it stood then, and the opening of the tab that asked. */
export type Sent = Plan & { listed: readonly string[]; by: symbol }

async function succeeded(client: QueryClient, viewer: string, made: Sent, results: Results): Promise<void> {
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

/** Why nothing was sent, or nothing put as a question, in the words to say it. */
class Unsent extends Error {}

const UNCHECKED = "Nothing was decided: what would move could not be checked. Try again."
const ALL_LOST = "Nothing was decided: none of this is in a store you can still read."

/** Refusals that come before any decision. The rest can arrive with some of them made: they are applied in batches. */
const BEFORE_ANY = new Set(["bad_request", "too_long"])

function failedWords(error: unknown): string {
  if (error instanceof Unsent) return error.message
  if (error instanceof MemoryApiError && BEFORE_ANY.has(error.code ?? "")) return `Nothing was decided. ${error.message}`
  return "The gateway did not answer for all of this, so some of it may not have been done. Look at the list before trying again."
}

/**
 * The plan as the stores stand now: what is in a private one is marked so, whatever it was when the list was read, and
 * what is in one the viewer has lost since is left out, to be neither quoted nor sent, and counted as skipped.
 */
async function asNow(made: Sent): Promise<Sent> {
  const listed = new Map((await memoryApi.stores()).map((store) => [store.id, store]))
  const kept = made.sent.flatMap((row, at) => {
    const store = listed.get(row.entry.store)
    if (!store) return []
    return [{ row: store.private ? { ...row, entry: { ...row.entry, private: true } } : row, decision: made.decisions[at]! }]
  })
  const skipped = { ...made.skipped, lost: made.skipped.lost + made.sent.length - kept.length }
  return { ...made, skipped, sent: kept.map((each) => each.row), decisions: kept.map((each) => each.decision) }
}

type Results = readonly { id: string; ok: boolean; code?: string }[]
type Answer = { made: Sent; results: Results } | { ask: Ask }

/** The question to put where the gateway wants a yes. Nothing was done, rejections included. */
async function question(sending: Sent, refusal: MemoryApiError, changed: boolean): Promise<Ask> {
  // Where the stores cannot be read now, the yes reads them.
  const asked = await asNow(sending).catch(() => sending)
  // All that would have moved is in a store lost meanwhile, so there is nothing to put a question about.
  const lost = asked.skipped.lost > sending.skipped.lost
  if (lost && leavingPrivate(asked).length === 0) throw new Unsent(asked.decisions.length > 0 ? UNCHECKED : ALL_LOST)
  return { ...asked, readers: refusal.readers ?? [], otherReaders: refusal.otherReaders ?? 0, changed }
}

/** Nothing is left to send: all of it was skipped, or some of it is in stores lost since it was chosen. */
function nothingSent(made: Sent): Answer {
  if (made.skipped.lost > 0) throw new Unsent(ALL_LOST)
  return { made, results: [] }
}

/**
 * Sends the decisions, or answers with the question to be put first. `yes` is a question that was answered yes: it covers
 * what it quoted and nothing else, so where more would now leave a private store they are sent unconfirmed again.
 */
async function carryOut(made: Sent, yes: boolean): Promise<Answer> {
  let sending = made
  let confirm: true | undefined
  if (yes) {
    sending = await asNow(made).catch(() => { throw new Unsent(UNCHECKED) })
    const quoted = new Set(leavingPrivate(made).map(({ row }) => row.id))
    if (leavingPrivate(sending).every(({ row }) => quoted.has(row.id))) confirm = true
  }
  if (sending.decisions.length === 0) return nothingSent(sending)
  try {
    return { made: sending, results: (await memoryApi.decide(sending.decisions, confirm)).results }
  } catch (error) {
    if (!(error instanceof MemoryApiError) || error.code !== "confirm_move") throw error
    return { ask: await question(sending, error, yes) }
  }
}

function failed(client: QueryClient, viewer: string, made: Sent, error: unknown): void {
  writeReview(viewer, {
    ask: null,
    result: { verb: made.verb, done: 0, missed: 0, skipped: made.skipped, failed: failedWords(error) },
  })
  refreshMemory(client)
}

interface Sending {
  made: Sent
  /** The question this answers yes to. */
  yes: boolean
}

/** True once the decisions are answered, false when what came of them is a question or a failure. Null while one is on its way. */
function send(client: QueryClient, viewer: string, { made, yes }: Sending): Promise<boolean> | null {
  const mutationKey = decideKey(viewer)
  if (client.isMutating({ mutationKey, exact: true }) > 0) return null
  const mutation = client.getMutationCache().build<Answer, unknown, Sent, unknown>(client, {
    mutationKey,
    mutationFn: () => carryOut(made, yes),
    onSuccess: async (answer) => {
      if ("ask" in answer) return writeReview(viewer, { result: null, ask: answer.ask })
      await succeeded(client, viewer, answer.made, answer.results)
    },
    onError: (error) => failed(client, viewer, made, error),
  })
  return mutation.execute(made).then((answer) => !("ask" in answer), () => false)
}

export function useDecide(viewer: string) {
  const client = useQueryClient()
  const pending = useMutationState({ filters: { mutationKey: decideKey(viewer), exact: true, status: "pending" }, select: () => true }).length > 0
  return { pending, send: (made: Sent, yes = false) => send(client, viewer, { made, yes }) }
}
