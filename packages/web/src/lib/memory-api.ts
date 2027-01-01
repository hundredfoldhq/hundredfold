import { ApiError, get, post } from "./api"
import { authFetch } from "./auth"

/* The memory HTTP surface as the Memory page reads it (specs/017-memory-stores/contracts/memory-api.md). The routes
 * answer only while memory is on. A board member's calls are mapped onto their own routes by the member source
 * (lib/member-source.ts). */

export type MemoryKind = "fact" | "log"

/** Who wrote an entry, or did what a line of Activity says. */
export interface MemoryWho {
  kind: string
  id: string | null
  name: string
}

export interface MemoryEntryWire {
  id: string
  store: string
  storeName: string
  private: boolean
  text: string
  kind: MemoryKind
  writer: MemoryWho
  /** Null when there is none, or the viewer may not read it: either way the page shows nothing. */
  sessionId: string | null
  sessionTitle: string | null
  todoId: string | null
  project: { ref: string; name: string } | null
  deposited: boolean
  createdAt: string
  updatedAt: string
  version: number
  strength: number
  recallCount: number
  lastUsedAt: string | null
  pinned: boolean
  archivedAt: string | null
  archivedReason: "faded" | "person" | "session" | "import" | null
  movedFrom: string | null
  indexed: boolean
}

export type MemoryStoreRole = "operator" | "viewer" | "collaborator" | "owner"

export interface MemoryStoreWire {
  id: string
  name: string
  kind: "company" | "board" | "personal"
  private: boolean
  entries: number
  archived: number
  role: MemoryStoreRole
  closed: boolean
}

export interface MemoryListWire {
  entries: MemoryEntryWire[]
  nextCursor: string | null
  /** Of a list, how many match. Of a search, how many were ranked: never a count of matches. */
  total: number
  degraded: boolean
}

/** Why the search server cannot be used: told to the operator only. */
export interface MemoryStatusWire {
  enabled: boolean
  backend: { type: string; state: "ok" | "down" | "open" | "unauthorised"; error: string | null }
  pendingJobs: number
  oldestPendingAt: string | null
}

export interface NewMemoryEntry {
  store: string
  text: string
  kind: MemoryKind
}

export type MemoryActivityAction =
  | "write" | "deposit" | "edit" | "move" | "archive" | "restore" | "pin" | "unpin" | "adopt" | "delete" | "refused"

/** One line of Activity, or of an entry's history. It holds no text but an edit's. */
export interface MemoryLineWire {
  id: string
  at: string
  action: MemoryActivityAction
  entryId: string | null
  store: string | null
  /** The other store of a move, or the one a refused request named; "another store" where the viewer may not know. */
  target: string | null
  actor: MemoryWho | null
  sessionId: string | null
  todoId: string | null
  /** For a refusal its code; for a write the rule that chose the store. */
  rule: string | null
  detail: {
    before?: string
    after?: string
    kind?: string | { before: MemoryKind; after: MemoryKind }
    direction?: "in" | "out"
  } | null
}

export interface MemoryCan {
  edit: boolean
  move: boolean
  archive: boolean
  restore: boolean
  pin: boolean
  delete: boolean
}

export interface MemoryDetailWire {
  entry: MemoryEntryWire
  /** Oldest first. */
  history: MemoryLineWire[]
  can: MemoryCan
}

export interface MemoryActivityWire {
  activity: MemoryLineWire[]
  nextCursor: string | null
}

export type SuggestionKind = "move" | "personal" | "duplicate"
export type SuggestionCounts = Record<SuggestionKind, number>

export interface MemorySuggestionWire {
  id: string
  kind: SuggestionKind
  entry: MemoryEntryWire
  /** A store for a `move`, the older entry's id for a `duplicate`, null for a flag. */
  target: string | null
  source: "import" | "api" | "check"
  note: string | null
}

export interface MemoryReviewWire {
  suggestions: MemorySuggestionWire[]
  counts: SuggestionCounts
  nextCursor: string | null
}

export interface ReviewDecision {
  id: string
  decision: "accept" | "change" | "reject"
  target?: string
}

export interface MemoryDecidedWire {
  results: { id: string; ok: boolean; code?: string }[]
}

/** A change refused because the entry is no longer as it was read carries the entry as it is now. A move out of a private
 *  store that was not confirmed carries who would be able to read it: their names, and how many more there are. */
export class MemoryApiError extends ApiError {
  current?: MemoryEntryWire
  readers?: string[]
  otherReaders?: number
}

async function send<T>(method: "PATCH" | "POST" | "PUT" | "DELETE", path: string, body: unknown): Promise<T> {
  const res = await authFetch(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  if (res.ok) return res.json() as Promise<T>
  const said = (await res.json().catch(() => ({}))) as { error?: string; code?: string; current?: MemoryEntryWire; readers?: string[]; otherReaders?: number }
  const error = new MemoryApiError(res.status, said.error ?? `API error: ${res.status}`, said.code)
  error.current = said.current
  error.readers = said.readers
  error.otherReaders = said.otherReaders
  throw error
}

const entryPath = (id: string, then = "") => `/api/memory/entries/${encodeURIComponent(id)}${then}`

type Changed = { entry: MemoryEntryWire }

export const memoryApi = {
  entry: (id: string) => get<MemoryDetailWire>(entryPath(id)),
  activity: (query: URLSearchParams) => get<MemoryActivityWire>(`/api/memory/activity?${query}`),
  edit: (id: string, body: { text?: string; kind?: MemoryKind; version: number }) => send<Changed>("PATCH", entryPath(id), body),
  archive: (id: string, version: number) => send<Changed>("POST", entryPath(id, "/archive"), { version }),
  restore: (id: string, version: number) => send<Changed>("POST", entryPath(id, "/restore"), { version }),
  pin: (id: string, pinned: boolean) => send<Changed>("PUT", entryPath(id, "/pin"), { pinned }),
  /** `confirm` is sent only once the readers of where it goes have been shown (a move out of a private store). */
  move: (id: string, store: string, version: number, confirm?: true) => send<Changed>("POST", entryPath(id, "/move"), { store, version, confirm }),
  remove: (id: string, version: number) => send<{ deleted: true }>("DELETE", entryPath(id), { version, confirm: true }),
  list: (query: URLSearchParams) => get<MemoryListWire>(`/api/memory/entries?${query}`),
  stores: async () => (await get<{ stores: MemoryStoreWire[] }>("/api/memory/stores")).stores,
  add: (entry: NewMemoryEntry) => post<{ id: string; store: string; storeName: string }>("/api/memory/entries", entry),
  status: () => get<MemoryStatusWire>("/api/memory/status"),
  review: (query: URLSearchParams) => get<MemoryReviewWire>(`/api/memory/review?${query}`),
  /** `confirm` as for a move: only once the readers have been shown. */
  decide: (decisions: readonly ReviewDecision[], confirm?: true) => send<MemoryDecidedWire>("POST", "/api/memory/review/decide", { decisions, confirm }),
}
