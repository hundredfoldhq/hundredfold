/**
 * The dashboard's side of one app frame: the only way app code reaches anything in the desktop app.
 *
 * SECURITY: treat every message as written by hostile code. The broker is made for one app id, which no message can
 * change; no message carries a gateway address or a method; each name that goes into an address is checked first; and
 * each object handed to a host verb is rebuilt from the fields the SDK declares. Nothing here reaches the shell's
 * bridge except opening an http(s) link on a click.
 */
import { requestHeaderName } from '@/lib/codename'
import type { HostNotice } from '../sdk/host-bridge'
import { onHostEvent } from '../sdk/host-events'
import type { HostVerb } from '../sdk/host-permissions'
import type { PageHost } from '../sdk/host'
import { SHARED_KEY } from '../shared-store'
import { isAppId } from '../types'
import type { FrameKey, FrameRequest, FrameResponse, ToFrame } from './protocol'

export interface BrokerSocket {
  onopen: ((event: Event) => void) | null
  onmessage: ((event: MessageEvent) => void) | null
  onclose: ((event: CloseEvent) => void) | null
  onerror: ((event: Event) => void) | null
  close(): void
}

export interface BrokerDeps {
  request(path: string, init: RequestInit): Promise<Response>
  openSocket(path: string): BrokerSocket
  host: PageHost
  navigate(path: string): void
  notify(notice: HostNotice): void
  openExternal(url: string): void
  /** Whether the person is using this frame: it has the focus. A frame left in the background cannot press keys. */
  focused(): boolean
  /** Whether the person has just clicked or pressed a key. */
  activated(): boolean
  pressKey(key: FrameKey): void
  pointerDown(): void
  onLoaded(): void
  onDone(error?: string): void
}

/** A server function's name is a JavaScript identifier, so `.`, `..` and a `/` are never one. */
const FUNCTION_NAME = /^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u

const MAX_SOCKETS = 4
const MAX_EVENT_TYPES = 50

function refuse(what: string): never {
  throw new Error(`not allowed: ${what}`)
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : refuse('that argument must be a string')
}

/** A string that goes into an address as one segment: encoding it leaves `.` and `..` able to climb out. */
function segment(value: unknown): string {
  const name = text(value)
  return name === '' || name === '.' || name === '..' ? refuse(`"${name}" is not a name`) : name
}

/** Only the fields the SDK declares, so an app cannot set what the route would also accept. */
function pick<T>(value: unknown, fields: readonly (keyof T & string)[]): T {
  if (!value || typeof value !== 'object') refuse('that argument must be an object')
  const source = value as Record<string, unknown>
  return Object.fromEntries(fields.filter((field) => source[field] !== undefined).map((field) => [field, source[field]])) as T
}

type Verbs = Record<Exclude<HostVerb, 'notify'>, (host: PageHost, args: unknown[]) => Promise<unknown>>
type Arg<F> = F extends (first: infer A, ...rest: never[]) => unknown ? NonNullable<A> : never
type Arg2<F> = F extends (first: never, second: infer B) => unknown ? NonNullable<B> : never

/** Every host verb a frame may ask for. A verb added to the SDK does not type-check until it is added here. */
const VERBS: Verbs = {
  'todos.list': (host, [filter]) => host.todos.list(filter === undefined || filter === null ? undefined : pick<Arg<PageHost['todos']['list']>>(filter, ['status', 'assignee', 'rootsOnly', 'limit'])),
  'todos.create': (host, [draft]) => host.todos.create(pick<Arg<PageHost['todos']['create']>>(draft, ['title', 'body', 'department', 'parentId', 'priority'])),
  'todos.comment': (host, [todoId, body]) => host.todos.comment(segment(todoId), text(body)),
  'sessions.spawn': (host, [spawn]) => host.sessions.spawn(pick<Arg<PageHost['sessions']['spawn']>>(spawn, ['prompt', 'employee', 'engine', 'model'])),
  'employees.list': (host) => host.employees.list(),
  'notes.list': (host, [query]) => host.notes.list(query === undefined || query === null ? undefined : text(query)),
  'notes.read': (host, [path]) => host.notes.read(text(path)),
  'notes.create': (host, [draft]) => host.notes.create(pick<Arg<PageHost['notes']['create']>>(draft, ['title', 'body', 'folder'])),
  'connectors.send': (host, [connector, message]) => host.connectors.send(segment(connector), pick<Arg2<PageHost['connectors']['send']>>(message, ['channel', 'text', 'thread'])),
  'cron.jobs': (host) => host.cron.jobs(),
  'cron.runs': (host, [jobId, limit]) => {
    if (limit !== undefined && limit !== null && !Number.isInteger(limit)) refuse('the limit must be a whole number')
    return host.cron.runs(segment(jobId), (limit ?? undefined) as number | undefined)
  },
  'knowledge.search': (host, [query]) => host.knowledge.search(text(query)),
}

function noticeOf(value: unknown): HostNotice {
  const notice = pick<HostNotice>(value, ['title', 'description', 'level'])
  const level = notice.level === 'warning' || notice.level === 'error' ? notice.level : 'info'
  return { title: text(notice.title), ...(notice.description === undefined ? {} : { description: text(notice.description) }), level }
}

/** A path inside the dashboard: never another origin's. */
function dashboardPath(value: unknown): string {
  const path = text(value)
  return path.startsWith('/') && !path.startsWith('//') && !path.includes('\\') ? path : refuse(`"${path}" is not a page of the dashboard`)
}

function webAddress(value: unknown): string {
  const url = new URL(text(value))
  if (url.protocol !== 'http:' && url.protocol !== 'https:') refuse('only web links open outside the app')
  // An address some shells keep in their own window (navigation.rs).
  return url.hostname === 'tauri.localhost' ? refuse('that address is the app\u2019s own') : url.href
}

/** A dashboard key: one held with Control or Command. Never a plain key, which would reach Delete Session. */
function dashboardKey(message: Record<string, unknown>): FrameKey | null {
  const key = typeof message.key === 'string' ? message.key : ''
  const held = message.ctrlKey === true || message.metaKey === true || key === 'F1'
  if (!held || key === 'Enter' || key === 'Backspace' || key === 'Delete') return null
  return {
    key,
    code: typeof message.code === 'string' ? message.code : '',
    ctrlKey: message.ctrlKey === true,
    metaKey: message.metaKey === true,
    shiftKey: message.shiftKey === true,
    altKey: message.altKey === true,
  }
}

type Message = Record<string, unknown>
type Send = (message: ToFrame) => void

/** The requests that are answered. Each builds its own address under `base`, which is this app's. */
function requestsFor(base: string, deps: BrokerDeps): Record<FrameRequest['type'], (message: Message) => Promise<unknown>> {
  async function gateway(path: string, body: string, headers: Record<string, string> = {}): Promise<FrameResponse> {
    const response = await deps.request(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body })
    return { status: response.status, body: await response.text() }
  }

  return {
    call: async (message) => {
      const fn = text(message.fn)
      if (!FUNCTION_NAME.test(fn)) refuse(`"${fn}" is not a function name`)
      return gateway(`/call/${encodeURIComponent(fn)}`, text(message.body), { [requestHeaderName('caller-kind')]: 'page' })
    },
    write: async (message) => {
      const key = text(message.key)
      if (!SHARED_KEY.test(key)) refuse(`"${key}" is not a shared key`)
      return gateway(`/shared/${key}`, JSON.stringify(message.op ?? null))
    },
    verb: async (message) => {
      const verb = text(message.verb)
      if (!Object.hasOwn(VERBS, verb)) refuse(`there is no host verb "${verb}"`)
      return VERBS[verb as keyof Verbs](deps.host, Array.isArray(message.args) ? message.args : [])
    },
  }
}

async function answer(run: (message: Message) => Promise<unknown>, message: Message, post: Send): Promise<void> {
  const id = message.id
  if (typeof id !== 'number') return
  try {
    post({ type: 'reply', id, value: await run(message) })
  } catch (error) {
    const failed = error instanceof Error ? error : new Error(String(error))
    post({ type: 'reply', id, error: { name: failed.name, message: failed.message } })
  }
}

/** The app's own shared-data socket, and no other: the frame says only when to open and close it. */
function socketsFor(path: string, deps: BrokerDeps, post: Send) {
  const sockets = new Map<number, BrokerSocket>()

  function open(number: number): void {
    if (sockets.has(number)) return
    if (sockets.size >= MAX_SOCKETS) return post({ type: 'socket', socket: number, event: 'close' })
    const opened = deps.openSocket(path)
    sockets.set(number, opened)
    opened.onopen = () => post({ type: 'socket', socket: number, event: 'open' })
    opened.onmessage = (event) => post({ type: 'socket', socket: number, event: 'message', data: String(event.data) })
    opened.onclose = () => {
      sockets.delete(number)
      post({ type: 'socket', socket: number, event: 'close' })
    }
  }

  return {
    handle(message: Message): void {
      const number = message.socket
      if (typeof number !== 'number') return
      if (message.action === 'close') sockets.get(number)?.close()
      else if (message.action === 'open') open(number)
    },
    closeAll(): void {
      for (const opened of sockets.values()) opened.close()
      sockets.clear()
    },
  }
}

function listenersFor(post: Send) {
  const listening = new Map<string, () => void>()
  return {
    handle({ event }: Message): void {
      if (typeof event !== 'string' || listening.has(event) || listening.size >= MAX_EVENT_TYPES) return
      listening.set(event, onHostEvent(event, (frame) => post({ type: 'event', frame })))
    },
    stopAll(): void {
      for (const stop of listening.values()) stop()
      listening.clear()
    },
  }
}

/** The messages that ask the dashboard to do something in itself. */
function dashboardMessages(deps: BrokerDeps): Record<string, (message: Message) => void> {
  return {
    notify: (message) => deps.notify(noticeOf(message.notice)),
    navigate: (message) => deps.navigate(dashboardPath(message.path)),
    open: (message) => {
      if (deps.focused() && deps.activated()) deps.openExternal(webAddress(message.url))
    },
    pointer: () => deps.pointerDown(),
    key: (message) => {
      const key = dashboardKey(message)
      if (key && deps.focused()) deps.pressKey(key)
    },
    loaded: () => deps.onLoaded(),
    done: (message) => deps.onDone(typeof message.error === 'string' ? message.error : undefined),
  }
}

export function createAppBroker(appId: string, send: Send, deps: BrokerDeps) {
  if (!isAppId(appId)) throw new Error(`"${appId}" is not an app id`)
  const base = `/api/apps/${appId}`
  let disposed = false
  const post: Send = (message) => {
    if (!disposed) send(message)
  }
  const requests = requestsFor(base, deps)
  const sockets = socketsFor(`${base}/shared`, deps, post)
  const listeners = listenersFor(post)
  const messages: Record<string, (message: Message) => void> = {
    ...dashboardMessages(deps),
    call: (message) => void answer(requests.call, message, post),
    write: (message) => void answer(requests.write, message, post),
    verb: (message) => void answer(requests.verb, message, post),
    socket: sockets.handle,
    listen: listeners.handle,
  }

  return {
    receive(data: unknown): void {
      if (disposed || !data || typeof data !== 'object') return
      const message = data as Message
      const type = message.type
      if (typeof type !== 'string' || !Object.hasOwn(messages, type)) return
      try {
        messages[type]!(message)
      } catch (error) {
        console.warn(`[apps] refused a message from ${appId}:`, error instanceof Error ? error.message : error)
      }
    },
    dispose(): void {
      disposed = true
      sockets.closeAll()
      listeners.stopAll()
    },
  }
}
