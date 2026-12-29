import type { Query, QueryClient } from "@tanstack/react-query"

/** A next page or a first answer on its way. Asking again would cancel the one, and only join the other. */
const leftAlone = ({ state }: Query) => state.fetchStatus !== "idle" && (state.data === undefined || !!state.fetchMeta?.fetchMore)

/** What is to be read again once the read on its way is in: once, however much is written meanwhile. */
const owed = new WeakSet<Query>()

/**
 * Reads one again. A list whose next page is on its way is left until it arrives: with agents writing often a page that
 * every write cancelled might never get there.
 */
export function reread(client: QueryClient, query: Query): void {
  if (!leftAlone(query)) return void client.invalidateQueries({ queryKey: query.queryKey, exact: true })
  if (owed.has(query)) return
  owed.add(query)
  const again = () => { owed.delete(query); reread(client, query) }
  // Joins the read in flight, without starting another.
  void query.fetch(undefined, { cancelRefetch: false }).then(again, again)
}

export function refreshMemory(client: QueryClient): void {
  const left = client.getQueryCache().findAll({ queryKey: ["memory"], predicate: leftAlone })
  void client.invalidateQueries({ queryKey: ["memory"], predicate: (query) => !leftAlone(query) })
  for (const query of left) reread(client, query)
}
