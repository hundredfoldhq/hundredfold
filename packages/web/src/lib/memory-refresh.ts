import type { Query, QueryClient } from "@tanstack/react-query"
import { ApiError } from "@/lib/api"

/** The gateway said no: the thing is not the viewer's to read, or is not there. */
export const refused = (error: unknown): boolean => error instanceof ApiError && (error.status === 403 || error.status === 404)

/**
 * Nothing repeats a refused read by itself, as each asking is recorded against the person. An act of theirs does: "Try
 * again", opening it again, other filters.
 */
const mayRepeat = ({ state }: { state: { error: unknown } }): boolean => !refused(state.error)

/** The same for what the query library would repeat on its own. */
export const REPEATS = {
  retry: (failures: number, error: unknown) => !refused(error) && failures < 1,
  refetchOnWindowFocus: mayRepeat,
  refetchOnReconnect: mayRepeat,
}

/** A next page or a first answer on its way. Asking again would cancel the one, and only join the other. */
const leftAlone = ({ state }: Query) => state.fetchStatus !== "idle" && (state.data === undefined || !!state.fetchMeta?.fetchMore)

/** What is to be read again once the read on its way is in: once, however much is written meanwhile. */
const owed = new WeakSet<Query>()

/**
 * Reads one again. A list whose next page is on its way is left until it arrives: with agents writing often a page that
 * every write cancelled might never get there.
 */
export function reread(client: QueryClient, query: Query): void {
  if (!mayRepeat(query)) return
  if (!leftAlone(query)) return void client.invalidateQueries({ queryKey: query.queryKey, exact: true })
  if (owed.has(query)) return
  owed.add(query)
  const again = () => { owed.delete(query); reread(client, query) }
  // Joins the read in flight, without starting another.
  void query.fetch(undefined, { cancelRefetch: false }).then(again, again)
}

export function refreshMemory(client: QueryClient): void {
  const left = client.getQueryCache().findAll({ queryKey: ["memory"], predicate: leftAlone })
  void client.invalidateQueries({ queryKey: ["memory"], predicate: (query) => mayRepeat(query) && !leftAlone(query) })
  for (const query of left) reread(client, query)
}
