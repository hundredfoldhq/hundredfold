/**
 * Asks the sidebar's workspace switcher to open its menu: the Switch Gateway command's way in, so it is the
 * switcher a click opens and not a second path to switching. The switcher listens while it is mounted; with
 * none mounted the request is false and nothing happens.
 */
const listeners = new Set<() => void>()

/** Opens the switcher's menu. False when no switcher is on screen to open. */
export function requestGatewaySwitcher(): boolean {
  const [listener] = listeners
  listener?.()
  return listener !== undefined
}

/** Listens for requests until the returned function is called. */
export function onGatewaySwitcherRequest(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
