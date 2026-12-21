---
name: create-app
description: Build or change an app, a small dashboard page with server functions, live shared data, timers and webhooks
---

# Create App Skill

## Trigger

This skill activates when someone asks {{portalName}} to build, change or fix an app. Using an existing app needs no skill: `hundredfold app list` shows them and `hundredfold app <id> help` explains one.

## Where apps live

One folder per app: `$HUNDREDFOLD_HOME/apps/<id>/`; `$HUNDREDFOLD_HOME` defaults to `~/.hundredfold`. The id is 2 to 39 lowercase letters, digits and hyphens, starting with a letter or digit.

| File | What it is |
|---|---|
| `app.tsx` | The entry (`.ts`, `.jsx`, `.js` also work). Its named exports are the app. |
| other files | Imported by relative path. |
| `*.server.ts` | Gateway only: may use `node:` modules. The page must never reach it, directly or through another file. |
| `icon.svg` | Optional, 16 KB at most: a 24x24 view box drawn in `currentColor`. |
| `SKILL.md` | Optional: the app's own skill, instead of the `skill` export. Not both. |

The page may import only `@hundredfold/app`, `react`, `react/jsx-runtime` and the app's own files. There is one SDK, `@hundredfold/app`; gateway code may also import packages from the app's own `node_modules/`.

## Exports

All optional:

- `default`: the full view at `/apps/<id>`. `Panel`: the sidebar view.
- `meta`: `{ name, version, icon }`.
- `server`: functions `(input, ctx)`, one JSON value in and one out. The page and the CLI call them; wrap one in `internal(...)` when only timers, callbacks and other server functions may. `ctx` has `storage`, `timers`, `sessions`, `host`, `settings`, `caller` and `server`.
- Shared data: `shared.list('key')`, `shared.map('key')`, `shared.value('key', initial)`. Read it with `useShared(handle)` in components.
- `webhooks`, `background` (`{ start(ctx), stop() }`), `search`, `commands`, `settings`, `skill`.

## Two rules that break loads

- **Write described exports as literals** in the entry file: `meta`, `settings`, `skill`, shared handles, `commands`, `webhooks`, `server`. `export const server = { ... }`, never a variable, a spread or a re-export.
- **Top-level code runs in both the page and the gateway.** Put gateway-only setup (reading a file, opening a client) in a `.server` file or inside a `server`, `search`, `webhooks` or `background` function.

## Also

- A call is cut off after 30 seconds. Longer work goes in a timer or a side session (`ctx.sessions.start`).
- A timer can fire twice after a crash, with the same `fireId`: make its effects safe to repeat.
- `ctx.caller` is a hint for routing replies, not proof of who is calling.
- Give every server function a doc comment: its first line is the CLI help.

## Steps

1. Agree what the app should do, then write the files.
2. `hundredfold app check <id>` and fix until it is clean.
3. `hundredfold app enable <id>`.
4. Try every export: open the page and panel, call each function (`hundredfold app <id> <fn> --flag value`), read the data (`hundredfold app <id> state`), list timers (`hundredfold app <id> timers`), call each webhook at its address (`hundredfold app <id> webhooks`), try search and each command.
5. Draw a small `icon.svg`.
6. Say what the app does and how to use it.

An edit reloads the app on its own; run `check` again after each change.
