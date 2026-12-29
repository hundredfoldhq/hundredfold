/**
 * What an app keeps in `localStorage` and `sessionStorage`, held by the dashboard for its frame. A sandboxed frame has no
 * storage of its own (reading the property throws), and an app written against a browser fails on its first read.
 *
 * Each app has its own, apart from the dashboard's and every other app's. `localStorage` is one entry of the dashboard's,
 * and belongs to the gateway the app is on (`PROFILE_BOUND_PREFIXES`); `sessionStorage` is kept until the page starts again.
 */
import { MAX_APP_STORAGE, type FrameStorage, type StorageArea, type StorageChange } from './protocol'

export const APP_STORAGE_PREFIX = 'hundredfold.app-storage:'

/** The most one app takes of the dashboard's storage as written there, where an escaped character can be six. */
const MAX_WRITTEN = 2 * MAX_APP_STORAGE

type Values = Map<string, string>

const sessions = new Map<string, Values>()
const open = new Map<string, Set<(change: StorageChange) => void>>()

function readLocal(appId: string): Values {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(`${APP_STORAGE_PREFIX}${appId}`) ?? '[]')
    const isPair = (pair: unknown): pair is [string, string] => Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string'
    return new Map(Array.isArray(stored) ? stored.filter(isPair) : [])
  } catch {
    return new Map()
  }
}

function writeLocal(appId: string, values: Values): void {
  const key = `${APP_STORAGE_PREFIX}${appId}`
  try {
    if (values.size === 0) return localStorage.removeItem(key)
    const written = JSON.stringify([...values])
    if (written.length > MAX_WRITTEN) throw new Error('it is too large')
    localStorage.setItem(key, written)
  } catch (error) {
    console.warn(`[apps] what ${appId} stored could not be kept:`, error instanceof Error ? error.message : error)
  }
}

const read = (appId: string, area: StorageArea): Values => (area === 'local' ? readLocal(appId) : new Map(sessions.get(appId)))

function write(appId: string, area: StorageArea, values: Values): void {
  if (area === 'local') writeLocal(appId, values)
  else sessions.set(appId, values)
}

/** The characters held, as a browser counts them. */
export function storedSize(values: Iterable<readonly [string, string]>): number {
  let size = 0
  for (const [key, value] of values) size += key.length + value.length
  return size
}

function applyChange(values: Values, { key, value }: StorageChange): void {
  if (key === null) values.clear()
  else if (value === null) values.delete(key)
  else values.set(key, value)
}

/** One frame's hold on its app's storage. `changed` hears what the app's other frames write. */
export function openAppStorage(appId: string, changed: (change: StorageChange) => void) {
  const others = open.get(appId) ?? new Set()
  open.set(appId, others)
  others.add(changed)
  return {
    read: (): FrameStorage => ({ local: [...read(appId, 'local')], session: [...read(appId, 'session')] }),
    write(change: StorageChange): void {
      const values = read(appId, change.area)
      applyChange(values, change)
      // The frame's own copy refuses this first (runtime/storage.ts); what reaches here did not come from that.
      if (change.value !== null && storedSize(values) > MAX_APP_STORAGE) return
      write(appId, change.area, values)
      for (const tell of others) if (tell !== changed) tell(change)
    },
    close: () => void others.delete(changed),
  }
}

/** Test-only. */
export function resetAppStorage(): void {
  sessions.clear()
  open.clear()
}
