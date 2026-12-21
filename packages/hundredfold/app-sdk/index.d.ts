/**
 * The types of `@hundredfold/app`, the one module a Hundredfold app imports.
 *
 * Written by hand, never generated from the implementation: an app is checked against this file, so it names nothing the
 * app cannot install. See `docs/apps.md` for how each piece behaves.
 */
import type * as ReactModule from 'react'
import type { AnchorHTMLAttributes, ComponentType } from 'react'
import type { AppHost, PageHost } from './host.js'

export * from './ui.js'
export * from './host.js'

/** The dashboard's own React. */
export declare const React: typeof ReactModule

/** The gateway's verbs from the page. Server code uses `ctx.host`. */
export declare const host: PageHost

/* ── Server functions ───────────────────────────────────────────────────────────────────────────────────────────── */

/** A member of `export const server`: one JSON value in, one out. */
export type ServerFn<I = unknown, O = unknown> = (input: I, ctx: AppServerContext) => Promise<O> | O

/** Marks a server function that only timers, callbacks and other server functions can call. */
export declare function internal<F extends (input: any, ctx: AppServerContext) => unknown>(fn: F): F

/**
 * @internal Not part of the SDK. `hundredfold app check` fills this in with the type of the app it is checking.
 */
export interface __AppServer {}

/** A function's parameters as a caller of its stub passes them: the input, without `ctx`. */
type __PageArgs<A extends unknown[]> = A extends [] ? [] : A extends [infer I, ...unknown[]] ? [input: I] : [input?: A[0]]

/** @internal Not part of the SDK. Each function as a stub: the input alone, and always a promise. */
export type __ServerCalls<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => infer O ? (...args: __PageArgs<A>) => Promise<Awaited<O>> : never
}

/**
 * @internal Not part of the SDK. `export const server` as the entry file sees it: the page's stubs, then the functions
 * themselves for gateway code that passes `ctx`. The stubs come first, so a call with the input alone is always a
 * promise. `hundredfold app check` applies it to a copy of the entry file.
 */
export type __BrowserCalls<T> = __ServerCalls<T> & T

/**
 * `ctx.server`: this app's own functions, called with the input alone and the same caller. `hundredfold app check` types
 * it from the app's `server`; a plain editor does not.
 */
export type AppServerCalls = __AppServer extends { server: infer S }
  ? __ServerCalls<S>
  : Record<string, (input?: any) => Promise<any>>

/** The name of one of the app's server functions; any string in a plain editor. */
export type ServerName = __AppServer extends { server: infer S } ? keyof S & string : string

export interface AppServerContext {
  /** `dataDir` is outside the watched app folder: write files there. */
  app: { id: string; dataDir: string }
  caller: Caller
  /** `apps.settings.<id>` in `config.yaml`, read live. */
  settings: Record<string, unknown>
  log(...args: unknown[]): void
  storage: AppStorage
  host: AppHost
  timers: AppTimers
  sessions: AppSessions
  server: AppServerCalls
}

/** Who set a timer or started a side session, carried through so the app can answer. */
export type Origin = { kind: 'page' | 'cli' | 'http'; sessionId?: string }

/**
 * Who is calling. `page`, `cli` and `http` are declared by the caller and not proven: use them to route replies, never
 * to decide what a caller may do. The others are set by the gateway.
 */
export type Caller =
  | { kind: 'page' }
  | { kind: 'cli'; sessionId?: string }
  | { kind: 'http'; sessionId?: string }
  | { kind: 'timer'; timerKey: string; fireId: string; dueAt: number; lateMs: number; origin?: Origin }
  | { kind: 'session-callback'; sessionId: string; origin?: Origin }
  | { kind: 'webhook'; name: string }
  | { kind: 'background' }

/** A per-app key/value store. Values are JSON. */
export interface AppStorage {
  /** `undefined` when the key is absent. */
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  delete(key: string): Promise<void>
}

/** What a failed call from the page rejects with. */
export interface AppCallError extends Error {
  app: string
  fn: string
  /** For example `timeout`, `worker-stopped` or `backpressure`. */
  code?: string
}

/* ── Shared data ────────────────────────────────────────────────────────────────────────────────────────────────── */

export interface SharedValue<T> {
  get(): T
  /** Replaces the whole value; there is no read-modify-write. */
  set(value: T): Promise<T>
}

/** A list item: the gateway adds `id` (8 characters) and `updatedAt` (epoch ms). */
export type Item<T> = T & { id: string; updatedAt: number }

export interface SharedList<T> {
  all(): Item<T>[]
  get(id: string): Item<T> | undefined
  push(item: T): Promise<Item<T>>
  /** Changes only the fields given. */
  update(id: string, patch: Partial<T>): Promise<Item<T>>
  remove(id: string): Promise<void>
  move(id: string, toIndex: number): Promise<void>
  clear(): Promise<void>
}

export interface SharedMap<T> {
  get(key: string): T | undefined
  set(key: string, value: T): Promise<void>
  delete(key: string): Promise<void>
  entries(): [string, T][]
}

/** Declares shared data. A key is 1 to 64 of `a-z A-Z 0-9 _ -`, written as a literal. */
export declare const shared: {
  value<T>(key: string, initial: T): SharedValue<T>
  list<T>(key: string): SharedList<T>
  map<T>(key: string): SharedMap<T>
}

/** Reads shared data in a component and re-renders when it changes, from any writer. */
export declare function useShared<T>(handle: SharedValue<T>): T
export declare function useShared<T>(handle: SharedList<T>): Item<T>[]
export declare function useShared<T>(handle: SharedMap<T>): Record<string, T>

/* ── Timers ─────────────────────────────────────────────────────────────────────────────────────────────────────── */

export interface TimerInfo {
  key: string
  fn: string
  dueAt: number
  payload: unknown
  origin?: Origin
  /** It was interrupted and waits to fire again. It can share its key with an armed one. */
  interrupted?: true
}

/**
 * `fn` names a member of `export const server`. A key replaces any armed timer with the same key. `cancel(key)` removes
 * that one and an interrupted one of the key together; a call that is running is left to finish, and `list` leaves it out.
 */
export interface AppTimers {
  at(when: number | Date, fn: ServerName, payload?: unknown, opts?: { key?: string }): Promise<TimerInfo>
  after(ms: number, fn: ServerName, payload?: unknown, opts?: { key?: string }): Promise<TimerInfo>
  cancel(key: string): Promise<boolean>
  list(): Promise<TimerInfo[]>
}

/* ── Sessions ───────────────────────────────────────────────────────────────────────────────────────────────────── */

export interface SideSessionRequest {
  prompt: string
  /** `quick`: a small fast model with no tools. `agent`: a normal session. */
  preset?: 'quick' | 'agent'
  employee?: string
  model?: string
  /**
   * The server function called with a `SideSessionResult`, at least once: again, with the same `sessionId`, if a restart or
   * a stopped worker interrupted it. Never for an app that has been turned off.
   */
  callback?: ServerName
  payload?: unknown
}

export interface AppSessions {
  /** Send a message into a session. It starts a turn and is shown as from the app, never as the operator's own words. */
  message(sessionId: string, text: string): Promise<{ delivered: boolean; reason?: 'ended' | 'not-found' }>
  /** Start a side session. Returns as soon as it has started; the result arrives at `callback`. */
  start(request: SideSessionRequest): Promise<{ sessionId: string }>
}

export type SideSessionResult<P = unknown> = {
  sessionId: string
  ok: boolean
  answer?: string
  error?: string
  payload: P
}

/* ── The other exports the host reads ───────────────────────────────────────────────────────────────────────────── */

/** `export const meta`. */
export type AppMeta = {
  name?: string
  version?: string
  /** A name from the dashboard's icon set, used when the app has no `icon.svg`. */
  icon?: string
}

/** One entry of `export const settings`. */
export type SettingSpec =
  | { type: 'text' | 'url'; label: string; default?: string; help?: string }
  | { type: 'number'; label: string; default?: number; min?: number; max?: number; help?: string }
  | { type: 'boolean'; label: string; default?: boolean; help?: string }
  /** May be a `${ENV_VAR}` reference; never sent back to the browser. */
  | { type: 'secret'; label: string; help?: string }

export type SearchResult = {
  id: string
  title: string
  subtitle?: string
  /** A path under `/apps/<id>`; the full view by default. */
  path?: string
}

/** `export async function search`. */
export type AppSearch = (query: string, ctx: { signal: AbortSignal }) => Promise<SearchResult[]>

/** One entry of `export const commands`. `run` is called in the page. */
export type Command = { id: string; title: string; run: () => unknown; keywords?: string[] }

export type WebhookRequest = {
  method: string
  headers: Record<string, string>
  query: Record<string, string>
  /** The raw text. */
  body: string
  /** Set when the body is JSON. */
  json?: unknown
}

export type WebhookReply = {
  status?: number
  headers?: Record<string, string>
  body?: string | Uint8Array | object
}

/** A member of `export const webhooks`. Returning nothing answers 204. */
export type WebhookHandler = (
  req: WebhookRequest,
  ctx: AppServerContext,
) => Promise<WebhookReply | void> | WebhookReply | void

export interface AppBackgroundContext extends AppServerContext {
  /** Aborts when the task is to stop. */
  signal: AbortSignal
  /** Resolves early when the task is stopped. */
  sleep(ms: number): Promise<void>
}

/** `export const background`. The promise from `start` is the task's lifetime. */
export type AppBackground = {
  start(ctx: AppBackgroundContext): Promise<void>
  stop?(): void | Promise<void>
}

/* ── The page ───────────────────────────────────────────────────────────────────────────────────────────────────── */

/** A link to a path below the app's full view; a click opens or focuses the app's tab. */
export declare const AppLink: ComponentType<AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }>

/** Open or focus the app's tab, from code. */
export declare function openTab(path?: string): void

/** In the full view: the path below `/apps/<id>`, `/` at the top. */
export declare function useAppPath(): string
