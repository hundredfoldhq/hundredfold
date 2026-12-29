import { authFetch } from '@/lib/auth'
import { gatewayTransport, type GatewaySocketConnection } from '@/lib/gateway-transport'

/**
 * The page's live copy of one app's shared data (contract section 4).
 *
 * The gateway holds the data. The page opens `GET /api/apps/<id>/shared` as a socket, receives a snapshot and then one
 * change per write, in order, each carrying the app-wide `version`. A change that skips a version means one was missed,
 * so the socket is reopened for a fresh snapshot. Writes are `POST` operations and never touch the copy: they come back
 * over the socket to every tab, the writer's included, and a write settles once this copy has it. A store belongs to the app, not to a build, so a view that is
 * reloaded after an edit finds its data where it was.
 */
export type SharedKind = 'value' | 'list' | 'map'

export type SharedItem = Record<string, unknown> & { id: string; updatedAt: number }

export interface SharedEntry {
  kind: SharedKind
  value: unknown
  /** A value never written: it reads as the initial value of the code that asks, which may be newer than the snapshot. */
  unset?: boolean
}

export type SharedOp =
  | { op: 'set'; value: unknown }
  | { op: 'push'; item: unknown }
  | { op: 'update'; id: string; patch: object }
  | { op: 'remove'; id: string }
  | { op: 'move'; id: string; toIndex: number }
  | { op: 'clear' }
  | { op: 'mapSet'; mapKey: string; value: unknown }
  | { op: 'mapDelete'; mapKey: string }

type Change = { key: string; version: number } & (
  | { op: 'set'; value: unknown }
  | { op: 'push'; item: SharedItem; index: number }
  | { op: 'update'; id: string; patch: object; updatedAt: number }
  | { op: 'remove'; id: string }
  | { op: 'move'; id: string; toIndex: number }
  | { op: 'clear' }
  | { op: 'mapSet'; mapKey: string; value: unknown }
  | { op: 'mapDelete'; mapKey: string }
)

export interface SharedStoreDeps {
  openSocket(path: string): Pick<GatewaySocketConnection, 'close' | 'onmessage' | 'onclose' | 'onopen' | 'onerror'>
  post(path: string, body: unknown): Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>
  /** Waits before a reopen; tests make it immediate. */
  schedule(run: () => void, ms: number): () => void
}

const RECONNECT_MS = [500, 1_000, 2_000, 5_000, 10_000]

/** How long a write the gateway has applied waits for this copy to have it. */
const WRITE_SYNC_MS = 5_000

export const SHARED_KEY = /^[A-Za-z0-9_-]{1,64}$/

let installedDeps: SharedStoreDeps | null = null

/** Points every store made from here on at another way to the gateway: an installed app's frame reaches it only through
 *  the dashboard (apps/frame/). */
export function installSharedStoreDeps(deps: SharedStoreDeps | null): void {
  installedDeps = deps
}

function defaultDeps(): SharedStoreDeps {
  if (installedDeps) return installedDeps
  return {
    openSocket: (path) => gatewayTransport().openSocket(path),
    post: (path, body) => authFetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    schedule: (run, ms) => {
      const timer = setTimeout(run, ms)
      return () => clearTimeout(timer)
    },
  }
}

type Entries = Record<string, SharedEntry>
type Applier<C extends Change = Change> = (entries: Entries, change: C, current: SharedEntry | undefined) => Entries

function withEntry(entries: Entries, key: string, kind: SharedKind, value: unknown): Entries {
  return { ...entries, [key]: { kind, value } }
}

function listOf(current: SharedEntry | undefined): SharedItem[] {
  return current?.kind === 'list' && Array.isArray(current.value) ? (current.value as SharedItem[]) : []
}

function mapOf(current: SharedEntry | undefined): Record<string, unknown> {
  return current?.kind === 'map' && current.value && typeof current.value === 'object' ? (current.value as Record<string, unknown>) : {}
}

function inRange(index: number, length: number): boolean {
  return Number.isInteger(index) && index >= 0 && index <= length
}

function moveItem(entries: Entries, change: Extract<Change, { op: 'move' }>, current: SharedEntry | undefined): Entries {
  const items = [...listOf(current)]
  const from = items.findIndex((item) => item.id === change.id)
  if (from === -1) return entries
  const [moved] = items.splice(from, 1)
  items.splice(Math.max(0, Math.min(change.toIndex, items.length)), 0, moved!)
  return withEntry(entries, change.key, 'list', items)
}

/** One applier per operation, each returning a new `entries` and never changing the one it was given. */
const APPLIERS: { [Op in Change['op']]: Applier<Extract<Change, { op: Op }>> } = {
  set: (entries, change, current) => withEntry(entries, change.key, current?.kind ?? 'value', change.value),
  push: (entries, change, current) => {
    const items = listOf(current)
    const at = inRange(change.index, items.length) ? change.index : items.length
    return withEntry(entries, change.key, 'list', [...items.slice(0, at), change.item, ...items.slice(at)])
  },
  update: (entries, change, current) =>
    withEntry(entries, change.key, 'list', listOf(current).map((item) => (item.id === change.id ? { ...item, ...(change.patch as object), updatedAt: change.updatedAt } : item))),
  remove: (entries, change, current) => withEntry(entries, change.key, 'list', listOf(current).filter((item) => item.id !== change.id)),
  move: (entries, change, current) => moveItem(entries, change, current),
  clear: (entries, change) => withEntry(entries, change.key, 'list', []),
  mapSet: (entries, change, current) => withEntry(entries, change.key, 'map', { ...mapOf(current), [change.mapKey]: change.value }),
  mapDelete: (entries, change, current) => {
    const { [change.mapKey]: _gone, ...rest } = mapOf(current)
    return withEntry(entries, change.key, 'map', rest)
  },
}

function applyChange(entries: Entries, change: Change): Entries {
  const apply = APPLIERS[change.op] as Applier | undefined
  return apply ? apply(entries, change, entries[change.key]) : entries
}

export class SharedStore {
  private entries: Record<string, SharedEntry> = {}
  private version = -1
  private refs = 0
  private socket: ReturnType<SharedStoreDeps['openSocket']> | null = null
  private attempt = 0
  private cancelReconnect: (() => void) | null = null
  private readonly listeners = new Set<() => void>()
  private snapshotSeen = false

  constructor(readonly appId: string, private readonly deps: SharedStoreDeps = defaultDeps()) {}

  /** The copy, replaced (never changed in place) on every change, so it is a stable snapshot between them. */
  snapshot = (): Record<string, SharedEntry> => this.entries

  /** Whether the first snapshot has arrived. */
  ready(): boolean {
    return this.snapshotSeen
  }

  /** Whether the copy is being kept up to date: the connection open now has sent its snapshot. After a release or a lost
   *  socket the old entries stay, for views to show, and this is false until the next snapshot. */
  current(): boolean {
    return this.version >= 0
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  private emit(): void {
    for (const listener of [...this.listeners]) listener()
  }

  /** Keeps the socket open while a view is using the data. Returns the release. */
  acquire(): () => void {
    this.refs += 1
    if (this.refs === 1) this.connect()
    let released = false
    return () => {
      if (released) return
      released = true
      this.refs -= 1
      if (this.refs === 0) this.disconnect()
    }
  }

  private connect(): void {
    if (this.socket) return
    const socket = this.deps.openSocket(`/api/apps/${encodeURIComponent(this.appId)}/shared`)
    this.socket = socket
    socket.onmessage = (event) => this.receive(socket, String(event.data))
    socket.onopen = () => {
      this.attempt = 0
    }
    socket.onclose = () => {
      if (this.socket !== socket) return
      this.forgetSocket()
      if (this.refs > 0) this.reconnectSoon()
    }
  }

  private disconnect(): void {
    this.cancelReconnect?.()
    this.cancelReconnect = null
    this.closeSocket()
  }

  /** The copy stays for the views to show, but its version no longer says anything: deleting the app's data starts the
   *  count again, so only the next snapshot can tell where a write stands. */
  private forgetSocket(): void {
    this.socket = null
    this.version = -1
  }

  private closeSocket(): void {
    const socket = this.socket
    this.forgetSocket()
    if (!socket) return
    socket.onmessage = null
    socket.onclose = null
    socket.close()
  }

  private reconnectSoon(): void {
    this.cancelReconnect?.()
    const wait = RECONNECT_MS[Math.min(this.attempt, RECONNECT_MS.length - 1)]!
    this.attempt += 1
    this.cancelReconnect = this.deps.schedule(() => {
      this.cancelReconnect = null
      if (this.refs > 0) this.connect()
    }, wait)
  }

  /** A missed change: drop the socket and open another, whose first frame is a fresh snapshot. */
  private resync(): void {
    this.closeSocket()
    if (this.refs > 0) this.connect()
  }

  private receive(from: unknown, raw: string): void {
    if (from !== this.socket) return
    const frame = this.parse(raw)
    if (!frame) return
    if (frame.type === 'snapshot') this.takeSnapshot(frame)
    else this.takeChange(frame as unknown as Change)
  }

  private parse(raw: string): ({ type?: unknown } & Record<string, unknown>) | null {
    try {
      return JSON.parse(raw) as { type?: unknown } & Record<string, unknown>
    } catch {
      console.warn(`[apps] ${this.appId} received an unreadable shared-data frame`)
      return null
    }
  }

  private takeSnapshot(frame: Record<string, unknown>): void {
    if (typeof frame.version !== 'number' || !frame.data || typeof frame.data !== 'object') return
    const known = (entry: { kind?: unknown }) => entry && (entry.kind === 'value' || entry.kind === 'list' || entry.kind === 'map')
    this.entries = Object.fromEntries(
      Object.entries(frame.data as Record<string, { kind?: unknown; value?: unknown; unset?: unknown }>)
        .filter(([, entry]) => known(entry))
        .map(([key, entry]) => [key, { kind: entry.kind as SharedKind, value: entry.value, ...(entry.unset === true ? { unset: true } : {}) }]),
    )
    this.version = frame.version
    this.snapshotSeen = true
    this.emit()
  }

  private takeChange(change: Change): void {
    if (typeof change.key !== 'string' || typeof change.op !== 'string' || typeof change.version !== 'number') return
    // Nothing is applied before the snapshot it builds on, and nothing twice.
    if (!this.snapshotSeen || change.version <= this.version) return
    if (change.version !== this.version + 1) {
      this.resync()
      return
    }
    this.entries = applyChange(this.entries, change)
    this.version = change.version
    this.emit()
  }

  /** Sends one operation. Settles once this copy has it, so a read straight after gives the new value. */
  async write(key: string, op: SharedOp): Promise<{ item?: SharedItem }> {
    // Held open over the write, so the change has somewhere to arrive when no view is open.
    const release = this.acquire()
    try {
      const { version, item } = await this.send(key, op)
      if (typeof version === 'number') await this.reached(version)
      return { item }
    } finally {
      release()
    }
  }

  private async send(key: string, op: SharedOp): Promise<{ version?: number; item?: SharedItem }> {
    const response = await this.deps.post(`/api/apps/${encodeURIComponent(this.appId)}/shared/${encodeURIComponent(key)}`, op)
    const body = (await response.json().catch(() => null)) as { version?: number; item?: SharedItem; error?: unknown } | null
    if (response.ok) return { version: body?.version, item: body?.item }
    const error = body?.error
    const message = typeof error === 'string' ? error : (error as { message?: unknown } | undefined)?.message
    throw new Error(typeof message === 'string' && message ? message : `the gateway answered ${response.status}`)
  }

  /** Settles when the copy is at `version`. The gateway has applied the write whatever happens here, so a socket that
   *  does not deliver in time leaves it settled, not failed. */
  private reached(version: number): Promise<void> {
    if (this.version >= version) return Promise.resolve()
    return new Promise((resolve) => {
      let cancel: () => void = () => undefined
      const done = () => {
        cancel()
        unsubscribe()
        resolve()
      }
      const unsubscribe = this.subscribe(() => {
        if (this.version >= version) done()
      })
      cancel = this.deps.schedule(done, WRITE_SYNC_MS)
    })
  }
}

const stores = new Map<string, SharedStore>()

/** The one store for an app, shared by every view and every build of it. */
export function sharedStoreFor(appId: string): SharedStore {
  let store = stores.get(appId)
  if (!store) {
    store = new SharedStore(appId)
    stores.set(appId, store)
  }
  return store
}

/** How long a command waits for the app's shared data, as it is now, before running with what there is. */
const DATA_WAIT_MS = 5_000

export function whenCurrent(store: SharedStore, ms = DATA_WAIT_MS): Promise<void> {
  if (store.current()) return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      unsubscribe()
      resolve()
    }
    const unsubscribe = store.subscribe(() => store.current() && done())
    const timer = setTimeout(done, ms)
  })
}

/** Test-only. */
export function clearSharedStores(): void {
  stores.clear()
}
