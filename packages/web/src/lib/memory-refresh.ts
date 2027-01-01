import type { Query, QueryClient } from "@tanstack/react-query"
import { ApiError } from "@/lib/api"

/** The gateway said no: the thing is not the viewer's to read, or is not there. */
export const refused = (error: unknown): boolean => error instanceof ApiError && (error.status === 403 || error.status === 404)

/** The refusals Activity records against the person. Memory that is off answers 404 too, with none of these. */
const RECORDED = new Set(["store_not_available", "not_found", "not_allowed"])
export const recorded = (error: unknown): boolean => error instanceof ApiError && RECORDED.has(error.code ?? "")

/**
 * Nothing repeats a read so refused by itself. An act of the person's does: "Try again", opening it again, other filters.
 * One on its way was such an act, and keeps the old error until it is answered.
 */
const mayRepeat = ({ state }: { state: { error: unknown; fetchStatus: string } }): boolean => state.fetchStatus !== "idle" || !recorded(state.error)

/** The same for what the query library would repeat on its own. */
export const REPEATS = {
  retry: (failures: number, error: unknown) => !recorded(error) && failures < 1,
  refetchOnWindowFocus: mayRepeat,
  refetchOnReconnect: mayRepeat,
}

/**
 * A next page, a first answer, or one asked for again after a refusal, on its way. Asking again would cancel it, or only
 * join a first one.
 */
const leftAlone = ({ state }: Query) =>
  state.fetchStatus !== "idle" && (state.data === undefined || !!state.fetchMeta?.fetchMore || recorded(state.error))

/**
 * What is to be read again once the read on its way is in: once, however much is written meanwhile. True where that holds
 * even if it comes back refused.
 */
const owed = new WeakMap<Query, boolean>()

/**
 * The older entry of a duplicate (routes/memory/review), once read, cannot change under its row, since a write to it
 * takes the suggestion away. With agents writing often it would otherwise be read again for every row at every write.
 */
const stands = (query: Query, accessChanged: boolean) => !accessChanged && query.queryKey[1] === "older" && query.state.data !== undefined

/**
 * Reads one again. A list whose next page is on its way is left until it arrives: with agents writing often a page that
 * every write cancelled might never get there.
 */
export function reread(client: QueryClient, query: Query, accessChanged = false): void {
  if (stands(query, accessChanged) || (!accessChanged && !mayRepeat(query))) return
  if (!leftAlone(query)) return void client.invalidateQueries({ queryKey: query.queryKey, exact: true })
  const waiting = owed.has(query)
  owed.set(query, accessChanged || owed.get(query) === true)
  if (waiting) return
  const again = () => {
    const even = owed.get(query)
    owed.delete(query)
    reread(client, query, even)
  }
  // Joins the read in flight, without starting another.
  void query.fetch(undefined, { cancelRefetch: false }).then(again, again)
}

/** `accessChanged`: who may read a store may be different now, so what was refused is asked for once more. */
export function refreshMemory(client: QueryClient, accessChanged = false): void {
  const left = client.getQueryCache().findAll({ queryKey: ["memory"], predicate: (query) => leftAlone(query) && !stands(query, accessChanged) })
  void client.invalidateQueries({
    queryKey: ["memory"],
    predicate: (query) => (accessChanged || mayRepeat(query)) && !leftAlone(query) && !stands(query, accessChanged),
  })
  for (const query of left) reread(client, query, accessChanged)
}
