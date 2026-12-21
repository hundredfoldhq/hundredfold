import { authFetch } from '@/lib/auth'
import { gatewayTransport, type GatewaySocketConnection } from '@/lib/gateway-transport'

/**
 * The page's live copy of one app's shared data (contract section 4).
 *
 * The gateway holds the data. The page opens `GET /api/apps/<id>/shared` as a socket, receives a snapshot and then one
 * change per write, in order, each carrying the app-wide `version`. A change that skips a version means one was missed,
 * so the socket is reopened for a fresh snapshot. Writes are `POST` operations and never touch the copy: they come back
 * over the socket to every tab, the writer's included. A store belongs to the app, not to a build, so a view that is
 * reloaded after an edit finds its data where it was.
 */
export type SharedKind = 'value' | 'list' | 'map'

export type SharedItem = Record<string, unknown> & { id: string; updatedAt: number }

export interface SharedEntry {
  kind: SharedKind
  value: unknown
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

export const SHARED_KEY = /^[A-Za-z0-9_-]{1,64}$/

function defaultDeps(): SharedStoreDeps {
  return {
    openSocket: (path) => gatewayTransport().openSocket(path),
    post: (path, body) => authFetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    schedule: (run, ms) => {
      const timer = setTimeout(run, ms)
      return () => clearTimeout(timer)
    },
  }
}

function applyChange(entries: Record<string, SharedEntry>, change: Change): Record<string, SharedEntry> {
  const current = entries[change.key]
  const next = (kind: SharedKind, value: unknown): Record<string, SharedEntry> => ({ ...entries, [change.key]: { kind, value } })
  const list = (): SharedItem[] => (current?.kind === 'list' && Array.isArray(current.value) ? (current.value as SharedItem[]) : [])
  const map = (): Record<string, unknown> => (current?.kind === 'map' && current.value && typeof current.value === 'object' ? (current.value as Record<string, unknown>) : {})
  switch (change.op) {
    case 'set':
      return next(current?.kind ?? 'value', change.value)
    case 'push': {
      const items = list()
      const at = Number.isInteger(change.index) && change.index >= 0 && change.index <= items.length ? change.index : items.length
      return next('list', [...items.slice(0, at), change.item, ...items.slice(at)])
    }
    case 'update':
      return next('list', list().map((item) => (item.id === change.id ? { ...item, ...(change.patch as object), updatedAt: change.updatedAt } : item)))
    case 'remove':
      return next('list', list().filter((item) => item.id !== change.id))
    case 'move': {
      const items = [...list()]
      const from = items.findIndex((item) => item.id === change.id)
      if (from === -1) return entries
      const [moved] = items.splice(from, 1)
      items.splice(Math.max(0, Math.min(change.toIndex, items.length)), 0, moved!)
      return next('list', items)
    }
    case 'clear':
      return next('list', [])
    case 'mapSet':
      return next('map', { ...map(), [change.mapKey]: change.value })
    case 'mapDelete': {
      const { [change.mapKey]: _gone, ...rest } = map()
      return next('map', rest)
    }
  }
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
      this.socket = null
      if (this.refs > 0) this.reconnectSoon()
    }
  }

  private disconnect(): void {
    this.cancelReconnect?.()
    this.cancelReconnect = null
    const socket = this.socket
    this.socket = null
    if (socket) {
      socket.onmessage = null
      socket.onclose = null
      socket.close()
    }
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
    const socket = this.socket
    this.socket = null
    if (socket) {
      socket.onmessage = null
      socket.onclose = null
      socket.close()
    }
    if (this.refs > 0) this.connect()
  }

  private receive(from: unknown, raw: string): void {
    if (from !== this.socket) return
    let frame: { type?: unknown } & Record<string, unknown>
    try {
      frame = JSON.parse(raw) as typeof frame
    } catch {
      console.warn(`[apps] ${this.appId} received an unreadable shared-data frame`)
      return
    }
    if (frame.type === 'snapshot' && typeof frame.version === 'number' && frame.data && typeof frame.data === 'object') {
      this.entries = Object.fromEntries(
        Object.entries(frame.data as Record<string, { kind?: unknown; value?: unknown }>)
          .filter(([, entry]) => entry && (entry.kind === 'value' || entry.kind === 'list' || entry.kind === 'map'))
          .map(([key, entry]) => [key, { kind: entry.kind as SharedKind, value: entry.value }]),
      )
      this.version = frame.version
      this.snapshotSeen = true
      this.emit()
      return
    }
    const change = frame as unknown as Change
    if (typeof change.key !== 'string' || typeof change.op !== 'string' || typeof change.version !== 'number') return
    // Nothing is applied before the snapshot it builds on.
    if (!this.snapshotSeen || change.version <= this.version) return
    if (change.version !== this.version + 1) {
      this.resync()
      return
    }
    this.entries = applyChange(this.entries, change)
    this.version = change.version
    this.emit()
  }

  /** Sends one operation. Settles when the gateway has applied it; the change itself arrives over the socket. */
  async write(key: string, op: SharedOp): Promise<{ item?: SharedItem }> {
    const response = await this.deps.post(`/api/apps/${encodeURIComponent(this.appId)}/shared/${encodeURIComponent(key)}`, op)
    const body = (await response.json().catch(() => null)) as { item?: SharedItem; error?: unknown } | null
    if (!response.ok) {
      const error = body?.error
      const message = typeof error === 'string' ? error : (error as { message?: unknown } | undefined)?.message
      throw new Error(typeof message === 'string' && message ? message : `the gateway answered ${response.status}`)
    }
    return { item: body?.item }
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

/** Test-only. */
export function clearSharedStores(): void {
  stores.clear()
}
