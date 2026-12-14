import { useEffect, useRef, useSyncExternalStore } from 'react'
import { GATEWAY_EVENTS, type GatewayEvent } from '@hundredfold/gateway-events'
import { onGatewayLayoutSwitch } from '@/lib/native-gateway-layout'

/**
 * The unread count a chat tab carries (FR-055): replies that finished, or notices posted into the chat,
 * while its tab was open but not in front. The session list says only whether a chat was ever opened (the
 * sidebar's read set), not how much arrived since, so the count is kept here, from the gateway events the
 * app already receives: nothing is polled. It is cleared as soon as the tab is in front of its pane, and
 * stored so a reload keeps it. A count is local to this browser, as the sidebar's read set is.
 */

export const TAB_UNREAD_STORAGE_KEY = 'hundredfold-tab-unread'

/** A long-lived window keeps at most this many chats' counts; the oldest fall off first. */
const MAX_COUNTED = 200

export type UnreadCounts = Readonly<Record<string, number>>

const COUNTED_EVENTS: ReadonlySet<string> = new Set([GATEWAY_EVENTS.sessionCompleted, GATEWAY_EVENTS.sessionNotification])

/** The counts after one gateway event: a counted event for an open chat not in front adds one. */
export function countUnread(counts: UnreadCounts, event: string, sessionId: unknown, open: ReadonlySet<string>, shown: ReadonlySet<string>): UnreadCounts {
  if (!COUNTED_EVENTS.has(event) || typeof sessionId !== 'string' || !open.has(sessionId) || shown.has(sessionId)) return counts
  const { [sessionId]: current = 0, ...rest } = counts
  // Re-inserted last, so the cap drops the chats that have gone longest without a reply.
  return capped({ ...rest, [sessionId]: current + 1 })
}

/** The counts with every chat in front cleared; `counts` itself when none of them had any. */
export function markSeen(counts: UnreadCounts, shown: ReadonlySet<string>): UnreadCounts {
  if (!Object.keys(counts).some((id) => shown.has(id))) return counts
  return Object.fromEntries(Object.entries(counts).filter(([id]) => !shown.has(id)))
}

function capped(counts: Record<string, number>): Record<string, number> {
  const entries = Object.entries(counts)
  return entries.length > MAX_COUNTED ? Object.fromEntries(entries.slice(entries.length - MAX_COUNTED)) : counts
}

/** The stored counts; a hand-edited or half-written value reads as none rather than failing the strip. */
export function loadUnread(): UnreadCounts {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(TAB_UNREAD_STORAGE_KEY) ?? '{}')
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, number] => Number.isInteger(entry[1]) && (entry[1] as number) > 0))
  } catch {
    return {}
  }
}

function save(counts: UnreadCounts): void {
  try { localStorage.setItem(TAB_UNREAD_STORAGE_KEY, JSON.stringify(counts)) } catch { /* storage full or blocked: the count lives until reload */ }
}

let current: UnreadCounts | null = null
const listeners = new Set<() => void>()

function read(): UnreadCounts {
  current ??= loadUnread()
  return current
}

function write(next: UnreadCounts): void {
  if (next === read()) return
  current = next
  save(next)
  for (const listener of listeners) listener()
}

function subscribeStore(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// Another gateway's layout is now live: counts held from the last one are not this one's.
onGatewayLayoutSwitch(() => {
  current = null
  for (const listener of listeners) listener()
})

export function resetTabUnreadForTests(): void {
  current = null
  listeners.clear()
}

/** Every chat's unread count, kept current. */
export function useTabUnreadCounts(): UnreadCounts {
  return useSyncExternalStore(subscribeStore, read, () => NONE)
}

const NONE: UnreadCounts = {}

/** One chat's unread count, kept current. */
export function useTabUnreadCount(sessionId: string): number {
  return useSyncExternalStore(subscribeStore, () => read()[sessionId] ?? 0, () => 0)
}

type Subscribe = (listener: (frame: GatewayEvent) => void) => () => void

/**
 * Keeps the counts: mounted once where the layout is known, with the gateway's `subscribe` (null where none
 * is mounted), the chats open as tabs and the ones in front. A chat brought to the front is cleared at once.
 */
export function useTrackTabUnread(subscribe: Subscribe | null, openIds: readonly string[], shownIds: readonly string[]): void {
  const sets = useRef({ open: new Set(openIds), shown: new Set(shownIds) })
  sets.current = { open: new Set(openIds), shown: new Set(shownIds) }
  const shownKey = shownIds.join('\n')
  useEffect(() => {
    write(markSeen(read(), new Set(shownKey ? shownKey.split('\n') : [])))
  }, [shownKey])
  // With no gateway mounted there are no events to count: the counts stay as stored.
  useEffect(() => subscribe?.(({ event, payload }) => {
    const sessionId = (payload as { sessionId?: unknown } | undefined)?.sessionId
    write(countUnread(read(), event, sessionId, sets.current.open, sets.current.shown))
  }), [subscribe])
}
