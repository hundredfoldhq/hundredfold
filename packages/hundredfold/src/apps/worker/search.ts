import type { SearchFromWorker, SearchToWorker } from "../search-protocol.js";
import { cleanResults } from "../search-results.js";
import { describeThrown } from "../thrown.js";

/**
 * The app's `search` (contract §7). Each query gets a signal the gateway aborts once it has stopped waiting. The worker
 * says when the search has ended; one that has not by a call's deadline ends the worker.
 */
export function createSearches(search: () => unknown, post: (message: SearchFromWorker) => void, log: (line: string) => void) {
  const running = new Map<number, AbortController>();

  async function run(searchId: number, query: string): Promise<void> {
    const controller = new AbortController();
    running.set(searchId, controller);
    let json: string | undefined;
    try {
      const fn = search();
      if (typeof fn === "function") json = JSON.stringify(cleanResults(await fn(query, { signal: controller.signal })));
    } catch (error) {
      // Aborting makes a well-behaved search throw: that is not worth a line in the log.
      if (!controller.signal.aborted) log(`search failed: ${describeThrown(error)}`);
    } finally {
      running.delete(searchId);
      post({ type: "search-result", searchId, ...(json === undefined ? {} : { json }) });
    }
  }

  return (message: SearchToWorker): void => {
    if (message.type === "search") void run(message.searchId, message.query);
    else running.get(message.searchId)?.abort();
  };
}
