import type { QueryClient } from "@tanstack/react-query"
import { GATEWAY_EVENTS, SESSION_TAG_LENGTH } from "@hundredfold/gateway-events"
import { queryKeys } from "@/lib/query-keys"

/* A `~` chip's lookup is keyed by its prefix, outside the session caches the gateway's events invalidate
 * wholesale, so a page full of chips does not ask again whenever any session anywhere changes. Only an event
 * about a session whose id the prefix starts (its own status, or a new session that could make the prefix
 * name two) refreshes that one chip. */

/** Events that can change which session a prefix names, or the named session's status or title. */
const REFRESHING = new Set<string>([
  "session:started",
  "session:created",
  "session:updated",
  "session:terminal-wait",
  "session:deleted",
  "session:completed",
  GATEWAY_EVENTS.sessionStopped,
])

function keyOf(sessionId: string) {
  return queryKeys.sessionTag(sessionId.slice(0, SESSION_TAG_LENGTH).toLowerCase())
}

/** Refresh the chip that names `sessionId`, if one is on screen, after an event about it. */
export function refreshSessionTagOn(qc: QueryClient, event: string, sessionId: unknown): void {
  if (typeof sessionId !== "string" || sessionId.length < SESSION_TAG_LENGTH || !REFRESHING.has(event)) return
  void qc.invalidateQueries({ queryKey: keyOf(sessionId), exact: true })
}

/** A background-activity event carries the status: patch the chip in place, with no request. */
export function patchSessionTagStatus(qc: QueryClient, sessionId: string, status: string | undefined): void {
  if (!status || sessionId.length < SESSION_TAG_LENGTH) return
  qc.setQueryData<{ id: string; status: string | null } | null>(keyOf(sessionId), (current) =>
    current && current.id === sessionId && current.status !== status ? { ...current, status } : current,
  )
}
