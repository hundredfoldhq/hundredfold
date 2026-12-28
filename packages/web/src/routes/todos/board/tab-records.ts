import { useCallback, useSyncExternalStore } from "react"
import { onGatewayLayoutSwitch } from "@/lib/native-gateway-layout"

/* What a pinned or kept board tab holds of its own, one record per tab in localStorage (`<prefix><key>`), so a reload
 * brings the tab back where it was. Like the Todos tab's location (todos-tab-location.tsx) it is read through a small
 * module store, so the tab follows a write made while it is on screen, and every storage access is guarded: a browser
 * that will not take it keeps the record in memory for the page's life instead. */

const VERSION = 1

/** The stored text of each record, in localStorage or, where that will not take it, in memory. */
function textStore(prefix: string) {
  const memory = new Map<string, string>()
  const keyOf = (key: string) => `${prefix}${key}`
  return {
    keyOf,
    forgetMemory: () => memory.clear(),
    read(key: string): string | null {
      const held = memory.get(key)
      if (held !== undefined) return held
      try {
        return localStorage.getItem(keyOf(key))
      } catch {
        return null
      }
    },
    write(key: string, raw: string): void {
      try {
        localStorage.setItem(keyOf(key), raw)
        memory.delete(key)
      } catch {
        memory.set(key, raw)
      }
    },
    remove(key: string): void {
      memory.delete(key)
      try {
        localStorage.removeItem(keyOf(key))
      } catch {
        /* nothing stored that could be read back */
      }
    },
  }
}

/** Who is on screen for each record. A write by another window reaches them too. */
function watchers(keyOf: (key: string) => string) {
  const listeners = new Map<string, Set<() => void>>()
  return {
    keys: () => [...listeners.keys()],
    notify: (key: string) => listeners.get(key)?.forEach((listener) => listener()),
    subscribe(key: string, listener: () => void): () => void {
      const set = listeners.get(key) ?? new Set<() => void>()
      set.add(listener)
      listeners.set(key, set)
      const onStorage = (event: StorageEvent) => {
        if (event.key === null || event.key === keyOf(key)) listener()
      }
      window.addEventListener("storage", onStorage)
      return () => {
        set.delete(listener)
        if (set.size === 0) listeners.delete(key)
        window.removeEventListener("storage", onStorage)
      }
    },
  }
}

function parseRecord<T>(raw: string | null, fromStored: (stored: Record<string, unknown>) => T, empty: T): T {
  if (!raw) return empty
  try {
    const stored = JSON.parse(raw) as Record<string, unknown>
    return stored.version === VERSION ? fromStored(stored) : empty
  } catch {
    return empty
  }
}

export function createTabRecords<T extends object>(prefix: string, fromStored: (stored: Record<string, unknown>) => T, empty: T) {
  const text = textStore(prefix)
  const watched = watchers(text.keyOf)
  const cache = new Map<string, { raw: string | null; value: T }>()
  const serialize = (record: T) => JSON.stringify({ version: VERSION, ...record })

  /** The stored record; the same object until the stored text changes, as a store snapshot must be. */
  function read(key: string): T {
    const raw = text.read(key)
    const hit = cache.get(key)
    if (hit && hit.raw === raw) return hit.value
    const value = parseRecord(raw, fromStored, empty)
    cache.set(key, { raw, value })
    return value
  }

  // Another gateway's layout is now live: records held in memory are not this one's.
  onGatewayLayoutSwitch(() => {
    text.forgetMemory()
    cache.clear()
    watched.keys().forEach(watched.notify)
  })

  function write(key: string, next: T): void {
    const raw = serialize(next)
    if (raw === serialize(read(key))) return
    text.write(key, raw)
    watched.notify(key)
  }

  /** Forgets a tab's record: the tab closed, so the next one opened under this key starts afresh. */
  function clear(key: string): void {
    text.remove(key)
    cache.delete(key)
    watched.notify(key)
  }

  function useRecord(key: string): T {
    return useSyncExternalStore(
      useCallback((listener) => watched.subscribe(key, listener), [key]),
      () => read(key),
      () => empty,
    )
  }

  return { read, write, clear, useRecord }
}
