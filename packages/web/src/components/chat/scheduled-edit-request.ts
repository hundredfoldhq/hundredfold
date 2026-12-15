import { useSyncExternalStore } from 'react'

/**
 * A request to open one scheduled message's editor in the strip above the composer, made from elsewhere (the context
 * inspector's Scheduled sends list). It is held in memory per chat for the strip to take: the strip expands if it is
 * collapsed and puts that row in edit. One request per chat, the newest wins.
 */

export interface ScheduledEditRequest {
  id: string
  seq: number
}

const requests = new Map<string, ScheduledEditRequest>()
const listeners = new Set<() => void>()
let seq = 0

function emit(): void {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function requestScheduledEdit(sessionId: string, id: string): void {
  seq += 1
  requests.set(sessionId, { id, seq })
  emit()
}

/** Marks the request as handled, unless a newer one has replaced it. */
export function takeScheduledEdit(sessionId: string, taken: number): void {
  if (requests.get(sessionId)?.seq !== taken) return
  requests.delete(sessionId)
  emit()
}

export function useScheduledEditRequest(sessionId: string | null): ScheduledEditRequest | null {
  return useSyncExternalStore(
    subscribe,
    () => (sessionId ? requests.get(sessionId) ?? null : null),
    () => null,
  )
}
