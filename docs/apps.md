# Apps

A Hundredfold app is a folder you drop into your instance home: a small program with a page in the dashboard, server functions, live shared data, timers and webhooks. There is no manifest, no install and no build step. An agent can write a working app by writing one file.

> **Error isolation, not a sandbox.** An app runs with full authority in the page and in the gateway. Its worker thread stops a stuck call from stalling Hundredfold; it does not stop the app acting as Hundredfold. Read an app before you enable one you did not write.

- [A whole app](#a-whole-app)
- [Files](#files)
- [Exports](#exports)
- [Server functions](#server-functions)
- [Settings](#settings)
- [Shared data](#shared-data)
- [Timers](#timers)
- [Sessions](#sessions)
- [The gateway's verbs](#the-gateways-verbs)
- [The dashboard](#the-dashboard)
- [Webhooks](#webhooks)
- [Background task](#background-task)
- [The command line](#the-command-line)
- [The HTTP API](#the-http-api)
- [Data](#data)

---

## A whole app

Save this as `~/.hundredfold/apps/meal-prep/app.tsx`:

```tsx
import { AppLink, Button, Card, CardContent, CardHeader, CardTitle, internal, shared, useShared, type AppServerContext } from '@hundredfold/app'

export const meta = { name: 'Meal prep', version: '0.1.0', icon: 'clock' }

type Step = { title: string; minutes: number; status: 'waiting' | 'running' | 'done'; labelled: boolean }

// Shared data: live in every open tab, in the server functions and from the command line.
export const steps = shared.list<Step>('steps')

// Server functions run in the gateway.
export const server = {
  /** Add a prep step. */
  async addStep(input: { title: string; minutes: number }, ctx: AppServerContext) {
    return steps.push({ title: input.title, minutes: input.minutes, status: 'waiting', labelled: false })
  },

  /** Start a step's timer. */
  async startStep({ id }: { id: string }, ctx: AppServerContext) {
    const step = steps.get(id)
    if (!step) throw new Error(`no step ${id}`)
    await steps.update(id, { status: 'running' })
    // Durable: it survives restarts.
    await ctx.timers.after(step.minutes * 60_000, 'stepDone', { id }, { key: `step:${id}` })
  },

  /** Called by the timer. */
  stepDone: internal(async ({ id }: { id: string }, ctx: AppServerContext) => {
    const step = await steps.update(id, { status: 'done' })
    await ctx.host.notify(`${step.title} is done`)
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

// The sidebar view. Without it, the sidebar item opens the page.
export function Panel() {
  const running = useShared(steps).filter(s => s.status === 'running')
  return (
    <div>
      {running.map(s => <div key={s.id}>{s.title}</div>)}
      <AppLink to="/">Open full view</AppLink>
    </div>
  )
}

// What `hundredfold app meal-prep help` prints above the functions.
export const skill = `
Tracks a cooking session as steps with timers.
Add steps in order with addStep (title, minutes), then start them with startStep.
`
```

Then check it, turn it on and try it:

```sh
hundredfold app check meal-prep
hundredfold app enable meal-prep
hundredfold app meal-prep addStep --title "Roast chicken" --minutes 40
hundredfold app meal-prep state steps
```

A new app starts off, so a folder you copied in never runs by itself. Turn it on with that command or in **Settings › Apps**. Every save reloads it.

---

## Files

```
~/.hundredfold/apps/meal-prep/
  app.tsx               the entry: its named exports are the app
  steps.ts              used by both halves: types, pure helpers
  printer.server.ts     gateway only: may import node: modules
  ui/StepRow.tsx        components, imported by app.tsx
  icon.svg              optional icon
  SKILL.md              optional: the app's skill, instead of the skill export
  node_modules/         optional: packages the gateway half imports; not watched
  assets/               optional: images, fonts and media for the page
```

Files in `assets/` are not private, so never put secrets or personal data there.

The folder name is the app's id: 2 to 39 lowercase letters, digits and hyphens, starting with a letter or digit. The entry may be `app.tsx`, `app.ts`, `app.jsx` or `app.js`. Imports between the app's files are relative. The ids `list`, `check`, `enable`, `disable` and `help` are reserved for the command line: an app with one fails to load.

`check` is strict in every kind of file. In TypeScript, annotate `ctx` as `AppServerContext`; in `.js` and `.jsx`, say the same in JSDoc: `/** @param {import('@hundredfold/app').AppServerContext} ctx */`.

The gateway compiles the app twice: one half for the page, one for the gateway. Code the page loads may import only `@hundredfold/app`, `react`, `react/jsx-runtime` and the app's own files. A file named `*.server.ts` or `*.server.tsx` is gateway only: if the page would reach it, directly or through other files, the app fails to load and the error names the chain of imports. The same goes for `node:` modules.

`@hundredfold/app` is the one SDK. It exports `React`, the dashboard's UI components (`Badge`, `Button`, `Card`, `Dialog`, `DropdownMenu`, `Icon`, `Input`, `ScrollArea`, `Select`, `Skeleton`, `Switch`, `Tabs`, `Textarea`, `Tooltip` and their parts), `host`, and the helpers on this page.

---

## Exports

Every export is optional. An app that does not export something does not have it.

| Export | What it is |
| --- | --- |
| `default` | The full view: a tab at `/apps/<id>` |
| `Panel` | The view in the workspace sidebar |
| `meta` | `{ name?, version?, icon? }` for the sidebar item, tab and Settings row |
| `server` | Server functions |
| any `shared.*` value | Shared data; the export's name is free |
| `webhooks` | Webhook handlers |
| `background` | A long-running task: `{ start(ctx), stop() }` |
| `search` | Global search results |
| `commands` | Command palette entries |
| `skill` | The app's skill, a string (or a `SKILL.md` file) |
| `settings` | Settings, drawn as a form |

### Write described exports as literals

The gateway describes an app without running it, so `meta`, `settings`, `skill`, the shared handles, `commands` (their `id`, `title` and `keywords`; `run` may be any function), `webhooks` and `server` must be literals written in the entry file:

```ts
export const server = { async addStep(input: { title: string }) { /* ... */ } }   // yes

const functions = { /* ... */ }
export const server = functions                                                    // no: the app fails to load
```

A variable, a spread or a re-export fails the load, naming the export.

A `server` member is a function, `internal(fn)`, or the name of one (`server = { done }`). A named function must be declared in the entry or imported from a `.server` file; from any other file the load fails, because the page could import that file and carry the body. The page calls it as `server.done(...)`: a page that calls `done` itself fails the load.

Write every function inside the literal. Writing to `server` anywhere else fails the load, and a function added through another name (`const s = server; s.extra = ...`) can't be called, while its code reaches the browser.

### Top-level code runs in both halves

Put gateway-only setup, such as reading a file or opening a client, in a `.server` file or inside a `server`, `search`, `webhooks` or `background` function. `check` flags top-level calls in files the page can reach.

Everything the entry exports ships to the page, apart from `server`, `search`, `webhooks`, `background`, `settings`, `skill` and the functions they name. Do not export a helper that only the gateway should have; without the `export`, a helper only server code uses is dropped.

---

## Server functions

A server function takes one argument and returns one value, both JSON. It runs in the gateway.

```ts
export const server = {
  /** Put portions of a meal in the freezer. */
  async freeze({ meal, portions }: { meal: string; portions: number }, ctx: AppServerContext) {
    // ...
  },
}
```

- The first line of the doc comment is the function's command-line help. The input type you wrote is printed as its input shape.
- The names `help`, `state`, `timers`, `webhooks` and `purge` are reserved for the command line: a function with one fails to load the app.
- The page calls `server.freeze({ meal, portions })` and gets a promise, whether or not the function is `async`. A thrown error rejects with an `AppCallError` carrying `app`, `fn` and `message`; the stack stays in the gateway log.
- A call times out after 30 seconds (`code: 'timeout'`). Put long work in a timer or a side session.
- `internal(fn)` marks a function that only timers, callbacks and other server functions can call. The page gets no stub for it, and the call route refuses it.

### `ctx`

The host fills the second argument; a caller never sends it.

| Field | What it is |
| --- | --- |
| `app` | `{ id, dataDir }`. Write files in `dataDir`: it is outside the watched folder |
| `caller` | Who is calling |
| `settings` | The app's settings, read live |
| `log(...values)` | A line in the gateway log, `logs/gateway.log` in the instance home. A plain function, with no levels |
| `storage` | A private key/value store: `get`, `set`, `delete`; values are JSON, each at most 256 KB |
| `host` | [The gateway's verbs](#the-gateways-verbs) |
| `timers` | [Timers](#timers) |
| `sessions` | [Sessions](#sessions) |
| `server` | This app's other functions, called with the same caller |

From gateway code (a webhook, timer, background task or another function), call another function as `ctx.server.name(input)`. Calling `server.name(input)` directly type-checks but passes no `ctx`, so the function fails as soon as it touches one; `check` flags it as `server-call-needs-ctx`.

`ctx.caller.kind` is `page`, `cli`, `http`, `timer`, `session-callback`, `webhook` or `background`. A `cli` or `http` caller may carry the `sessionId` it ran in; `timer` and `session-callback` carry the `origin` that set them up. `page`, `cli` and `http` are declared by the caller and not proven: use them to route a reply, never to decide what a caller may do.

### Where it runs

Each enabled app's gateway code runs in a worker thread of its own, started when first needed. Calls run concurrently. A call that passes its time limit stops the worker: other calls running there fail with `code: 'worker-stopped'` and are not run again, since they may have had effects. A timer it interrupted fires again, the background task restarts, and the next call gets a fresh worker. After an edit, new calls run the new code at once while running ones finish on the old.

---

## Settings

```ts
export const settings = {
  printerUrl: { type: 'url', label: 'Label printer address', help: 'Checked by the background task' },
}
// In gateway code: ctx.settings.printerUrl
```

A setting's `type` is `text`, `url`, `number` (with optional `min` and `max`), `boolean` or `secret`; each has a `label` and may have `help`, and all but `secret` may have a `default`. **Settings › Apps** draws the form and stores the values under `apps.settings.<id>` in `config.yaml`. A secret may be written as `${ENV_VAR}` and is never sent back to the browser.

---

## Shared data

Data that every open tab, the server functions and the command line see, and that changes live.

```ts
export const steps = shared.list<Step>('steps')
export const freezer = shared.map<FreezerEntry>('freezer')
export const cookSession = shared.value<CookSession>('session', { startedAt: null })
```

| Kind | Reads | Writes |
| --- | --- | --- |
| `value` | `get()` | `set(value)` replaces the whole value |
| `list` | `all()`, `get(id)` | `push(item)`, `update(id, patch)`, `remove(id)`, `move(id, toIndex)`, `clear()` |
| `map` | `get(key)`, `entries()` | `set(key, value)`, `delete(key)` |

In a component, `useShared(handle)` reads it and re-renders on every change: a value gives the value, a list gives its items, a map gives an object.

- A key is 1 to 64 of `a-z A-Z 0-9 _ -`, written as a literal, and belongs to this app.
- Declare every handle in the entry file as `export const name = shared...`. A handle that is not exported, or is made in another file, fails the load, and so do two handles with one key.
- A key keeps its first kind. Declaring it as another one fails the load until you use another key or purge the app's data.
- A list item gets an 8-character `id` and an `updatedAt` time when pushed.
- Reads are synchronous. Writes are promises that settle when the gateway has applied them.
- In gateway code what a read returns is frozen, so assigning to it throws. Change data through the handle.
- Writes apply in the order they arrive. `update` changes only the fields you give, so two people changing different fields of one item both win; the same field goes to the later write.
- An app may store 5 MB. One `value`, list item or map entry is at most 256 KB. A write past a cap rejects with the cap in the message.

Shared data survives restarts and edits. `hundredfold app <id> state` prints it all, `state <key>` one key; a key you renamed or removed keeps its data and is still listed.

---

## Timers

```ts
await ctx.timers.at(endsAt, 'stepDone', { id }, { key: `step:${id}` })
await ctx.timers.after(60_000, 'stepDone', { id })
await ctx.timers.cancel(`step:${id}`)
await ctx.timers.list()
```

The function named is called with the payload and `ctx.caller.kind === 'timer'`.

- **Delivery is at least once.** If the gateway stops while the function runs, it is called again after start with the same `ctx.caller.fireId`. Make its effects safe to repeat.
- A timer overdue at start, or when the app is turned back on, fires with `ctx.caller.lateMs` set.
- A key replaces any armed timer with the same key. Without one, the gateway makes one up and returns it.
- `list()` gives the timers still to fire. One that was interrupted and waits to fire again is marked `interrupted: true`, and can share its key with an armed one: one `cancel(key)` removes both, and `at` or `after` with that key replaces both. A call that is running is not listed, and finishes whatever you cancel.
- `ctx.caller.origin` is whoever's call set the timer, so the function can message the session that asked. A webhook and the background task have nobody to answer, so what they set has no `origin`.
- A function that throws is not retried: the firing is done, and the error goes to the log and the app's row in Settings.
- The command line lists timers but cannot cancel one. To let someone cancel, write a function that calls `ctx.timers.cancel(key)`.
- An app may have 100 armed timers.
- A payload is capped at 256 KB of JSON: `at` and `after` reject past it.

---

## Sessions

```ts
// Say something into a session. It starts a turn as a person's message would, and voice sessions speak the answer.
const sent = await ctx.sessions.message(sessionId, 'Timer finished.')
if (!sent.delivered) ctx.log(sent.reason)          // 'ended' or 'not-found'

// Start a side session; its answer comes back to a server function.
await ctx.sessions.start({ preset: 'quick', prompt, callback: 'swapReady', payload: { id } })
```

`preset: 'quick'` uses a short system prompt, no tools and a small fast model (`apps.sessions.quickModel`), and is archived after its callback; on an engine that cannot drop tools it is a plain session. `preset: 'agent'` is a normal session, with `employee` and `model` if you give them. The callback receives a `SideSessionResult`: `{ sessionId, ok, answer?, error?, payload }`.

A side session's `prompt` and `payload` are each capped at 256 KB, and `start` rejects past it. An answer or error longer than that is cut, and ends with a line saying so.

A message is never taken for the operator's own words: the agent and the chat are told which app sent it.

**The callback is called at least once.** A result waits while the app cannot run, and a callback that a restart or a stopped worker interrupted is called again with the same `sessionId`, so make its effects safe to repeat. A callback that throws is not called again, and the error shows on the app's row. An app that is turned off gets no result, then or later. A side session that is stopped, reset, deleted, or cut off with nothing to resume it has failed, and the callback gets `ok: false`. Deleting the app's data with `purge` also drops the callbacks of side sessions still running for it.

---

## The gateway's verbs

In gateway code, `ctx.host` acts on the instance. Every verb is a promise.

| | |
| --- | --- |
| `todos` | `list(filter?)`, `create(draft)`, `comment(todoId, body)` |
| `sessions` | `spawn({ prompt, employee?, engine?, model? })` |
| `employees` | `list()` |
| `notes` | `list(query?)`, `read(path)`, `create(draft)` |
| `connectors` | `send(connector, { channel, text, thread? })` |
| `cron` | `jobs()`, `runs(jobId, limit?)` |
| `knowledge` | `search(query)` |
| `notify` | `notify(message, level?)`: a dashboard notice; never rejects |

The page has its own `host`, imported from `@hundredfold/app`: the same verbs, plus `state`, `onEvent` and `navigate`. Use server functions and these rather than calling the gateway's API yourself; `check` flags a direct call.

---

## The dashboard

Every enabled app with a full view or a panel gets a sidebar item on the desktop and an entry on the phone.

- Pressing the sidebar item opens the panel, or folds it if it is open. Without a `Panel`, it opens the full view as a tab. Dragging the item into the tab area opens the full view.
- On the phone there is no sidebar: the entry opens the full view, or the panel full screen when there is no full view.
- The panel and the full view are drawn inside padding, so an app needs none of its own at the edge.
- `<AppLink to="/">` is a link to the full view; a path below it works too. `openTab(path?)` does the same from code, and `useAppPath()` gives the full view the path below `/apps/<id>`. It looks like a link unless you give it a look of your own: `<Button asChild><AppLink to="/">Open full view</AppLink></Button>` draws it as a button.

### Search and commands

```ts
export async function search(query: string, ctx: { signal: AbortSignal }) {
  return [{ id: 'curry', title: 'Chicken curry', subtitle: '4 portions', path: '/freezer' }]
}

export const commands = [{ id: 'start-next', title: 'Start next step', run: () => server.startNext({}) }]
```

`search` runs in the gateway, in the dashboard's global search, and reads your shared data; its `ctx` has only the `signal`. Every app is asked at once, and an answer after 300 ms is dropped for that query: the signal aborts, and your worker carries on. A search still running after 30 s is like any call past its deadline: the worker is ended, and it counts towards unstable. An app that is off, failing or unstable is not asked. At most 10 results are shown; titles are cut at 200 characters and subtitles at 300. `path` is below `/apps/<id>`, and picking the result opens your full view there; a path that leaves the app is ignored.

Commands run in the page; the palette shows them as "Meal prep: Start next step". Listing them loads nothing: your code is fetched when one is run, and an error in `run` is shown as a notice naming the app. In the installed app, where app code cannot run yet, a command opens the app's "Open in the browser" message instead.

### Icon and placement

Draw `icon.svg` with a 24x24 `viewBox` in `currentColor`, so it follows the theme. It is drawn as an image, so nothing in it runs or loads. An icon that uses `currentColor`, or names no colour, is drawn as one solid shape in the theme's colour: make cut-outs transparent, not white. One with its own colours keeps them. One over 16 KB, or that the browser cannot draw, is not used. Neither is one with a DOCTYPE or entity, more than 8 `<use>` elements or more than 16 `url()` references, which could freeze the dashboard; the app's row in Settings says so. That is a guard against accidents, not a security boundary: should a file still freeze the tab, run `hundredfold app disable <id>` from a shell and reload. Only an app that is on has its icon drawn. Without it, `meta.icon` names a glyph from the dashboard's icon set: `activity`, `bell`, `calendar`, `check`, `check-circle`, `chevron-down`, `chevron-right`, `clock`, `external-link`, `file`, `filter`, `folder`, `inbox`, `info`, `link`, `list`, `mail`, `message`, `play`, `plus`, `refresh`, `search`, `settings`, `sparkles`, `star`, `tag`, `trash`, `user`, `users`, `warning`, `x` or `zap`.

Where an app sits is the operator's choice, never the app's. It is set in Settings, or in `config.yaml`, where an app is `app:<id>`:

```yaml
navigation:
  sidebar: [chat, todos, app:meal-prep, calendar]    # desktop; anything not listed follows
  bottomBar: [chat, app:meal-prep, todos, calendar]  # phone: the first four, then More
  more: [settings, org, cron, notes]                 # the phone's More screen
```

---

## Webhooks

```ts
export const webhooks = {
  /** Called by the label printer when a label is out. */
  async printed(req: WebhookRequest, ctx: AppServerContext) {
    const { stepId } = req.json as { stepId: string }
    await steps.update(stepId, { labelled: true })
    return { status: 204 }
  },
}
```

Each webhook has a secret address, `<gateway>/hooks/<app id>/<name>/<secret>`, that needs no login. `hundredfold app <id> webhooks` and **Settings › Apps › Webhooks** show it (masked there until you reveal it) and rotate it; rotating stops the old address at once. A wrong secret, an unknown app and a disabled one all answer 404.

- A webhook's name is 1 to 64 letters, digits, `_` or `-`.
- The request has `method`, `headers`, `query`, the raw `body` (1 MB at most) and, for a JSON body, `json`. The handler's `ctx` has everything a server function has; `ctx.caller` is `{ kind: 'webhook', name }`.
- Return `{ status?, headers?, body? }`: an object body is sent as JSON, a string or bytes as given. Returning nothing answers 204. A thrown error answers 500 with no detail; the detail goes to the log.
- The handler gets the body and headers as they were sent, so it can check a signature; masking applies only to what is logged, kept or shown.
- The address is on the gateway's own origin, so a reply cannot set a cookie or run as a page there. Every reply is sent with `Content-Security-Policy: sandbox`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`. Of the headers you return, `Content-Type`, `Content-Disposition`, `Content-Language`, `Cache-Control` (`no-store` if you return none), `Expires`, `ETag`, `Last-Modified`, `Location`, `Retry-After`, `Allow` and `X-` headers a proxy does not act on are passed; any other is left out and named in the log.
- An app takes 60 calls a minute (429 past it, one of which per minute is kept in the history), and each has the 30 second limit.
- The last 100 calls of each webhook are kept for 14 days, bodies cut at 64 KB, headers that carry a credential (`Authorization`, `Cookie` and the like) masked: in Settings, or `hundredfold app <id> webhooks --history <name>` (`--json` adds headers, query and body). A webhook's secret is written to no log, notice or history, where it shows as `***` even if a caller sends it back. A reverse proxy in front of the gateway keeps its own access log, which you have to configure yourself.

---

## Background task

```ts
export const printer = shared.value<{ online: boolean; checkedAt: number }>('printer', { online: false, checkedAt: 0 })

/** Whether the label printer answers. */
async function reachable(url: string) {
  return fetch(url, { method: 'HEAD' }).then(reply => reply.ok, () => false)
}

export const background = {
  async start(ctx: AppBackgroundContext) {
    while (!ctx.signal.aborted) {
      await printer.set({ online: await reachable(ctx.settings.printerUrl as string), checkedAt: Date.now() })
      await ctx.sleep(30_000)        // resolves early when the task is stopped
    }
  },
  stop() {},                         // optional: release what start() opened
}
```

It starts when the app is turned on and when the gateway starts, and stops when the app is turned off or edited (then starts again on the new code) and when the gateway stops. The promise `start` returns is the task's lifetime. On stop, `ctx.signal` aborts and the gateway waits 5 seconds, or 2 when the gateway itself is stopping. If `start` throws, or settles while the app is still on, the task restarts with a delay from 1 second, doubling; after 5 restarts it stays down and Settings says so.

---

## The command line

```
hundredfold app list [--json]                      apps with name, state and functions
hundredfold app <id> help                          the app's skill, then each function with its help and input
hundredfold app <id> <fn> [--flag value ...]       call a function; prints its result as JSON
hundredfold app <id> <fn> --json '{"id":"a1b2"}'   the same, with the input given whole
hundredfold app <id> state [key]                   print shared data
hundredfold app <id> timers                        list timers still to fire
hundredfold app check <path-or-id> [--json]        compile, type-check and lint; does not enable the app
hundredfold app enable <id> | disable <id>         turn an app on or off
hundredfold app <id> webhooks [--rotate <name>] [--history <name>] [--json]
hundredfold app <id> purge --yes                   delete the app's data, not its files or settings
```

With `--flag value`, the value is a number, a boolean or text: a list or object needs `--json`, so `--ingredients '["rice"]'` arrives as a string. A failed command exits non-zero with one line naming the app, the function and the reason. Run inside a session, a call carries that session's id as `ctx.caller.sessionId`.

### `check`

`check` compiles both halves, type-checks every file in strict TypeScript against `@hundredfold/app`'s types, lints with Hundredfold's app rules, and lists the exports. It does not enable the app or run its code, and exits non-zero on any error. Each problem is one line: file, line and column, the rule or TypeScript code, and what is wrong. Lint problems come first, then type errors, then the exports, one line for each function, shared handle, webhook, command and setting, and the error count. This is a real run on a copy of the example with three mistakes (a timer naming a function that does not exist, a page component importing a `.server` file, and a string where a number goes), the lines after `exports:` trimmed:

```
app.tsx:71:33  error  hundredfold-app/timer-function-exists  timer names "stepDon", which is not a server function
ui/StepRow.tsx:4:1  error  hundredfold-app/no-server-import  imports ../printer.server into browser code
app.tsx:71:33  error  TS2345  Argument of type '"stepDon"' is not assignable to parameter of type '"addStep" | "finishStep" | "freeze" | "startNext" | "startStep" | "stepDone" | "suggestSwap" | "swapReady"'.
app.tsx:209:56  error  TS2322  Type 'string' is not assignable to type 'number'.
exports: default, Panel, server(6), search, commands(1), webhooks(1), background, settings(1), skill, meta, cookSession, freezer, printer, steps
...
4 errors
```

A compile failure (the app cannot be split, or the page reaches a gateway-only file) stops `check` at that one error, as it stops the app loading. `--json` prints the same as `{ ok, errors, exports, description, skipped, notes }`.

`typescript`, `@types/react`, `@types/node` and `oxlint` are optional dependencies. If `@types/node` is missing the type-check still runs, with every `node:` module typed `any`, and `check` adds `note: @types/node is not installed: Node modules are not type-checked`. If another is not installed, `check` prints `skipped: type-check, typescript is not installed` (or `skipped: lint, oxlint is not installed`) in place of that part's problems: a skipped part is not a passed one.

The lint rules, all under `hundredfold-app/`:

| Rule | Flags |
| --- | --- |
| `shared-key-literal` | a key of `shared.list`, `shared.map` or `shared.value` that is not a string literal |
| `shared-key-unique` | a shared data key used twice in one file |
| `server-shape` | a `server` that is not an object of functions, or a member taking more than an input and `ctx` |
| `timer-function-exists` | `ctx.timers.at`, `ctx.timers.after` or a side session's `callback` naming a function `server` does not have |
| `no-server-import` | browser code importing a `.server` file |
| `no-gateway-fetch` | `fetch`, `WebSocket` or `EventSource` to the gateway's own `/api/`: a relative `/api/` path, `location.origin`, or a loopback address on the gateway's port. An app's own files are allowed: `/api/apps/<id>/assets/<path>`, with no `..` in the path |
| `no-internal-in-browser` | the page calling `server.fn` where `fn` is `internal(...)` |
| `server-call-needs-ctx` | gateway code calling `server.fn(input)` without `ctx` |
| `no-top-level-effects` | a call at the top level of the entry or any file the page can load, other than `shared.*(...)`, `internal(...)` and React's `createContext`, `memo`, `forwardRef` and `lazy` (imported from `react`, or as `React.memo` and so on); a call nested in their arguments is judged on its own |

Reserved app ids and function names, a shared handle the entry does not export and two handles with one key are refused when the app loads, so `check` reports them as a load error.

A compile failure stops an app loading. A type or lint error does not, but shows on its row in **Settings › Apps**. Get `check` clean.

`check` is the source of truth for types. An editor running plain TypeScript on the file may flag page calls to `server.*` as missing an argument: it sees your `(input, ctx)` functions, not the one-argument stubs the page gets. If a function uses the value it gets back from `ctx.server`, give that function a return type, or TypeScript cannot infer it (TS7023).

---

## The HTTP API

Any client with the gateway's login can use an app. Call a function with the input as the JSON body:

```
POST /api/apps/<id>/call/<fn>      200 { "result": ... }
                                   4xx/5xx { "error": { "app", "fn", "code", "message" } }
```

An internal or unknown function answers 404, as does a disabled app. Other routes read and change shared data (`GET` and `POST /api/apps/<id>/shared/<key>`, and a WebSocket at `/api/apps/<id>/shared` that sends a snapshot and then every change), list apps (`/api/apps`) and timers (`/api/apps/<id>/timers`). Send `X-Hundredfold-Session-Id` to set `ctx.caller.sessionId`; it is a hint, not proof.

---

## Data

An app's shared data, storage, timers, webhook secrets and history, and its data folder, stay when you disable or edit it. `hundredfold app <id> purge --yes` deletes them, so its webhooks get new addresses, and drops the callbacks of side sessions still running for the app.
