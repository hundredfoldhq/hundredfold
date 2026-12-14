/* A move into Blocked leaves the blocker to be written as a comment, so the Todo
 * it lands on should open with the composer ready. The board's drop reaches the
 * page through the chat layout's tab as often as through a route, and a tab open
 * drops route state, so the intent rides here instead: noted by the mover, taken
 * once by the thread of that Todo, whether it mounts afterwards or is already on
 * screen. It lapses, so a note nobody took never focuses a field later. */

const LAPSE_MS = 15_000

const wanted = new Map<string, number>()
const listeners = new Set<(id: string) => void>()

/** Note that the Todo's composer should take focus when its thread is on screen. */
export function requestComposerFocus(id: string): void {
  wanted.set(id, Date.now())
  listeners.forEach((listener) => listener(id))
}

/** Whether a fresh request for this Todo was waiting; taking it spends it. */
export function takeComposerFocus(id: string): boolean {
  const at = wanted.get(id)
  wanted.delete(id)
  return at !== undefined && Date.now() - at < LAPSE_MS
}

/** Whether a fresh request for this Todo is waiting, without spending it: the page opens on its
 *  Comments tab for one, and the thread there takes it. */
export function hasComposerFocusRequest(id: string): boolean {
  const at = wanted.get(id)
  return at !== undefined && Date.now() - at < LAPSE_MS
}

/** Calls back when a request is noted for any Todo; returns the unsubscribe. */
export function onComposerFocusRequest(listener: (id: string) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Test-only: drop every pending request. */
export function clearComposerFocusRequests(): void {
  wanted.clear()
}
