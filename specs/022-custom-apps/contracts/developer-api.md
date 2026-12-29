# Developer API: Custom Apps (draft for the spec gate)

**Status**: proposal. This is the surface an app author, human or agent, writes against. Names and shapes are for review at
the gate; `/speckit-plan` settles them and records what changed. Where it assumes an open gate answer, it uses the
recommended option where the spec left one. All gate questions are answered (spec, Questions for the gate).

Apps replace plugins (spec Decision 1). `@hundredfold/app` is the only SDK; `@hundredfold/plugin-sdk`, `AREAS` and
`register(ctx)` are removed with the plugin host.

---

## 1. A whole app

`~/.hundredfold/apps/meal-prep/app.tsx`, cut down. The full example, with its data contract written out (every shared
key's shape, every function's input and output, and what the host derives: the describe response, CLI output and live
messages), is [example-meal-prep.md](example-meal-prep.md).

```tsx
import { AppLink, Button, Card, CardContent, CardHeader, CardTitle, internal, shared, useShared } from '@hundredfold/app'

export const meta = { name: 'Meal prep', version: '0.1.0', icon: 'clock' }

type Step = {
  title: string
  minutes: number
  meal: string | null
  oven: boolean
  status: 'waiting' | 'running' | 'done'
  endsAt: number | null
}

// Shared data: one list, keyed "steps", scoped to this app. Live in every tab, the server and the CLI.
export const steps = shared.list<Step>('steps')
// What is in the freezer, by meal name. Search reads it.
export const freezer = shared.map<{ portions: number; cookedOn: string }>('freezer')

// Server functions: run in the gateway. The page calls them as `server.addStep(...)`; the CLI as
// `hundredfold app meal-prep addStep --title ... --minutes 40`. The doc comment is the CLI help.
export const server = {
  /** Add a prep step. `oven` marks steps that need the oven. */
  async addStep(input: { title: string; minutes: number; meal?: string; oven?: boolean }) {
    return steps.push({ title: input.title, minutes: input.minutes, meal: input.meal ?? null,
      oven: !!input.oven, status: 'waiting', endsAt: null })
  },

  /** Start a step's timer. */
  async startStep({ id }: { id: string }, ctx) {
    const step = steps.get(id)
    if (!step) throw new Error(`no step ${id}`)
    const endsAt = Date.now() + step.minutes * 60_000
    await steps.update(id, { status: 'running', endsAt })
    // Durable: survives restarts. Remembers who asked, so stepDone can tell them.
    await ctx.timers.at(endsAt, 'stepDone', { id }, { key: `step:${id}` })
    return { endsAt }
  },

  /** Start the first waiting step. */
  async startNext(_input: {}, ctx) {
    const next = steps.all().find(s => s.status === 'waiting')
    if (!next) return null
    return ctx.server.startStep({ id: next.id })
  },

  /** Called by the timer. Internal: no browser stub, and the call route refuses it. */
  stepDone: internal(async ({ id }: { id: string }, ctx) => {
    // Timers are at least once; a retry after a crash carries the same fireId. Finishing twice is harmless here.
    const step = await steps.update(id, { status: 'done' })
    await ctx.host.notify(`${step.title} is done`, 'info')
    const sessionId = ctx.caller.kind === 'timer' ? ctx.caller.origin?.sessionId : undefined
    if (sessionId) await ctx.sessions.message(sessionId, `Timer finished: ${step.title}.`)
  }),
}

// Global search. Runs in the gateway, like `server`, and is never sent to the browser.
export async function search(query: string) {
  const q = query.toLowerCase()
  return freezer.entries()
    .filter(([meal]) => meal.toLowerCase().includes(q))
    .map(([meal, f]) => ({ id: meal, title: meal, subtitle: `${f.portions} portions, frozen ${f.cookedOn}` }))
}

// Palette entries. Run in the page.
export const commands = [{ id: 'start-next', title: 'Start next step', run: () => server.startNext({}) }]

// The page, at /apps/meal-prep.
export default function MealPrep() {
  const list = useShared(steps)
  return (
    <Card>
      <CardHeader><CardTitle>Meal prep</CardTitle></CardHeader>
      <CardContent>
        {list.map(step => (
          <div key={step.id}>
            {step.title} · {step.status}
            {step.status === 'waiting' && <Button onClick={() => server.startStep({ id: step.id })}>Start</Button>}
          </div>
        ))}
      </CardContent>
    </Card>
  )
}

// The panel: what the workspace sidebar shows when the app's rail item is pressed. Leave it out and pressing the item
// opens the full view (the default export) as a tab instead.
export function Panel() {
  const running = useShared(steps).filter(s => s.status === 'running')
  return (
    <div>
      {running.map(s => <div key={s.id}>{s.title}</div>)}
      <AppLink to="/">Open full view</AppLink>
    </div>
  )
}

// The app's own skill: read by `hundredfold app meal-prep help`, never put in a prompt by itself.
export const skill = `
Tracks a cooking session as steps with timers.
Plan across all recipes first, then add steps in order with addStep (minutes, meal, oven).
"Start the timer" with no step named: ask which step, listing the waiting ones.
`
```

`internal` is exported by `@hundredfold/app`. It marks a server function that only timers, callbacks and other server
functions can call: the browser gets no stub for it, and the call route refuses it whoever the request says it is from.

`@hundredfold/app` carries over what the plugin SDK exported (React, the UI primitives `Button`, `Card`, `Input`, `Dialog`, `Select`, `Tabs`, ...,
`Icon`, `host`) plus the app helpers in this document. It is the one import specifier added to the page loader.

A longer skill can live in `SKILL.md` beside the file instead of the `skill` export; having both is a load error.

---

## 1a. Files

```
<instance home>/apps/meal-prep/
  app.tsx               entry: its named exports are the app (section 2)
  steps.ts              shared by both halves: types, pure helpers
  printer.server.ts     gateway-only: may import node: modules; the browser build refuses to include it
  ui/StepRow.tsx        browser components, imported by app.tsx
  icon.svg              optional icon (section 8a)
  SKILL.md              optional: the app's skill, instead of the skill export
  node_modules/         optional: packages the gateway half imports; never watched
```

The entry file may be `app.tsx`, `app.ts`, `app.jsx` or `app.js`. Imports between the app's files are relative. Browser
code may import only `@hundredfold/app`, `react`, `react/jsx-runtime` and the app's own non-`.server` files.

---

## 2. Exports the host reads

| Export | Type | What the host does with it |
| --- | --- | --- |
| `default` | React component | The full view: a tab with the address `/apps/<id>` (and below; the component reads the rest of the path with `useAppPath()`) |
| `Panel` | React component | The app's view in the workspace sidebar, opened from its rail item (section 7a) |
| `meta` | `{ name?, version?, icon? }` | Name on the rail item, tab and Settings row; `icon` is a name from the app's icon set, used when there is no `icon.svg` |
| `server` | `Record<string, ServerFn>` | Server functions (section 3) |
| any `shared.*` value | `SharedValue \| SharedList \| SharedMap` | Shared data (section 4); found by type, so the export's name is free |
| `webhooks` | `Record<string, WebhookHandler>` | Webhooks (section 7b); run in the gateway |
| `background` | `{ start(ctx), stop() }` | The app's background task (section 7c); runs in the gateway |
| `search` | `(query, ctx) => Promise<SearchResult[]>` | Global search (section 7); runs in the gateway |
| `commands` | `Command[]` | Command palette entries (section 7) |
| `skill` | `string` | The app's skill (or `SKILL.md`) |
| `settings` | `Record<string, SettingSpec>` | The app's settings, drawn as a form in Settings › Apps (section 3a) |

**Write described exports as literals.** The gateway describes an app without running it (research R1a), so `meta`,
`settings`, `skill`, the shared handles, `commands` (their `id`, `title` and `keywords`; `run` may be any function),
`webhooks` and `server` must be literals written in the entry file: `export const server = { ... }`, not a variable, a
spread or a re-export. Anything else fails the load with the export named. Function help is the first line of the doc
comment; the input shape is printed from the parameter's type as written (a type alias in the same file is expanded).

A `server` member is a function, `internal(function)`, or the name of one. A named function is declared in the entry file or
imported from a `.server` file; from any other file it fails the load, because the page may import that file and would
carry the body. In the page, call it as `server.fn(...)`: a page that calls the named function itself fails the load.

**Top-level code runs in both halves.** Gateway-only setup (reading a file, opening a client) goes in a `.server` file or
inside a gateway export; `check` flags top-level calls in browser-reachable files.

Every enabled app with a full view or a panel gets a rail item (desktop) and an entry on the phone; where it sits is the
operator's (section 8a). The gateway compiles the file twice. Four exports run in the gateway: `server`, `search`,
`webhooks` and `background`. The browser build replaces each non-internal `server` function with a stub that calls the
gateway, removes internal ones and the other three, and drops whatever only they used. The gateway build drops the full
view, `Panel` and `commands`. If the browser build would still reference
something only the gateway may have (a `node:` import, for example), the app fails to load with that reason instead of
shipping it. Doing this needs a parser the gateway does not have today (spec Decision 7). In the gateway build
`@hundredfold/app` resolves to the gateway's own implementation of shared data and `internal`; UI imports are gone by then.

---

## 3. Server functions

```ts
type ServerFn<I = unknown, O = unknown> = (input: I, ctx: AppServerContext) => Promise<O> | O

interface AppServerContext {
  app: { id: string; dataDir: string }     // dataDir is outside the watched folder: write files there
  caller: Caller
  settings: Record<string, unknown>         // apps.settings.<id> in config.yaml, read live
  log(...args: unknown[]): void
  storage: AppStorage                       // per-app key/value store (the plugin store, carried over)
  host: AppHost                             // the plugin host verbs, carried over: todos, sessions, notes, connectors, cron, knowledge, notify
  timers: AppTimers                         // section 5
  sessions: AppSessions                     // section 6
  server: AppServerCalls                    // this app's other functions as stubs: input only, Promise<Awaited<O>>; same caller
}

interface AppStorage {                       // per-app key/value store over app_kv; values are JSON, each at most 256 KB:
                                             // set() rejects a larger one before it leaves the worker
  get(key: string): Promise<unknown>         // undefined when absent
  set(key: string, value: unknown): Promise<void>
  delete(key: string): Promise<void>
}

interface AppHost {                          // the plugin host verbs, carried over; each is a promise in the worker
  todos: { list(filter?: TodoFilter): Promise<Todo[]>; create(draft: TodoDraft): Promise<Todo>; comment(todoId: string, body: string): Promise<TodoComment> }
  sessions: { spawn(request: SpawnRequest): Promise<SessionSummary> }
  employees: { list(): Promise<Employee[]> }
  notes: { list(query?: string): Promise<NoteSummary[]>; read(path: string): Promise<NoteDocument>; create(draft: NoteDraft): Promise<NoteDocument> }
  connectors: { send(connector: string, message: ConnectorMessage): Promise<void> }
  cron: { jobs(): Promise<CronJob[]>; runs(jobId: string, limit?: number): Promise<Record<string, unknown>[]> }
  knowledge: { search(query: string): Promise<KnowledgeHit[]> }
  notify(message: string, level?: 'info' | 'warning' | 'error'): Promise<void>   // a dashboard notice; never rejects
}
// The record types are declared in packages/hundredfold/app-sdk/host.d.ts.

// page, cli and http are declared by the caller and not proven (spec Decision 9): use them to route replies, never to
// decide what a caller may do. timer, session-callback, webhook and background are set by the gateway itself.
type Caller =
  | { kind: 'page' }
  | { kind: 'cli'; sessionId?: string }                      // sessionId present when run from inside a session
  | { kind: 'http'; sessionId?: string }
  | { kind: 'timer'; timerKey: string; fireId: string; dueAt: number; lateMs: number; origin?: Origin }
  | { kind: 'session-callback'; sessionId: string; origin?: Origin }
  | { kind: 'webhook'; name: string }
  | { kind: 'background' }

// The caller that set the timer or started the side session, carried through so the app can answer it.
type Origin = { kind: 'page' | 'cli' | 'http'; sessionId?: string }
```

Rules:

- One argument in, one value out, both JSON. Input from the CLI is built from flags (`--title Rice --minutes 20`, numbers and
  booleans parsed) or given whole with `--json '{...}'`.
- In the page, `server.fn(input)` returns a promise of the result; a thrown error rejects with
  `AppCallError { app, fn, message }`. The stack stays in the gateway log.
- Calls time out after 30 seconds (`AppCallError` with `code: 'timeout'`). Timers have the same limit. Long work goes in the background task or a side session.
- `ctx` is never sent by a caller; the host fills it.
- The first line of a function's doc comment is its CLI help line; its input type, where the file is TypeScript, is printed
  as the input shape.

---

## 3a. Where server code runs, and settings

Everything that runs in the gateway (`server`, `search`, `webhooks`, `background`) runs in a worker thread of the app's
own (spec Decision 8, FR-035), started on first need. `ctx` is the same; its calls to shared data, storage, timers,
sessions and host verbs go to the gateway by message, so they are all promises except reads of shared data, which the
worker keeps a live copy of. Calls run concurrently in the worker. A call past its time limit stops the worker: other
calls running there fail with `code: 'worker-stopped'` (they are not run again, since they may have had effects), a timer
it interrupted fires again with the same `fireId`, the background task restarts, and the next call gets a fresh worker.
A slow `search` is aborted, not stopped. After an edit, new calls run on the new code at once while running ones finish
on the old. More than 256 unanswered `ctx` requests wait in the worker; past 10,000 they reject with
`code: 'backpressure'`.

```ts
type SettingSpec =
  | { type: 'text' | 'url'; label: string; default?: string; help?: string }
  | { type: 'number'; label: string; default?: number; min?: number; max?: number; help?: string }
  | { type: 'boolean'; label: string; default?: boolean; help?: string }
  | { type: 'secret'; label: string; help?: string }        // may be a ${ENV_VAR} reference; never sent back to the browser

export const settings = {
  printerUrl: { type: 'url', label: 'Label printer address', help: 'Where the background task checks the printer' },
}
// In gateway code: ctx.settings.printerUrl, read live; settings are Record<string, unknown>, so narrow before use.
```

---

## 4. Shared data

```ts
import { shared, useShared } from '@hundredfold/app'

shared.value<T>(key: string, initial: T): SharedValue<T>
shared.list<T>(key: string): SharedList<T>
shared.map<T>(key: string): SharedMap<T>

interface SharedValue<T> {
  get(): T
  set(value: T): Promise<T>                        // replaces the whole value; there is no read-modify-write op
}

type Item<T> = T & { id: string; updatedAt: number }

interface SharedList<T> {
  all(): Item<T>[]
  get(id: string): Item<T> | undefined
  push(item: T): Promise<Item<T>>                  // id generated by the gateway, 8 characters
  update(id: string, patch: Partial<T>): Promise<Item<T>>
  remove(id: string): Promise<void>
  move(id: string, toIndex: number): Promise<void>
  clear(): Promise<void>
}

interface SharedMap<T> {
  get(key: string): T | undefined
  set(key: string, value: T): Promise<void>
  delete(key: string): Promise<void>
  entries(): [string, T][]
}

// In a component: re-renders when the data changes, from any writer.
function useShared<T>(handle: SharedValue<T>): T
function useShared<T>(handle: SharedList<T>): Item<T>[]
function useShared<T>(handle: SharedMap<T>): Record<string, T>
```

- Keys are scoped to the app: `steps` in `meal-prep` is stored as `meal-prep/steps`. A key is 1 to 64 of `a-z A-Z 0-9 _ -`.
- The same handle works in the page and the server. Reads are synchronous everywhere (the page holds a live copy). Writes are
  promises: in the page they are sent as ops to `POST /api/apps/<id>/shared/<key>` and come back over the socket to every
  tab, including the writer's; the promise settles when the gateway has applied the op.
  A read straight after an awaited write returns the new value, in the page as in the server: the page settles the promise
  once its live copy has the change (after 5 seconds without it, anyway, since the write has been applied).
- Writes are applied in arrival order; `update` patches only the fields given, so two people changing different fields of one
  item both win, and the same field goes to the later write.
- A cap per app on stored size (5 MB, and 256 KB for one `shared.value`, list item or map entry) makes an oversize write
  reject with the cap in the message.

---

## 5. Timers

```ts
interface AppTimers {
  at(when: number | Date, fn: keyof typeof server, payload?: unknown, opts?: { key?: string }): Promise<TimerInfo>
  after(ms: number, fn: keyof typeof server, payload?: unknown, opts?: { key?: string }): Promise<TimerInfo>
  cancel(key: string): Promise<boolean>
  list(): Promise<TimerInfo[]>
}

interface TimerInfo { key: string; fn: string; dueAt: number; payload: unknown; origin?: Origin; interrupted?: true }
```

- When due, the gateway calls `fn(payload, ctx)` with `ctx.caller.kind === 'timer'`. Delivery is at least once: once while
  the gateway stays up; if it stops while the function runs, the function is called again after start with the same
  `fireId`, so it can skip work it already did. Overdue at start or on re-enable: called with `lateMs` set.
- A key replaces any armed timer with the same key. With no key, the gateway makes one up and returns it.
- `cancel(key)` cancels the armed timer of that key, and one that was interrupted and waits to fire again; `at` and
  `after` replace the same ones. A call that is running is left to finish.
- `list()`, the timers route and `hundredfold app <id> timers` give what `cancel` can cancel: armed timers, and ones
  waiting to fire again, marked `interrupted: true`. Such a one can share its key with an armed one, and one
  `cancel(key)` removes both.
- `origin` is whoever's call set the timer, so the timer's function can message the session that asked. A webhook's
  handler and the background task have nobody to answer, so what they set has none.
- A function that throws is not retried: the firing counts as done, and the error goes to the gateway log and the app's
  row in Settings. Retries are only for a firing a crash interrupted.
- Per-app cap on armed timers (proposed 100); past it, `at` rejects with the cap.
- A `payload` is capped at 256 KB of JSON; past it, `at` and `after` reject, naming the verb and the limit.

---

## 6. Sessions

```ts
interface AppSessions {
  /** Send a message into a session. It starts a turn as a person's message would, and voice sessions speak the answer.
   *  The session and the chat show it came from the app, by name; it is never taken for the operator's own words. */
  message(sessionId: string, text: string): Promise<{ delivered: boolean; reason?: 'ended' | 'not-found' }>

  /** Start a side session. Its result comes back by callback; this returns as soon as it has started. */
  start(request: {
    prompt: string
    preset?: 'quick' | 'agent'       // quick: short system prompt, no tools, a small fast model (apps.sessions.quickModel),
                                     // low effort, archived after its callback; a plain session on engines that cannot drop
                                     // tools (research R11). agent: a normal session, with `employee` and `model` if given.
    employee?: string
    model?: string
    callback?: keyof typeof server   // called with a SideSessionResult
    payload?: unknown
  }): Promise<{ sessionId: string }>
}
```

```ts
type SideSessionResult<P = unknown> = { sessionId: string; ok: boolean; answer?: string; error?: string; payload: P }
```

- The callback follows the timers' rule: at least once. A result waits while the app can't run, and a callback that a
  restart or a worker stop interrupted is called again with the same `sessionId`. A function that throws is not retried,
  and the error goes to the log and the app's row. A disabled app gets none, then or later.
- A side session that is stopped, reset, deleted, or cut off with nothing to resume it has failed: `ok: false`.
- Deleting the app's data (`purge`) also drops the callbacks of side sessions still running for it.

`host.sessions.spawn` (existing verb) keeps working; `start` is the same with a preset and a callback.

`prompt` and `payload` are each capped at 256 KB of JSON; past it, `start` rejects, naming the verb and the limit. An
answer (or error) past the same cap is cut before it is kept for the callback, and ends with a line saying it was cut.

---

## 7. Search and commands

```ts
type SearchResult = { id: string; title: string; subtitle?: string; path?: string }  // path under /apps/<id>, default the page

export async function search(query: string, ctx: { signal: AbortSignal }): Promise<SearchResult[]>
```

Runs in the gateway, so it can read shared data (its `ctx` has only the signal, so no storage). Answers after 300 ms are dropped for that query; at most 10
results per app are shown.

```ts
type Command = { id: string; title: string; run: () => unknown; keywords?: string[] }

export const commands: Command[] = [
  { id: 'start-next', title: 'Start next step', run: () => server.startNext({}) },
]
```

Commands run in the page; the palette shows them as "Meal prep: Start next step".

---

## 7a. Panel and full view

```ts
// In a panel or anywhere in the app's UI:
<AppLink to="/">Open full view</AppLink>          // a real link (href /apps/<id>/); a click opens or focuses the app's tab
<AppLink to="/session/today">Today</AppLink>     // a path below the full view
openTab(path?: string): void                     // the same from code, e.g. after a button press
useAppPath(): string                             // in the full view: the path below /apps/<id>, '/' at the top
```

- Pressing the rail item opens the panel in the sidebar, or folds it if it is open (as Calendar does). No `Panel`: it opens
  or focuses the full view's tab.
- Dragging the rail item into the tab area opens the full view, as for Calendar and Todos.
- On the phone there is no sidebar: the app's entry opens the full view, or the panel full screen when there is no full
  view.

---

## 7b. Webhooks

```ts
type WebhookRequest = {
  method: string
  headers: Record<string, string>  // names in lower case, values as sent
  query: Record<string, string>    // a repeated name keeps its last value
  body: string                     // the bytes sent, read as UTF-8; 1 MB at most
  json?: unknown                   // parsed when the body is JSON
}
type WebhookReply = { status?: number; headers?: Record<string, string>; body?: string | Uint8Array | object }
type WebhookHandler = (req: WebhookRequest, ctx: AppServerContext) => Promise<WebhookReply | void> | WebhookReply | void

// From the full example (example-meal-prep.md), where Step has `labelled` and `printer` is a shared value.
export const webhooks = {
  /** Called by the label printer when a label is out. */
  async printed(req, ctx) {
    const { stepId } = req.json as { stepId: string }
    await steps.update(stepId, { labelled: true })     // the same shared data the page and CLI see
    return { status: 204 }
  },
}
```

- Address (spec FR-038): `POST|GET|PUT|... <gateway>/hooks/<app id>/<webhook name>/<secret>`. Hundredfold
  makes the secret; Settings and `hundredfold app <id> webhooks` show the full address and rotate it. It is answered
  before the login gate and CORS, with any method, `OPTIONS` included.
- A webhook's name is 1 to 64 of `A-Za-z0-9_-`, since it is a segment of the address; any other is a load error.
- `ctx.caller` is `{ kind: 'webhook', name }`. The handler has everything a server function has: shared data, storage,
  timers, sessions, host verbs.
- **What the handler gets** is what the caller sent: `body` and `headers` are not masked or altered, credentials
  included, so a signature over the payload can be checked. A body that is UTF-8 reads back byte for byte; other bytes
  are replaced, as `body` is text.

**The handler's reply.** Returning nothing answers 204. `status` is 200 to 599, default 200. An object `body` is sent as
JSON (`application/json`), a string or bytes as given (`text/plain; charset=utf-8` and `application/octet-stream` unless
the reply names a type). A 204 or 304 has no body. A reply of any other shape answers 500.

The address is on the gateway's own origin, so a reply cannot set a cookie there or run as a page of the dashboard.
Every `/hooks/` answer, the gateway's own too, carries:

- `Content-Security-Policy: sandbox`
- `X-Content-Type-Options: nosniff`
- `Referrer-Policy: no-referrer` (the address holds the secret)

A handler cannot change these, and no CORS header is ever sent. `Cache-Control` is `no-store` unless the handler
returns one. Of the headers a handler returns, only these are passed on:

- `Content-Type`, `Content-Disposition`, `Content-Language`
- `Cache-Control`, `Expires`, `ETag`, `Last-Modified`
- `Location`, `Retry-After`, `Allow`
- any `X-` header, except `X-Accel-*`, `X-Sendfile`, `X-Lighttpd-*`, `X-Reproxy-*`, `X-Frame-Options` and
  `X-Content-Type-Options`

Every other header is left out (`Set-Cookie`, `Clear-Site-Data`, `Content-Security-Policy`, `Service-Worker-Allowed`,
`Access-Control-*` and the hop-by-hop headers among them), as is a name or value that is not valid in HTTP. The names of
the headers left out, not their values, are logged.

**The gateway's own answers**, each `{ "error": string }`:

| Status | When |
| --- | --- |
| 404 | a wrong secret, an unknown or disabled app, an unknown webhook, an app that does not load or is unstable: all the same answer. A wrong or unknown address starts no worker and no build, and none of these starts a worker |
| 413 | a body over 1 MB, counted as it arrives |
| 429 | past 60 calls a minute for the app, with `Retry-After: 60`; a wrong secret does not count |
| 500 | the handler threw; the detail goes to the log |
| 503 | the app's worker stopped, including a module that throws as the worker loads it |
| 504 | the handler passed the 30 second call cap |

**History** (spec FR-039): Settings › Apps › the app › Webhooks, or
`hundredfold app <id> webhooks --history <name> [--json]`. A call with a right secret that reaches the app is kept, its
credential headers masked and its body cut at 64 KB. Of the calls refused by the rate cap, one a minute for each webhook
is kept, without its body, so a flood cannot push out the real calls.

**Credential headers.** Every header the gateway itself accepts as a credential or as proof of who is asking is masked,
and `Proxy-Authorization` with them: any session may read a history. They are:

- `Authorization`, `Proxy-Authorization`, `Cookie`
- `Cf-Access-Jwt-Assertion`, `Cf-Access-Client-Id`, `Cf-Access-Client-Secret`
- `X-Hundredfold-Session-Capability`, `X-Hundredfold-Caller-Session`, `X-Hundredfold-Bootstrap-Grant`,
  `X-Hundredfold-Hook-Secret`, `X-Hundredfold-Act-As`, `X-Hundredfold-Delivery`, in every spelling the gateway accepts

A header the gateway starts to accept joins the list.

**The secret** is written to no log, notice or history row: where a caller sends it back, it is stored and shown as
`***`. This applies only to what is kept or shown, never to what the handler gets.

---

## 7c. Background task

```ts
export const background = {
  async start(ctx: AppBackgroundContext) {   // the promise is the task's lifetime: settling or throwing ends it
    while (!ctx.signal.aborted) {
      await printer.set({ online: await reachable(ctx.settings.printerUrl as string), checkedAt: Date.now() })
      await ctx.sleep(30_000)                // resolves early when the task is stopped
    }
  },
  stop() {},                                 // optional: release anything start() opened
}
```

- Started when the app is enabled and when the gateway starts; stopped when it is disabled or edited (then started again
  on the new code) and when the gateway stops. `ctx.signal` aborts on stop; the gateway waits 5 seconds (2 when the
  gateway itself is stopping), then moves on.
- A crash (a throw, or `start` settling while the app is still on) restarts it with backoff from 1 second, doubling; after
  5 restarts it stays down and Settings says so.
- `ctx.caller` is `{ kind: 'background' }`; the context also has `signal` and `sleep(ms)`. `printer` above is the full
  example's shared value.

---

## 8. The command line

```
hundredfold app list [--json]                      apps with name, state and functions
hundredfold app <id> help                          the app's skill, then each function with its help line and input
hundredfold app <id> <fn> [--flag value ...]       call a function; prints its result as JSON
hundredfold app <id> <fn> --json '{"id":"a1b2"}'   the same, with the input given whole
hundredfold app <id> state [key]                   print shared data, all keys or one
hundredfold app <id> timers                        list timers still to fire
hundredfold app check <path-or-id> [--json]       compile both halves, type-check (strict, against @hundredfold/app's
                                                   types) and lint (Hundredfold's app rules on oxlint); list exports;
                                                   exit non-zero on any error. Does not enable the app.
hundredfold app enable <id> | disable <id>         turn an app on or off; any agent may, no approval
hundredfold app <id> webhooks [--rotate <name>] [--history <name>] [--json]
                                                   list webhook addresses; rotate one's secret; show a webhook's calls
hundredfold app <id> purge --yes                   delete the app's data (shared data, storage, timers, webhook
                                                   secrets and history, its data folder); not its files or settings
```

- App ids `list`, `check`, `enable`, `disable` and `help`, and server function names `help`, `state`, `timers`, `webhooks`
  and `purge`, are reserved: the grammar above would shadow them. Either is a load error naming the reserved name.
- Exit code 0 with the result on stdout; non-zero with one line on stderr naming the app, the function and the reason.
- An unknown app and a disabled app get the same message, as plugin routes did.
- Run inside a session, the command reads `HUNDREDFOLD_SESSION_ID` and the gateway token, which every session's shell already
  has, and sends the id as `X-Hundredfold-Session-Id`, the header sessions already send
  (`packages/hundredfold/src/sessions/context.ts:929`). `ctx.caller.sessionId` is then set without the agent passing
  anything. It is a hint, not proof: the command line does not send the session capability (spec Decision 9).

Hundredfold ships a `create-app` skill (spec FR-015): apps live in `<instance home>/apps/<id>/`, in the shape of sections 1
and 1a; write them, run `hundredfold app check` until it is clean, `hundredfold app enable <id>`, then try every export
(open it, call its functions, fire its webhooks); draw a small `icon.svg` (24x24 view box, `currentColor`). The
instance's root instructions carry one line pointing at `hundredfold app list`, `hundredfold app <id> help` and the skill
(spec FR-042).

Check output, one problem per line, then the exports:

```
app.tsx:42:7  error  hundredfold-app/timer-function-exists  timer names "stepDon", which is not a server function
ui/StepRow.tsx:3:1  error  hundredfold-app/no-server-import  imports ../printer.server.ts into browser code
app.tsx:88:12  error  TS2345  Argument of type 'string' is not assignable to parameter of type 'number'.
exports: default, Panel, server(6), search, commands(1), webhooks(1), background, settings(1), skill, meta
3 errors
```

---

## 8a. Icon and placement

```
<instance home>/apps/meal-prep/
  app.tsx
  icon.svg        optional: 24x24 viewBox, drawn in currentColor so it follows the theme; capped at 16 KB
  SKILL.md        optional: instead of the skill export
```

The icon is drawn as an image, so nothing in it runs or loads. One that uses `currentColor`, or names no colour, is drawn
as one solid shape in the theme's colour: make cut-outs transparent, not white. One with its own colours keeps them. One
with a DOCTYPE or entity, more than 8 `<use>` elements or more than 16 `url()` references is not served, and the app's
row says so. An app that is off shows its named icon.

Placement is the operator's, never the app's: an app cannot put itself on the bottom bar or reorder the sidebar. It lives
in `config.yaml`, and Settings edits the same keys:

```yaml
navigation:
  sidebar: [chat, todos, app:meal-prep, calendar, notes, org, cron, settings]   # desktop rail; anything not listed follows, in default order
  bottomBar: [chat, app:meal-prep, todos, calendar]                             # phone: first four, then More; extras go to More
  more: [settings, org, cron, notes]                                            # phone More screen order; anything not listed follows
apps:
  settings:
    meal-prep: { }
```

Built-in items are named by a stable id (`chat`, `todos`, `calendar`, ...); apps as `app:<id>`. Unknown entries are skipped.

## 9. HTTP API

What the app's page, Settings › Apps and the `hundredfold app` command call, and what any other client may call. All under
`/api/apps/`, behind the gateway's existing auth, except `/hooks/` (section 7b). **Authority** (research R10): *any* =
the operator or any capability-bound session; *operator* = refused to capability-bound sessions with 403. Unknown and
disabled apps answer 404 alike wherever the app's code would run (call, shared, `client.js`, hooks). On top of the table,
department-scoped sessions are refused all app routes, because `ctx.host` is unscoped.

| Method and path | Who | Body | Response |
| --- | --- | --- | --- |
| `GET /api/apps` | any | | `AppRow[]` (below) |
| `GET /api/apps/<id>` | any | | `AppRow` plus `skill`, `exports: string[]`, `shared: [{ key, kind }]` |
| `POST /api/apps/<id>/call/<fn>` | any | the function's input as JSON | `200 { result }`; `4xx/5xx { error: { app, fn, code, message } }`; internal and unknown functions 404 alike |
| `POST /api/apps/<id>/enabled` | any | `{ enabled: boolean }` | `200 AppRow` |
| `GET /api/apps/<id>/client.js?build=<hash>` | any | | the browser half, `text/javascript`, cacheable by `build` |
| `GET /api/apps/<id>/assets/<path>` | any, and a caller with no identity (the login gate still applies) | | a file under the app's `assets/`, of an allowed type and never a dotfile, with `Cross-Origin-Resource-Policy: same-origin`; not private |
| `GET /api/apps/<id>/icon.svg` | any | | the icon's bytes, at most 16 KB, with a CSP that runs nothing (research R14); the dashboard draws it as an image; 404 when absent, oversize or past the limits of section 8a |
| `GET /api/apps/<id>/shared` (WebSocket) | any | | `{ type: 'snapshot', version, data: { [key]: { kind, value, unset? } } }`, then one `SharedChange` per change; `unset: true` marks a value never written, which a page reads as its own code's initial value |
| `GET /api/apps/<id>/shared/<key>` | any | | `{ key, kind, value, version }` |
| `POST /api/apps/<id>/shared/<key>` | any | one op: `{ op: 'set', value }`, `{ op: 'push', item }`, `{ op: 'update', id, patch }`, `{ op: 'remove', id }`, `{ op: 'move', id, toIndex }`, `{ op: 'clear' }`, `{ op: 'mapSet', mapKey, value }`, `{ op: 'mapDelete', mapKey }` | `200 { version, item? }` (`item` for `push` and `update`); `409` kind mismatch; `413` past the size cap |
| `GET /api/apps/<id>/timers` | any | | `TimerInfo[]` |
| `GET /api/apps/<id>/settings` | any | | `{ schema: Record<string, SettingSpec>, values: Record<string, unknown \| { set: boolean, envRef?: string }> }`; a secret is never returned |
| `PUT /api/apps/<id>/settings` | operator | `{ values: Record<string, unknown> }`; a secret left out is kept | `200` as GET; `400 { error, key }` for an unknown key or a wrong type |
| `GET /api/apps/<id>/webhooks` | any | | `[{ name, help, url, createdAt }]` (`url` holds the secret) |
| `POST /api/apps/<id>/webhooks/<name>/rotate` | operator | | `{ name, url }` |
| `GET /api/apps/<id>/webhooks/<name>/calls[?limit=]` | any | | `[{ id, at, method, status, durationMs, error? }]`, newest first |
| `GET /api/apps/<id>/webhooks/<name>/calls/<callId>` | any | | the call with `headers` (masked), `query`, `body`, `bodyTruncated` |
| `DELETE /api/apps/<id>/data` | operator | | `204` |
| `POST /api/apps/<id>/reveal` | operator | | `204`; opens the folder on the gateway's desktop, as plugins did |

Two routes outside `/api/apps/` serve the one-time notice an instance that had plugins shows once apps have replaced them.
Department-scoped sessions are refused both.

| Method and path | Who | Body | Response |
| --- | --- | --- | --- |
| `GET /api/notices/plugins-removed` | any | | `{ pending: boolean, docsUrl: string }`; `pending` is false on an instance that never had plugins |
| `DELETE /api/notices/plugins-removed` | operator | | dismisses the notice for good; `200` as GET |

```ts
type AppRow = {
  id: string; name: string; version?: string; enabled: boolean
  status: 'ok' | 'error' | 'disabled'; error?: string; warnings: string[]
  build?: string                                   // hash of the browser half; changes on every rebuild
  icon: { svg: boolean; name?: string }            // svg: fetch icon.svg; else meta.icon from the icon set
  hasPage: boolean; hasPanel: boolean
  commands: { id: string; title: string; keywords?: string[] }[]
  functions: { name: string; help?: string; input?: string }[]   // internal ones are not listed
  webhooks: { name: string; help?: string }[]
  background: null | { state: 'running' | 'stopped' | 'crashed' | 'given-up'; restarts: number; error?: string }
  hasSettings: boolean
}
```

Live change messages carry the app-wide `version`, one higher per change, so a client that misses one reloads the snapshot:

```ts
type SharedChange =
  | { key: string; op: 'set'; value: unknown; version: number }                          // value
  | { key: string; op: 'push'; item: Item<unknown>; index: number; version: number }     // list
  | { key: string; op: 'update'; id: string; patch: object; updatedAt: number; version: number }
  | { key: string; op: 'remove'; id: string; version: number }
  | { key: string; op: 'move'; id: string; toIndex: number; version: number }
  | { key: string; op: 'clear'; version: number }
  | { key: string; op: 'mapSet'; mapKey: string; value: unknown; version: number }       // map
  | { key: string; op: 'mapDelete'; mapKey: string; version: number }
```

**Global search.** `GET /api/search/global` gains `apps: [{ appId, name, results: SearchResult[] }]` beside its existing
groups, one entry per enabled app with `search` that answered within 300 ms, at most 10 results each.

**Events** (on the gateway's existing event stream, `packages/gateway-events`): `apps:changed { id?: string }` after a scan,
build, enable, disable or error, and `app:notice { appId, message, level }` for `ctx.host.notify`. They replace
`plugins:changed` and `plugin:notice`. On `apps:changed` the dashboard refetches the list and remounts any open view whose
`build` changed (research R13).

Who is calling travels in headers, never in the body, which is only the function's input. `X-Hundredfold-Caller-Kind` is
`page` (the browser stub sends it) or `cli` (the `hundredfold app` command sends it); anything else, or none, is `http`.
`X-Hundredfold-Session-Id`, when sent, becomes `ctx.caller.sessionId`. Both are hints, not proof (spec Decision 9).

`/api/plugins/*` is removed in phase 9.
