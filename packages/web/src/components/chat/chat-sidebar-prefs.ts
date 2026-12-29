/* The chat sidebar's localStorage preferences: which sessions have been read,
 * which employee groups are collapsed, which are expanded, and which Tree view
 * parents are folded. Storage I/O
 * only, so the sidebar itself holds the sidebar. Every read is guarded because
 * a hand-edited or half-written value must degrade to "no preference" rather
 * than take the list down with it. */

import type { Session } from "@/components/chat/session-signals"

const READ_STORAGE_KEY = "hundredfold-read-sessions"
const COLLAPSE_STORAGE_KEY = "hundredfold-sidebar-collapsed"
const EXPANDED_STORAGE_KEY = "hundredfold-sidebar-expanded"
const TREE_COLLAPSED_STORAGE_KEY = "hundredfold-sidebar-tree-collapsed"

// The read set is capped so a long-lived instance cannot grow one unbounded
// localStorage row; the oldest ids fall off first.
const MAX_READ_SESSIONS = 500
// Same bound for folded Tree parents: the most recently folded survive.
const MAX_TREE_COLLAPSED = 500

const readListeners = new Set<() => void>()

/** Told when a session is marked read, here or in another window. */
export function subscribeReadSessions(listener: () => void): () => void {
  readListeners.add(listener)
  const onStorage = (event: StorageEvent) => { if (event.key === READ_STORAGE_KEY || event.key === null) listener() }
  window.addEventListener("storage", onStorage)
  return () => {
    readListeners.delete(listener)
    window.removeEventListener("storage", onStorage)
  }
}

/** The stored read set as written: one string while nothing has changed, so it can be compared. */
export function rawReadSessions(): string | null {
  try {
    return localStorage.getItem(READ_STORAGE_KEY)
  } catch {
    return null
  }
}

export function getReadSessions(): Set<string> {
  try {
    const raw = rawReadSessions()
    return raw ? new Set(JSON.parse(raw)) : new Set()
  } catch {
    return new Set()
  }
}

function saveReadSessions(read: Set<string>) {
  const ids = Array.from(read)
  if (ids.length > MAX_READ_SESSIONS) ids.splice(0, ids.length - MAX_READ_SESSIONS)
  localStorage.setItem(READ_STORAGE_KEY, JSON.stringify(ids))
  for (const listener of readListeners) listener()
}

export function markSessionRead(id: string) {
  const read = getReadSessions()
  read.add(id)
  saveReadSessions(read)
}

export function markAllReadForEmployee(sessions: Session[]) {
  const read = getReadSessions()
  for (const session of sessions) read.add(session.id)
  saveReadSessions(read)
}

export function loadCollapsedState(): Set<string> {
  try {
    const raw = localStorage.getItem(COLLAPSE_STORAGE_KEY)
    return raw ? new Set(JSON.parse(raw)) : new Set()
  } catch {
    return new Set()
  }
}

export function saveCollapsedState(collapsed: Set<string>) {
  try {
    localStorage.setItem(COLLAPSE_STORAGE_KEY, JSON.stringify(Array.from(collapsed)))
  } catch {}
}

export function loadExpandedState(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(EXPANDED_STORAGE_KEY)
    return raw ? JSON.parse(raw) : {}
  } catch {
    return {}
  }
}

export function saveExpandedState(expanded: Record<string, boolean>) {
  try {
    localStorage.setItem(EXPANDED_STORAGE_KEY, JSON.stringify(expanded))
  } catch {}
}

export function loadTreeCollapsed(): Set<string> {
  try {
    const raw = localStorage.getItem(TREE_COLLAPSED_STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [])
  } catch {
    return new Set()
  }
}

export function saveTreeCollapsed(collapsed: Set<string>) {
  const ids = Array.from(collapsed)
  if (ids.length > MAX_TREE_COLLAPSED) ids.splice(0, ids.length - MAX_TREE_COLLAPSED)
  try {
    localStorage.setItem(TREE_COLLAPSED_STORAGE_KEY, JSON.stringify(ids))
  } catch {}
}
