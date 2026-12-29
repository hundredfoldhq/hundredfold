/** The messages of a global search (contract §7). Apart from a call: the gateway stops waiting long before the deadline that ends the worker. */

export type SearchToWorker =
  | { type: "search"; searchId: number; query: string }
  | { type: "search-abort"; searchId: number };

/** `json` is absent when the app's `search` threw or gave something that cannot be read. */
export type SearchFromWorker = { type: "search-result"; searchId: number; json?: string };
