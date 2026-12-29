import type { Query, QueryClient } from "@tanstack/react-query"

const turningPage = (query: Query) => query.state.fetchStatus !== "idle" && !!query.state.fetchMeta?.fetchMore

/**
 * Reads memory again. A list whose next page is on its way is left until it arrives: reading it again now would cancel
 * that page, and with agents writing often it might never get there.
 */
export function refreshMemory(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: ["memory"], predicate: (query) => !turningPage(query) })
  for (const query of client.getQueryCache().findAll({ queryKey: ["memory"], predicate: turningPage })) {
    const again = () => void client.invalidateQueries({ queryKey: query.queryKey, exact: true })
    // Joins the read in flight, without starting another.
    void query.fetch(undefined, { cancelRefetch: false }).then(again, again)
  }
}
