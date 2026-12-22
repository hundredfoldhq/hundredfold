import { useEffect, useSyncExternalStore } from 'react'
import { SHARED_KEY, sharedStoreFor, type SharedEntry, type SharedItem, type SharedStore } from '../shared-store'

/**
 * `shared.value`, `shared.list`, `shared.map` and `useShared` in the page (contract section 4). A handle names a key of
 * one app's store; reads come from the store's live copy, writes are posted to the gateway and come back over the socket.
 */
const HANDLE = Symbol.for('hundredfold.app.shared-handle')

interface HandleMeta {
  store: SharedStore
  key: string
  kind: 'value' | 'list' | 'map'
  initial?: unknown
}

const EMPTY_LIST: readonly SharedItem[] = Object.freeze([])
const EMPTY_MAP: Readonly<Record<string, unknown>> = Object.freeze({})

function metaOf(handle: unknown): HandleMeta {
  const meta = (handle as { [HANDLE]?: HandleMeta } | null)?.[HANDLE]
  if (!meta) throw new TypeError('useShared needs a handle made by shared.value, shared.list or shared.map')
  return meta
}

function checkKey(key: string): void {
  if (typeof key !== 'string' || !SHARED_KEY.test(key)) {
    throw new TypeError(`a shared key is 1 to 64 of a-z A-Z 0-9 _ -, not ${JSON.stringify(key)}`)
  }
}

const READERS: Record<HandleMeta['kind'], (entry: SharedEntry | undefined, meta: HandleMeta) => unknown> = {
  value: (entry, meta) => (entry && entry.kind === 'value' && !entry.unset ? entry.value : meta.initial),
  list: (entry) => (entry && entry.kind === 'list' && Array.isArray(entry.value) ? entry.value : EMPTY_LIST),
  map: (entry) => (entry && entry.kind === 'map' && entry.value && typeof entry.value === 'object' ? entry.value : EMPTY_MAP),
}

/** What a read gives for the handle now. The same value (the same array or object) until the data changes. */
function read(meta: HandleMeta): unknown {
  return READERS[meta.kind](meta.store.snapshot()[meta.key], meta)
}

function attach<T extends object>(handle: T, meta: HandleMeta): T {
  Object.defineProperty(handle, HANDLE, { value: meta, enumerable: false })
  return handle
}

/** The `shared` an app's page imports, bound to the app it was handed to. */
export function createShared(appId: string) {
  const store = sharedStoreFor(appId)
  return {
    value<T>(key: string, initial: T) {
      checkKey(key)
      const meta: HandleMeta = { store, key, kind: 'value', initial }
      return attach(
        {
          get: () => read(meta) as T,
          set: async (value: T) => {
            await store.write(key, { op: 'set', value })
            return value
          },
        },
        meta,
      )
    },
    list<T>(key: string) {
      checkKey(key)
      const meta: HandleMeta = { store, key, kind: 'list' }
      const items = () => read(meta) as (T & SharedItem)[]
      return attach(
        {
          all: () => items(),
          get: (id: string) => items().find((item) => item.id === id),
          push: async (item: T) => (await store.write(key, { op: 'push', item })).item as T & SharedItem,
          update: async (id: string, patch: Partial<T>) => (await store.write(key, { op: 'update', id, patch: patch as object })).item as T & SharedItem,
          remove: async (id: string) => void (await store.write(key, { op: 'remove', id })),
          move: async (id: string, toIndex: number) => void (await store.write(key, { op: 'move', id, toIndex })),
          clear: async () => void (await store.write(key, { op: 'clear' })),
        },
        meta,
      )
    },
    map<T>(key: string) {
      checkKey(key)
      const meta: HandleMeta = { store, key, kind: 'map' }
      const entries = () => read(meta) as Record<string, T>
      return attach(
        {
          get: (mapKey: string) => (Object.hasOwn(entries(), mapKey) ? entries()[mapKey] : undefined),
          set: async (mapKey: string, value: T) => void (await store.write(key, { op: 'mapSet', mapKey, value })),
          delete: async (mapKey: string) => void (await store.write(key, { op: 'mapDelete', mapKey })),
          entries: () => Object.entries(entries()),
        },
        meta,
      )
    },
  }
}

/** Reads shared data in a component and re-renders when it changes, from any writer. */
export function useShared(handle: unknown): unknown {
  const meta = metaOf(handle)
  // Open while a component reads it, so a handle used outside any app view still stays live.
  useEffect(() => meta.store.acquire(), [meta.store])
  return useSyncExternalStore(meta.store.subscribe, () => read(meta), () => read(meta))
}
