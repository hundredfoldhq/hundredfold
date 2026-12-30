/* Words typed on this page, kept outside whatever form holds them: closing a panel, another tab in front, a reconnect or
 * a reload must not take them. Kept per viewer in this browser tab's storage. */
import { useSyncExternalStore } from "react"
import { gatewayTransport } from "@/lib/gateway-transport"

/** "New entry"'s, or one entry's edit. Kept under the gateway it was written for, as chat drafts are: the native app opens
 *  several from one page. */
export function draftKey(viewer: string, entryId?: string): string {
  const own = `hundredfold-memory-draft:${gatewayTransport().profile.origin}:${viewer}`
  return entryId ? `${own}:${entryId}` : own
}

/** What storage refused (a private window, a full quota): held for as long as the page is. */
const unkept = new Map<string, string>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export function readDraft(key: string): string {
  try {
    return unkept.get(key) ?? sessionStorage.getItem(key) ?? ""
  } catch {
    return unkept.get(key) ?? ""
  }
}

/** Keeps the words under the key, or forgets the key for null. */
export function keepDraft(key: string, value: string | null): void {
  unkept.delete(key)
  try {
    if (value === null) sessionStorage.removeItem(key)
    else sessionStorage.setItem(key, value)
  } catch {
    if (value !== null) unkept.set(key, value)
  }
  for (const listener of listeners) listener()
}

/** Every key held that starts so, in the tab's storage and in memory. */
export function draftKeys(prefix: string): string[] {
  const keys = new Set([...unkept.keys()])
  try {
    for (let index = 0; index < sessionStorage.length; index += 1) keys.add(sessionStorage.key(index)!)
  } catch {
    // What storage will not list it would not give back either.
  }
  return [...keys].filter((key) => key.startsWith(prefix))
}

export const useDraftText = (key: string): string => useSyncExternalStore(subscribe, () => readDraft(key))
