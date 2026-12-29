import { useEffect, useState } from "react"
import type { GatewayEvent, GatewayEventListener } from "@hundredfold/gateway-events"

/* A stand-in for the page's socket: `vi.mock("@/hooks/use-gateway", () => import("./fake-gateway"))` gives a screen this one. `hear` says a frame to
 * every screen listening; `reconnect` is the socket coming back (the page's `connectionSeq` goes up). */

const listeners = new Set<GatewayEventListener>()
let seq = 0
const watchers = new Set<() => void>()

export const hear = (frame: GatewayEvent): void => { for (const listener of [...listeners]) listener(frame) }
export const reconnect = (): void => { seq += 1; for (const watcher of [...watchers]) watcher() }
export const listening = (): number => listeners.size
export const forgetSocket = (): void => { listeners.clear(); watchers.clear(); seq = 0 }

/** One function for good, as the real provider's is: a screen subscribes again whenever it changes. */
const subscribe = (fn: GatewayEventListener) => { listeners.add(fn); return () => void listeners.delete(fn) }

export function useGateway() {
  // A hook, so that a bump of `connectionSeq` re-renders what reads it: the real provider keeps it in state.
  const [, set] = useState(0)
  useEffect(() => { const watcher = () => set((n) => n + 1); watchers.add(watcher); return () => void watchers.delete(watcher) }, [])
  return {
    connected: true,
    connectionSeq: seq,
    skillsVersion: 0,
    subscribe,
  }
}
