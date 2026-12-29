/**
 * The memory backend (specs/017-memory-stores/contracts/backend.md). It is a semantic index of the gateway's own
 * entries: it is never asked who may read what, and nothing it answers is trusted to say which store an entry is in.
 *
 * Rules for a caller: nothing is sent unless the last `check` was `ok`; a hit is used only through
 * `memory_entries.index_ref`; a hit whose ref no row has is dropped.
 */
export type MemoryBackendState = "ok" | "down" | "open" | "unauthorised";

export interface MemoryHit {
  ref: string;
  /** Higher is nearer. */
  score: number;
  /** What `put` was given, when the backend still has it. */
  entryId?: string;
}

/**
 * Why a call failed: `unauthorised` the key was refused, `unreachable` no answer came, `failing` the server answered
 * with a 5xx, `refused` anything else.
 */
export type MemoryBackendFailure = "unauthorised" | "unreachable" | "failing" | "refused";

/** A backend's failure. Its message carries no request, no response body and no key, so it may be logged and kept. */
export class MemoryBackendError extends Error {
  constructor(
    readonly kind: MemoryBackendFailure,
    message: string,
  ) {
    super(message);
    this.name = "MemoryBackendError";
  }
}

export interface MemoryBackend {
  /** Reachable, and refuses a request with no credential. */
  check(): Promise<{ state: MemoryBackendState; error?: string }>;
  /** Store the text exactly as given. Answers the backend's id. */
  put(namespace: string, entryId: string, text: string): Promise<string>;
  /** Replace the text under an existing ref. `false` when the ref is gone. */
  replace(ref: string, text: string): Promise<boolean>;
  /** A ref that is already gone is success. */
  remove(ref: string): Promise<void>;
  /** Nearest first. */
  search(namespace: string, query: string, limit: number): Promise<MemoryHit[]>;
}
