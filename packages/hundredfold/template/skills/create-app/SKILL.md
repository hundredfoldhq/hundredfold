---
name: create-app
description: Build or change an app, a small dashboard page with server functions, live shared data, timers and webhooks
---

# Create App Skill

## Trigger

This skill activates when someone asks {{portalName}} to build, change or fix an app. Using an existing app needs no skill: `hundredfold app list` shows them and `hundredfold app <id> help` explains one.

## Where apps live

One folder per app: `$HUNDREDFOLD_HOME/apps/<id>/`; `$HUNDREDFOLD_HOME` defaults to `~/.hundredfold`. The id is 2 to 39 lowercase letters, digits and hyphens, starting with a letter or digit. `list`, `check`, `enable`, `disable` and `help` are reserved: the app fails to load.

| File | What it is |
|---|---|
| `app.tsx` | The entry (`app.ts`, `app.jsx`, `app.js` also work). Its named exports are the app. |
| other files | Imported by relative path. |
| `*.server.ts` | Gateway only: may use `node:` modules. The page must never reach it, directly or through another file. |
| `icon.svg` | Optional, 16 KB at most: a 24x24 view box drawn in `currentColor`. |
| `SKILL.md` | Optional: the app's own skill, instead of the `skill` export. Not both. |

The page may import only `@hundredfold/app`, `react`, `react/jsx-runtime` and the app's own files. There is one SDK, `@hundredfold/app`; gateway code may also import packages from the app's own `node_modules/`.

## An app

Every export is optional. Keep the annotations: `check` is strict, and an unannotated `ctx` fails it. In `.js` and `.jsx`, write them as JSDoc.

```tsx
import {
  AppLink, Button, Input, React, internal, openTab, shared, useAppPath, useShared,
  type AppBackgroundContext, type AppServerContext, type SideSessionResult, type WebhookRequest,
} from '@hundredfold/app'

export const meta = { name: 'Reminders', version: '0.1.0', icon: 'bell' }

export const settings = {
  sourceUrl: { type: 'url', label: 'Feed address', help: 'Checked every minute' },
}

type Note = { text: string; done: boolean; hint: string }
export const notes = shared.list<Note>('notes')
export const tags = shared.map<number>('tags')
export const state = shared.value<{ online: boolean }>('state', { online: false })

export const server = {
  /** Add a note. The first line of this comment is the command-line help. */
  async add(input: { text: string; minutes?: number }, ctx: AppServerContext) {
    const note = await notes.push({ text: input.text, done: false, hint: '' })
    if (input.minutes) await ctx.timers.after(input.minutes * 60_000, 'ring', { id: note.id }, { key: note.id })
    return note
  },
  /** Ask an agent for a hint. The answer arrives on the note. */
  async hint({ id }: { id: string }, ctx: AppServerContext) {
    const prompt = `One line of advice for: ${notes.get(id)?.text}`
    return ctx.sessions.start({ preset: 'quick', prompt, callback: 'hinted', payload: { id } })
  },
  ring: internal(async ({ id }: { id: string }, ctx: AppServerContext) => {
    const note = await notes.update(id, { done: true })
    await ctx.host.notify(note.text, 'info')
    const asker = ctx.caller.kind === 'timer' ? ctx.caller.origin?.sessionId : undefined
    if (!asker) return
    const sent = await ctx.sessions.message(asker, `Reminder: ${note.text}`)
    if (!sent.delivered) ctx.log(`reminder not delivered: ${sent.reason}`)
  }),
  hinted: internal(async (result: SideSessionResult<{ id: string }>) => {
    await notes.update(result.payload.id, { hint: result.answer ?? result.error ?? '' })
  }),
}

export const webhooks = {
  /** Add the note another service posts. */
  async incoming(req: WebhookRequest, ctx: AppServerContext) {
    const { text } = req.json as { text: string }
    await ctx.server.add({ text })
    return { status: 204 }
  },
}

export const background = {
  async start(ctx: AppBackgroundContext) {
    while (!ctx.signal.aborted) {
      const url = ctx.settings.sourceUrl as string | undefined
      if (url) await state.set({ online: await fetch(url).then(r => r.ok, () => false) })
      await ctx.sleep(60_000)
    }
  },
}

export async function search(query: string) {
  return notes.all()
    .filter(n => n.text.includes(query))
    .map(n => ({ id: n.id, title: n.text, subtitle: n.done ? 'done' : 'open', path: '/' }))
}

export const commands = [{ id: 'add', title: 'Add a reminder', run: () => openTab('/new') }]

export default function Page() {
  const list = useShared(notes)
  const path = useAppPath()
  const [text, setText] = React.useState('')
  return (
    <div>
      {path === '/new' && <Input value={text} onChange={e => setText(e.target.value)} />}
      <Button disabled={!text} onClick={() => server.add({ text, minutes: 10 }).then(() => setText(''))}>Add</Button>
      {list.map(n => <Button key={n.id} variant="ghost" onClick={() => server.hint({ id: n.id })}>{n.text} {n.hint}</Button>)}
    </div>
  )
}

export function Panel() {
  const open = useShared(notes).filter(n => !n.done)
  return <div>{open.length} open <AppLink to="/">Open full view</AppLink></div>
}

export const skill = `Keeps reminders. Add one with: add --text "..." --minutes 10.`
```

`default` is the full view, at `<gateway>/apps/<id>` (`hundredfold status` prints the gateway's port); `Panel` is the sidebar view, which pressing the app's sidebar item opens on a desktop. `Input` has no border: give it a `placeholder`. A phone is 390px wide: let rows of buttons wrap (`flex flex-wrap`). In a person's note the page or panel may be drawn as small as 240 by 120.

## Signatures

- Server function: `(input, ctx)`, one JSON value in and one out, sync or async. The page calls `server.name(input)` and gets a promise. `internal(...)` keeps it from the page and the CLI. `help`, `state`, `timers`, `webhooks` and `purge` are reserved names: the app fails to load.
- `ctx`: `app.id`, `app.dataDir`, `caller`, `settings`, `log(...values)` (a function, with no `.info`), `storage.get/set/delete(key)`, `server` (the other functions, input only), `host`, `timers`, `sessions`.
- `ctx.caller`: `{ kind }` is `page`, `cli`, `http`, `timer`, `session-callback`, `webhook` or `background`. A `cli` call a chat ran has `kind: 'cli'` and that chat's `sessionId`; a `timer` has `fireId`, `lateMs` and `origin`, the `{ kind, sessionId }` of the call that set it.
- Shared value: `get()`, `set(value)`. List: `all()`, `get(id)`, `push(item)`, `update(id, patch)`, `remove(id)`, `move(id, index)`, `clear()`. Map: `get(key)`, `set(key, value)`, `delete(key)`, `entries()`. Writes are promises. A component reads any of them with `useShared(handle)`.
- Timers: `ctx.timers.at(time, fn, payload, { key })`, `after(ms, fn, payload, { key })`, `cancel(key)`, `list()`. `fn` is a server function's name. Setting a key again replaces that timer; `cancel` resolves `false` when there is none. The command line lists timers but cannot cancel one: to let someone cancel, write a function that calls `ctx.timers.cancel(key)`.
- Sessions: `ctx.sessions.message(sessionId, text)` resolves `{ delivered, reason? }` and does not throw for a chat it cannot reach (`reason` is `'ended'` or `'not-found'`), so check it; `start({ prompt, preset: 'quick' | 'agent', employee?, model?, callback?, payload? })`.
- Host: `todos.list/create/comment`, `sessions.spawn`, `employees.list`, `notes.list/read/create`, `connectors.send`, `cron.jobs/runs`, `knowledge.search`, `notify(message, level)`.
- `meta.icon`, used only when there is no `icon.svg`, is one of: `activity`, `bell`, `calendar`, `check`, `check-circle`, `chevron-down`, `chevron-right`, `clock`, `external-link`, `file`, `filter`, `folder`, `inbox`, `info`, `link`, `list`, `mail`, `message`, `play`, `plus`, `refresh`, `search`, `settings`, `sparkles`, `star`, `tag`, `trash`, `user`, `users`, `warning`, `x`, `zap`.
- Settings types: `text`, `url`, `number` (`min`, `max`), `boolean`, `secret`; each with `label`, optional `help` and, except `secret`, `default`.
- Page: `<AppLink to="/path">`, `openTab(path?)`, `useAppPath()`, `host`, `React` and the dashboard's UI components: `Badge`, `Button` (`variant`: `default`, `secondary`, `outline`, `ghost`, `destructive`, `link`), `Card`, `Dialog`, `DropdownMenu`, `Icon`, `Input`, `ScrollArea`, `Select`, `Skeleton`, `Switch`, `Tabs`, `Textarea`, `Tooltip` and their parts. `host.notify` shows a toast in open dashboards; the command line cannot see it.

## Two rules that break loads

- **Write described exports as literals** in the entry file: `meta`, `settings`, `skill`, shared handles, `commands`, `webhooks`, `server`. `export const server = { ... }`, never a variable, a spread or a re-export. A member is a function, `internal(fn)`, or the name of one declared in the entry or imported from a `.server` file; the page calls it only as `server.name(...)`.
- **Top-level code runs in both the page and the gateway.** Put gateway-only setup (reading a file, opening a client) in a `.server` file or inside a `server`, `search`, `webhooks` or `background` function.

## Also

- To refuse a call, `throw new Error('why')`: the page's promise rejects and the command line prints it and exits 1.
- A call is cut off after 30 seconds. So is a timer, webhook or callback. Longer work goes in `background` or a side session.
- A timer can fire twice after a crash, with the same `fireId`: make its effects safe to repeat.
- `ctx.caller` is a hint for routing replies, not proof of who is calling.
- A function that uses the value it gets from `ctx.server` needs a return type.
- From gateway code (webhooks, timers, background, other functions), call another function as `ctx.server.name(input)`, never `server.name(input)`: the direct call gets no `ctx`.

## Steps

1. Agree what the app should do, then write the files.
2. `hundredfold app check <id>` and fix until it is clean.
3. `hundredfold app enable <id>`.
4. Try every export: open the page and panel, call each function (`hundredfold app <id> <fn> --flag value`; a flag's value is a number, a boolean or text, so give a list or object with `--json`, as `--ingredients '["rice"]'` arrives as a string), read the data (`hundredfold app <id> state`), list timers (`hundredfold app <id> timers`), call each webhook at its address (`hundredfold app <id> webhooks`), try search and each command (both are in the dashboard's search, Ctrl+K or Cmd+K, and have no command line). If you cannot open a browser, say which of these you did not try.
   A timer or callback that throws is not run again: the error is in `$HUNDREDFOLD_HOME/logs/gateway.log`, where `ctx.log` writes too, and on the app's row in Settings › Apps.
5. Draw a small `icon.svg`.
6. Say what the app does and how to use it.

An edit reloads the app on its own; run `check` again after each change.
