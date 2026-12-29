import { setMaxListeners } from "node:events";
import type { AppRuntime } from "./runtime.js";
import { readResults, type SearchResult } from "./search-results.js";

/**
 * The `apps` part of global search (contract §9): every app with a `search` asked at once, within one budget for all of
 * them. An app that is off, failing, unstable or too slow is left out. The budget never ends a worker or counts against an
 * app; a search still running at a call's deadline does both (research R3).
 */

export const SEARCH_BUDGET_MS = 300;

export interface AppSearchGroup {
  appId: string;
  name: string;
  results: SearchResult[];
}

export async function searchApps(runtime: AppRuntime, query: string, budgetMs = SEARCH_BUDGET_MS): Promise<AppSearchGroup[]> {
  const apps = runtime.searchable();
  if (apps.length === 0) return [];
  const budget = new AbortController();
  setMaxListeners(0, budget.signal);
  const expired = new Promise<null>((resolve) => budget.signal.addEventListener("abort", () => resolve(null), { once: true }));
  // After what has already arrived is read: a busy gateway must not drop an answer that was in time.
  const timer = setTimeout(() => setImmediate(() => budget.abort()), budgetMs);
  try {
    const groups = await Promise.all(
      apps.map(async ({ id, name }) => {
        const json = await Promise.race([runtime.search(id, query, budget.signal).catch(() => null), expired]);
        const results = json === null ? null : readResults(json);
        return results && { appId: id, name, results };
      }),
    );
    return groups.filter((group): group is AppSearchGroup => group !== null);
  } finally {
    clearTimeout(timer);
  }
}
