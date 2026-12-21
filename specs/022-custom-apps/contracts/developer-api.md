# Developer API: Custom Apps (draft for the spec gate)

**Status**: proposal. This is the surface an app author, human or agent, writes against. Names and shapes are for review at
the gate; `/speckit-plan` settles them and records what changed. Where it assumes a gate answer, it uses the recommended
option (Q2 A: "Apps", same folder; Q3 A: one `server` object).

Everything a plugin can do today stays available: `@hundredfold/plugin-sdk`, `AREAS`, `host` verbs, `register(ctx)`. An app
file can still export `register(ctx)` for anything the named exports below do not cover.

---

## 1. A whole app, in one file

`~/.hundredfold/plugins/meal-prep/app.tsx`, the whole example app:

```tsx
import { Button, Card, CardContent, CardHeader, CardTitle, internal, shared, useShared } from '@hundredfold/app'

export const meta = { name: 'Meal prep', version: '0.1.0', icon: 'utensils' }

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

  /** Called by the timer. Not meant for the CLI, so it is marked internal. */
  stepDone: internal(async ({ id }: { id: string }, ctx) => {
    const step = await steps.update(id, { status: 'done' })
    ctx.host.notify({ title: `${step.title} is done`, level: 'success' })
    if (ctx.caller.origin?.sessionId) {
      await ctx.sessions.message(ctx.caller.origin.sessionId, `Timer finished: ${step.title}.`)
    }
  }),
}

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

// A sidebar entry to the page. Leave it out and the app has no sidebar row.
export const sidebar = { label: 'Meal prep' }

// The app's own skill: read by `hundredfold app meal-prep help`, never put in a prompt by itself.
export const skill = `
Tracks a cooking session as steps with timers.
Plan across all recipes first, then add steps in order with addStep (minutes, meal, oven).
"Start the timer" with no step named: ask which step, listing the waiting ones.
`
```

`internal` is exported by `@hundredfold/app`; it marks a server function the CLI and HTTP API will not call, while timers,
callbacks and other server functions still can.

A longer skill can live in `SKILL.md` beside the file instead of the `skill` export; having both is a load error.

---

## 2. Exports the host reads

| Export | Type | What the host does with it |
| --- | --- | --- |
| `default` | React component | The app's page, at `/apps/<id>` |
| `pages` | `Record<string, Component>` | Extra pages at `/apps/<id>/<path>` (same path grammar as plugin routes, `:param` captures) |
| `meta` | `{ name?, version?, icon? }` | Settings row and default sidebar label/icon |
| `server` | `Record<string, ServerFn>` | Server functions (section 3) |
| any `shared.*` value | `SharedValue \| SharedList \| SharedMap` | Shared data (section 4); found by type, so the export's name is free |
| `sidebar` | `{ label?, icon?, order? }` | A sidebar row to the default page |
| `Widget` | React component | A pane in the home widgets area |
| `search` | `(query, ctx) => Promise<SearchResult[]>` | Global search (section 7) |
| `commands` | `Command[]` | Command palette entries (section 7) |
| `skill` | `string` | The app's skill (or `SKILL.md`) |
| `register` | `(ctx) => void` | The existing plugin hook, for anything else (status bar chip, Todo detail section, ...) |

The page is served without the server functions: the gateway compiles the file twice. The browser build replaces every
`server.*` function with a stub that calls the gateway, and drops whatever only those functions used; the server build drops
the page and widgets. If the browser build would still reference something the server needs (a `node:` import, for
example), the app fails to load with that reason instead of shipping it.

---

## 3. Server functions

```ts
type ServerFn<I = unknown, O = unknown> = (input: I, ctx: AppServerContext) => Promise<O> | O

interface AppServerContext {
  app: { id: string; dataDir: string }     // dataDir is outside the watched folder: write files there
  caller: Caller
  settings: Record<string, unknown>         // plugins.settings.<id> in config.yaml, read live
  log(...args: unknown[]): void
  storage: PluginStorage                    // existing per-app key/value store
  host: PluginHost                          // existing typed verbs: todos, sessions, notes, connectors, cron, knowledge, notify
  timers: AppTimers                         // section 5
  sessions: AppSessions                     // section 6
  server: typeof server                     // call another of this app's functions with the same caller
}

type Caller =
  | { kind: 'page' }
  | { kind: 'cli'; sessionId?: string; employee?: string }   // sessionId present when run from inside a session
  | { kind: 'http' }
  | { kind: 'timer'; timerKey: string; dueAt: number; lateMs: number; origin?: Origin }
  | { kind: 'session-callback'; sessionId: string; origin?: Origin }

// The caller that set the timer or started the side session, carried through so the app can answer it.
type Origin = { kind: 'page' | 'cli' | 'http'; sessionId?: string }
```

Rules:

- One argument in, one value out, both JSON. Input from the CLI is built from flags (`--title Rice --minutes 20`, numbers and
  booleans parsed) or given whole with `--json '{...}'`.
- In the page, `server.fn(input)` returns a promise of the result; a thrown error rejects with
  `AppCallError { app, fn, message }`. The stack stays in the gateway log.
- Calls time out after 30 seconds (`AppCallError` with `code: 'timeout'`). Long work goes in a timer or a side session.
- `ctx` is never sent by a caller; the host fills it.
- The first line of a function's doc comment is its CLI help line; its input type, where the file is TypeScript, is printed
  as the input shape.

---

## 4. Shared data

```ts
import { shared, useShared } from '@hundredfold/app'

shared.value<T>(key: string, initial: T): SharedValue<T>
shared.list<T>(key: string): SharedList<T>
shared.map<T>(key: string): SharedMap<T>

interface SharedValue<T> {
  get(): T
  set(value: T): Promise<T>
  update(fn: (current: T) => T): Promise<T>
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
  promises: in the page they go to the gateway and come back to every tab, including the writer's.
- Writes are applied in arrival order; `update` patches only the fields given, so two people changing different fields of one
  item both win, and the same field goes to the later write.
- A cap per app on stored size (proposed 5 MB) makes an oversize write reject with the cap in the message.

---

## 5. Timers

```ts
interface AppTimers {
  at(when: number | Date, fn: keyof typeof server, payload?: unknown, opts?: { key?: string }): Promise<TimerInfo>
  after(ms: number, fn: keyof typeof server, payload?: unknown, opts?: { key?: string }): Promise<TimerInfo>
  cancel(key: string): Promise<boolean>
  list(): Promise<TimerInfo[]>
}

interface TimerInfo { key: string; fn: string; dueAt: number; payload: unknown; origin?: Origin }
```

- When due, the gateway calls `fn(payload, ctx)` with `ctx.caller.kind === 'timer'`, once. Overdue at start or on re-enable:
  called once, with `lateMs` set.
- A key replaces any armed timer with the same key. With no key, the gateway makes one up and returns it.
- `origin` is whoever's call set the timer, so the timer's function can message the session that asked.
- Per-app cap on armed timers (proposed 100); past it, `at` rejects with the cap.

---

## 6. Sessions

```ts
interface AppSessions {
  /** Send a message into a session, as if a person had typed it. Voice sessions speak it. */
  message(sessionId: string, text: string): Promise<{ delivered: boolean; reason?: 'ended' | 'not-found' }>

  /** Start a side session. Its result comes back by callback; this returns as soon as it has started. */
  start(request: {
    prompt: string
    preset?: 'quick' | 'agent'       // quick: short system prompt, no tools, cheap fast model. agent: a normal session.
    employee?: string
    model?: string
    callback?: keyof typeof server   // called with { sessionId, ok, answer?, error?, payload }
    payload?: unknown
  }): Promise<{ sessionId: string }>
}
```

`host.sessions.spawn` (existing verb) keeps working; `start` is the same with a preset and a callback.

---

## 7. Search and commands

```ts
type SearchResult = { id: string; title: string; subtitle?: string; path?: string }  // path under /apps/<id>, default the page

export async function search(query: string, ctx: { signal: AbortSignal }): Promise<SearchResult[]>
```

Runs in the gateway, so it can read shared data and storage. Answers after 300 ms are dropped for that query; at most 10
results per app are shown.

```ts
type Command = { id: string; title: string; run: () => unknown; keywords?: string[] }

export const commands: Command[] = [
  { id: 'start-next', title: 'Start next step', run: () => server.startNext({}) },
]
```

Commands run in the page; the palette shows them as "Meal prep: Start next step".

---

## 8. The command line

```
hundredfold app list [--json]                      apps with name, state and functions
hundredfold app <id> help                          the app's skill, then each function with its help line and input
hundredfold app <id> <fn> [--flag value ...]       call a function; prints its result as JSON
hundredfold app <id> <fn> --json '{"id":"a1b2"}'   the same, with the input given whole
hundredfold app <id> state [key]                   print shared data, all keys or one
hundredfold app <id> timers                        list armed timers
hundredfold app check <path-or-id>                 compile the file and list exports, without enabling it
hundredfold app new <id>                           write a starter app file
```

- Exit code 0 with the result on stdout; non-zero with one line on stderr naming the app, the function and the reason.
- An unknown app and a disabled app get the same message, as plugin routes do today.
- Run inside a session, the call carries that session's identity, so `ctx.caller.sessionId` is set without the agent passing
  anything. (The gateway already issues each session an identity, `HUNDREDFOLD_SESSION_ID` and a capability, at
  `packages/hundredfold/src/mcp/identity.ts:64`; the plan decides how the command line presents it.)

The one shared skill shipped with Hundredfold, `hundredfold-apps`, says: apps live in the plugins folder, each is one file in
the shape of section 1; run `hundredfold app list` to see them and `hundredfold app <id> help` before using one; use
`hundredfold app check` after writing one; ask the operator to turn on a new app.

---

## 9. HTTP API

For callers that are neither the page nor the command line. All under `/api/`, behind the gateway's existing auth.

| Method and path | Body | Response |
| --- | --- | --- |
| `GET /api/apps` | | `[{ id, name, version, enabled, status, error?, functions: [{ name, help }] }]` |
| `GET /api/apps/<id>` | | the row above plus `skill`, `shared: [{ key, kind }]`, `exports: [...]` |
| `POST /api/apps/<id>/call/<fn>` | the function's input as JSON | `200 { result }`; `4xx/5xx { error: { app, fn, code, message } }` |
| `GET /api/apps/<id>/shared/<key>` | | `{ key, kind, value, version }` |
| `GET /api/apps/<id>/shared` (WebSocket) | | snapshot of every key, then `{ key, op, ... , version }` per change |
| `GET /api/apps/<id>/timers` | | `TimerInfo[]` |

A caller may send `X-Hundredfold-Session` with its session identity; it becomes `ctx.caller.sessionId` only once the gateway
has checked it, as the MCP server does today.

The existing `/api/plugins/<id>/...` routes are unchanged; one-file apps serve their page through them.
