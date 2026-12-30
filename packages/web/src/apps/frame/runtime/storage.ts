/**
 * `localStorage`, `sessionStorage` and `document.cookie` for the app in this frame. The frame's origin is opaque, where
 * the browser's own throw on the first touch, `typeof localStorage` included. These are the app's copy of what the
 * dashboard holds for it (../app-storage.ts): read here at once, and each write sent on.
 */
import { MAX_APP_STORAGE, type FrameStorage, type StorageArea, type StorageChange } from '../protocol'

type Send = (change: StorageChange) => void

/** What is stored, and how much of the limit it takes. */
function counted(stored: [string, string][]) {
  const values = new Map<string, string>()
  let size = 0

  const sizeAt = (key: string) => (values.has(key) ? key.length + values.get(key)!.length : 0)

  function remove(key: string): boolean {
    size -= sizeAt(key)
    return values.delete(key)
  }

  function put(key: string, value: string): void {
    size += key.length + value.length - sizeAt(key)
    values.set(key, value)
  }

  function clear(): void {
    size = 0
    values.clear()
  }

  /** Whether it would still be within the limit with `value` at `key`. */
  const fits = (key: string, value: string) => size - sizeAt(key) + key.length + value.length <= MAX_APP_STORAGE

  for (const [key, value] of stored) put(key, value)
  return { values, put, remove, clear, fits }
}

type Counted = ReturnType<typeof counted>

function methodsOf(area: StorageArea, held: Counted, send: Send) {
  return {
    getItem: (key: unknown) => held.values.get(String(key)) ?? null,
    setItem: (key: unknown, value: unknown) => {
      const [id, text] = [String(key), String(value)]
      if (held.values.get(id) === text) return
      if (!held.fits(id, text)) throw new DOMException(`An app can keep ${MAX_APP_STORAGE} characters here. Use shared data for more.`, 'QuotaExceededError')
      held.put(id, text)
      send({ area, key: id, value: text })
    },
    removeItem: (key: unknown) => {
      if (held.remove(String(key))) send({ area, key: String(key), value: null })
    },
    clear: () => {
      if (held.values.size === 0) return
      held.clear()
      send({ area, key: null, value: null })
    },
    key: (index: unknown) => [...held.values.keys()][Math.trunc(Number(index)) || 0] ?? null,
  }
}

/** `localStorage.theme = 'dark'`, `delete localStorage.theme` and `Object.keys(localStorage)` work on a real one. */
function asStorage({ values }: Counted, methods: ReturnType<typeof methodsOf>): Storage {
  return new Proxy(Object.create(Storage.prototype) as Storage, {
    get(target, key) {
      if (typeof key === 'symbol') return Reflect.get(target, key) as unknown
      if (key === 'length') return values.size
      if (Object.hasOwn(methods, key)) return methods[key as keyof typeof methods]
      return values.has(key) ? values.get(key) : (Reflect.get(target, key) as unknown)
    },
    set(target, key, value) {
      if (typeof key === 'symbol') return Reflect.set(target, key, value)
      methods.setItem(key, value)
      return true
    },
    deleteProperty(target, key) {
      if (typeof key === 'symbol') return Reflect.deleteProperty(target, key)
      methods.removeItem(key)
      return true
    },
    has: (target, key) => (typeof key === 'string' && values.has(key)) || Reflect.has(target, key),
    ownKeys: () => [...values.keys()],
    getOwnPropertyDescriptor: (target, key) =>
      typeof key === 'string' && values.has(key)
        ? { value: values.get(key), writable: true, enumerable: true, configurable: true }
        : Reflect.getOwnPropertyDescriptor(target, key),
    defineProperty(_target, key, descriptor) {
      if (typeof key === 'symbol') return false
      methods.setItem(key, descriptor.value)
      return true
    },
  })
}

function makeArea(area: StorageArea, stored: [string, string][], send: Send) {
  const held = counted(stored)
  const storage = asStorage(held, methodsOf(area, held, send))

  /** Another frame of this app wrote. Its size was checked there, and the dashboard's copy is the one that counts. */
  function receive({ key, value }: StorageChange): void {
    const oldValue = key === null ? null : (held.values.get(key) ?? null)
    if (key === null) held.clear()
    else if (value === null) held.remove(key)
    else held.put(key, value)
    const event = new StorageEvent('storage', { key, oldValue, newValue: value, url: location.href })
    // The constructor takes only the browser's own `Storage`.
    Object.defineProperty(event, 'storageArea', { value: storage })
    window.dispatchEvent(event)
  }

  return { storage, receive }
}

/** Gives the window its storage, before any app code runs. Returns what takes in a write from the app's other frames. */
export function giveStorage(target: Window, stored: FrameStorage, send: Send): (change: StorageChange) => void {
  const areas = { local: makeArea('local', stored.local, send), session: makeArea('session', stored.session, send) }
  const own = (name: string, value: Storage) => Object.defineProperty(target, name, { value, configurable: true, enumerable: true })
  own('localStorage', areas.local.storage)
  own('sessionStorage', areas.session.storage)
  // As in a browser with cookies turned off: there are none, and setting one does nothing.
  Object.defineProperty(target.document, 'cookie', { get: () => '', set: () => undefined, configurable: true })
  return (change) => areas[change.area].receive(change)
}
