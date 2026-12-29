/**
 * What an app keeps in `localStorage` and `sessionStorage`, held by the dashboard for its frame. A sandboxed frame has no
 * storage of its own (reading the property throws), and an app written against a browser fails on its first read.
 *
 * Each app has its own on each gateway, apart from the dashboard's and every other app's. `localStorage` is one entry of
 * the dashboard's, named for the app and the gateway, so opening another gateway moves nothing: moved with the tabs and
 * drafts (native-gateway-layout.ts), a full one could cost them. `sessionStorage` is kept until the page starts again.
 */
import { gatewayTransport } from '@/lib/gateway-transport'
import { appStorageKey, APP_STORAGE_PREFIX } from '@/lib/app-storage-keys'
import { MAX_APP_STORAGE, type FrameStorage, type StorageArea, type StorageChange } from './protocol'

/** The most one app takes of the dashboard's storage as written there, where an escaped character can be six. */
const MAX_WRITTEN = 2 * MAX_APP_STORAGE
/** The most all apps on all gateways take. A web view allows 2.6 million two-byte characters: the rest is the dashboard's. */
export const MAX_ALL_WRITTEN = 1024 * 1024

type Values = Map<string, string>

const sessions = new Map<string, Values>()
const open = new Map<string, Set<(change: StorageChange) => void>>()

function readLocal(entry: string): Values {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(entry) ?? '[]')
    const isPair = (pair: unknown): pair is [string, string] => Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string'
    return new Map(Array.isArray(stored) ? stored.filter(isPair) : [])
  } catch {
    return new Map()
  }
}

/** What every other app's entry takes. */
function writtenBeside(entry: string): number {
  let size = 0
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index)!
    if (key !== entry && key.startsWith(APP_STORAGE_PREFIX)) size += key.length + localStorage.getItem(key)!.length
  }
  return size
}

function writeLocal(entry: string, values: Values): void {
  try {
    if (values.size === 0) return localStorage.removeItem(entry)
    const written = JSON.stringify([...values])
    if (written.length > MAX_WRITTEN) throw new Error('it is too large')
    if (entry.length + written.length + writtenBeside(entry) > MAX_ALL_WRITTEN) throw new Error('the apps have no room left')
    localStorage.setItem(entry, written)
  } catch (error) {
    console.warn(`[apps] a write to ${entry} was not kept:`, error instanceof Error ? error.message : error)
  }
}

const read = (entry: string, area: StorageArea): Values => (area === 'local' ? readLocal(entry) : new Map(sessions.get(entry)))

function write(entry: string, area: StorageArea, values: Values): void {
  if (area === 'local') writeLocal(entry, values)
  else sessions.set(entry, values)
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
  // Named once: a page that has just switched runs on for a moment, and what its frames still write is the old gateway's.
  const entry = appStorageKey(appId, gatewayTransport().profile.id)
  const others = open.get(entry) ?? new Set()
  open.set(entry, others)
  others.add(changed)
  return {
    read: (): FrameStorage => ({ local: [...read(entry, 'local')], session: [...read(entry, 'session')] }),
    write(change: StorageChange): void {
      const values = read(entry, change.area)
      applyChange(values, change)
      // The frame's own copy refuses this first (runtime/storage.ts); what reaches here did not come from that.
      if (change.value !== null && storedSize(values) > MAX_APP_STORAGE) return
      write(entry, change.area, values)
      for (const tell of others) if (tell !== changed) tell(change)
    },
    close: () => void others.delete(changed),
  }
}

/** Test-only: how many frames of the app are told of a write. */
export function openStorageFrames(appId: string): number {
  return open.get(appStorageKey(appId, gatewayTransport().profile.id))?.size ?? 0
}

/** Test-only. */
export function resetAppStorage(): void {
  sessions.clear()
  open.clear()
}
