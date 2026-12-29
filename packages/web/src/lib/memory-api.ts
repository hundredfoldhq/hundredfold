import { get, post } from "./api"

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

export const memoryApi = {
  list: (query: URLSearchParams) => get<MemoryListWire>(`/api/memory/entries?${query}`),
  stores: async () => (await get<{ stores: MemoryStoreWire[] }>("/api/memory/stores")).stores,
  add: (entry: NewMemoryEntry) => post<{ id: string; store: string; storeName: string }>("/api/memory/entries", entry),
  status: () => get<MemoryStatusWire>("/api/memory/status"),
}
