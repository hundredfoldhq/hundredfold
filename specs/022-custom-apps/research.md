# Research: Custom Apps

Calls made in planning, each with what was rejected. Any can be reversed; reversing R1, R3 or R5 changes the plan's shape.

## R1. Splitting an app into a browser half and a gateway half

**Decision**: a source splice, then two esbuild bundles, then a check on what reached the browser output.

1. esbuild `transform` strips TypeScript and JSX from the entry file (ESM out, comments kept). acorn parses the result.
2. **Browser half**: a copy of the stripped entry with, by acorn's node offsets, the `server` object literal's initializer
   replaced by a generated object of stubs (one per non-internal member, calling `POST /api/apps/<id>/call/<fn>`), and the
   whole declarations of `search`, `webhooks`, `background`, `settings` and `skill` removed. The gateway half is the same
   entry with `default`, `Panel` and `commands` removed. A `server` that is not an object literal written in the entry
   (a spread, a computed key, a re-export from another file, `export { x as server }`) is a load error naming the
   export; so is a `default` that is an import binding, or a re-export of any gateway export (a relative `export *` is
   followed, and refused if it reaches a gateway-only name). `export { x as default }` of a binding declared in the
   entry loads like `export default x`: esbuild's transform writes every export as a clause, so the two cannot be told
   apart after step 1.
3. Each half is bundled by esbuild with tree shaking from its spliced entry, given to esbuild as file contents with the
   real `resolveDir`, so relative imports, other files and the app's `node_modules` resolve as written. In the browser
   build, `node:*` and `*.server.*` resolve as external and side-effect free (an `onResolve` returning
   `sideEffects: false`), so an import only removed code used drops out; nothing is refused at resolve time.
4. **The check is on the output.** After the browser build, every import left in the output
   (`metafile.outputs[*].imports`, static and dynamic) must be one of `@hundredfold/app`, `react` or `react/jsx-runtime`.
   Anything else, a `.server` file (external, so never in `metafile.inputs`), a `node:` module or any other bare
   specifier, fails the load. The chain is the shortest path from the entry to that import through
   `metafile.inputs[*].imports`, using only input files that contributed to the output (`outputs[*].inputs`), since
   `inputs` also lists imports that tree shaking dropped. A valid app whose server code imports `node:fs` or a `.server`
   file loads; a page that really reaches one, directly, through another file or by dynamic `import()`, does not.
   The same pass refuses a browser half that still references a removed export's name (`settings`, `skill`, `search`,
   `webhooks`, `background`), so it is a load error rather than a throw in the browser: the splice replaces each removed
   declaration with `import { <name> } from 'removed:<name>'`, resolved as external and side-effect free. If the page
   still reads the name the import survives into the output and this check names it; if nothing reads it, or a local
   binding shadows it, the import drops out. (acorn has no scope walker, and `acorn-walk` is not a dependency.)
5. **Top-level statements.** A top-level statement of the entry or of a non-`.server` file that tree shaking cannot drop
   (a call, `const cfg = JSON.parse(...)`, anything with a possible side effect) is kept in **both** halves: esbuild cannot
   know it is server-only. That is the author's responsibility, stated in FR-008, the docs and the skill: gateway-only
   setup goes in a `.server` file or inside a gateway export. `check`'s lint rule `hundredfold-app/no-top-level-effects`
   flags top-level calls in the entry and browser-reachable files other than `shared.*(...)` declarations and
   `internal(...)`. If such a statement reaches `node:` or a `.server` file, step 4 refuses the load anyway.
6. **Named members, and one resolver.** A `server` member may name a function (`server = { done }`,
   `{ done: internal(impl) }`). Every declaration between the member and its body is cut from the browser half like a
   removed export, and so is a function `webhooks`, `background` or `search` names. A `server` member imported from another file must come from a `.server` file: the page may import any other, and
   would carry the body. Which file a specifier names is only ever asked of esbuild (`build.resolve`, and
   `metafile.outputs[*].exports` for what an `export *` brings in), and the entry is its spliced text wherever it is
   loaded from, also by a file that imports it back.

Tests (T004) assert on bundle contents, not formatting: a server body referenced from the page, a `.server` file reached
through two hops, a top-level helper only the server uses (dropped, app loads), a server-only top-level call (kept, and
flagged by lint), `export { x as default }` of a local (loads), a default that is an import binding and a re-exported
`server` (load errors), an internal function referenced from
the page, TypeScript-only syntax.

**Rationale**: the plan's first version re-exported the browser exports from a generated wrapper; the page's own
`server.x()` then still pointed at the real object and every body leaked (shown with esbuild 0.27.7 and acorn 8.18.0 in
review). A resolve-time guard refuses valid apps whose server code imports `node:`. Splicing the source removes the
bodies before esbuild sees them, and checking the output judges what actually shipped.

**Alternatives**: the TypeScript compiler API at runtime (typescript 7 is a native binary; too heavy for every load, and it
stays optional, R4). Babel (large). A `"use server"` directive per function (operator chose one `server` object, Q3).
Separate files only (`server.ts` + `client.tsx`; the operator wanted one entry file, with extra files optional).

## R1a. Where the app's description comes from

The gateway describes an app (`GET /api/apps`, `help`, the rail, Settings, the palette) without running its code: the main
thread never runs app code (FR-035) and an idle app has no worker (FR-037). So every described export must be readable
from the source.

**Decision**: acorn reads them from the stripped entry, and they must be **literals**; anything else is a load error naming
the export and saying it must be written as a literal.

| Export | Must be | Read as |
|---|---|---|
| `meta` | object literal of string literals | name, version, icon name |
| `settings` | object literal of object literals whose values are literals (a signed number such as `-5` counts) | the settings schema |
| `skill` | a string literal or a template literal with no `${}` | the skill text (or `SKILL.md`) |
| shared handles | `export const x = shared.list('k')`, `shared.map('k')` or `shared.value('k', <JSON literal>)`, `shared` being the binding imported from `@hundredfold/app` | `{ key, kind }` and the initial value |
| `commands` | array literal of object literals with literal `id`, `title`, `keywords` (`run` is any function) | palette entries |
| `webhooks` | object literal | names and each member's doc comment |
| `server` | object literal (R1) | names, `internal(...)` marks, doc comments |
| `search`, `background`, `default`, `Panel` | any | presence only |

**Function help** is the first line of the member's leading doc comment (esbuild keeps `/** */` comments; acorn's
`onComment` attaches them). **`input`** is printed from the original source text, not the stripped one: esbuild's source
map for the transform maps the first parameter back to the original file, and the type annotation's text is sliced from
there by bracket matching. If the annotation is one identifier and the entry file declares `type X = {...}` or
`interface X {...}` at top level, its body is printed; any other type prints as written (`AddStepInput` stays
`AddStepInput` if it is imported). Any failure prints no `input`, never a load error. It is help text, not a schema:
inputs are not validated against it.

**Rationale**: type names do not survive the strip and `typescript` is optional (R4); literals are what agents write
anyway, and a load error with the reason is clearer than a describe that silently guesses.

## R2. New runtime dependency: acorn

**Decision**: add `acorn` to `packages/hundredfold` dependencies.

**Rationale**: about 120 KB, no dependencies, ESTree output, maintained. Needed by R1 on every app build.

## R3. Where app gateway code runs

**Decision**: one `worker_threads` Worker per enabled app, started lazily (first call, search, webhook or timer) and eagerly
when the app has a background task, with `resourceLimits.maxOldGenerationSizeMb` 256. The main thread keeps the database
and every side effect; the worker gets a `ctx` proxy.

**Calls run concurrently in the worker**; there is no queue in front of it. A call's deadline (30 s) is kept on the main
thread. What happens when one call passes its deadline:

| Work on that worker | What happens |
|---|---|
| The call that timed out | fails with `code: 'timeout'`; the worker is terminated |
| Other calls in flight (page, CLI, HTTP, webhook) | fail with `code: 'worker-stopped'`; **not** retried, since they may have had side effects. The next call starts a fresh worker |
| A timer firing on it, not the one that timed out | collateral: re-fired on the fresh worker with the same `fireId`, as after a crash (Decision 11). At most 3 collateral re-fires per firing, then `fired` with error `worker-stopped` |
| A timer whose own call timed out | `fired`, error `timeout`; not retried (a throw is not retried either) |
| The background task | collateral: restarted at once on the fresh worker; does **not** count towards its 5 crash restarts |
| A search answer | never stops the worker: past 300 ms its `signal` aborts and its answer is dropped for that query. It is still a call with the 30 s deadline |

**Unstable app**: 5 timeouts or crashes (a call past its deadline, an uncaught error exit, `resourceLimits` exceeded)
within 10 minutes put the app in `error: unstable`; ending a worker for a rebuild, a disable or shutdown does not count. It
starts no worker until it is edited or re-enabled. This bounds a background task or timer that loops on a fresh worker.

**Edits overlap**: on a rebuild, new calls go at once to a new worker on the new code (the spec's edge case); the old
worker finishes its in-flight calls, bounded by their deadlines, then is terminated. The background task is stopped on
the old worker (signal, then at most 5 s) and started on the new one, so the two may overlap for up to 5 s. Shared data
stays consistent because every write is applied on the main thread. One exception to the 5 s: a background task that
ignores `ctx.signal` and always has a `ctx` request in flight can run on until the 30 s call limit. Turning the app off
is not affected.

**Stopping**: a disable or a data deletion gives what is running 5 s. A gateway shutdown gives it 2 s, all apps at once,
so 2 s is the total: the gateway forces its own exit 5 s after the signal.

**Back-pressure**: the `ctx` proxy in the worker allows 256 unacknowledged requests per worker; further requests wait in
the worker, up to 10,000, after which they reject with `code: 'backpressure'`. The main thread's queue from one app is
therefore at most 256 messages, and a flood of un-awaited writes costs the worker its own memory (capped by
`resourceLimits`; exceeding it terminates the worker, counted as a crash). T009 tests it: 100,000 un-awaited writes from
one app while a second app's call completes and the main thread's event-loop delay (`perf_hooks.monitorEventLoopDelay`)
stays under 50 ms at p99.

**Loading the worker in tests**: the worker entry (`G/apps/worker/entry.ts`) is built to JS by the package build; the host
takes its path as a parameter. Tests build it once with esbuild into a temporary file in a vitest `globalSetup`.

**Rationale**: a loop that never yields cannot be interrupted on the main thread, and agents write apps; a runaway app must
not freeze every session (operator decision, borrowed from VS Code's extension host). Replacing the worker also frees old
code, which ESM re-import cannot (`docs/plugins.md:346`). Retrying calls could repeat their side effects; re-firing
timers keeps Decision 11's promise, because a timer's `fireId` is what lets the app make a retry safe.

**Alternatives**: in-process like plugins (rejected: freezes the gateway). One shared worker for all apps (one app's loop
stalls the others). A child process per app (stronger isolation, heavier start and memory; worker threads are enough under
one-user full trust). `vm` contexts (same thread; no interruption of sync loops). Retrying in-flight calls on a fresh
worker (repeats side effects).

## R4. Type-checking and linting in `hundredfold app check`

**Decision**: `typescript` and `oxlint` become **optional** dependencies of `packages/hundredfold`, pinned to the repo's
versions. `check` writes a temporary `tsconfig.json` outside the app folder (strict, `jsx: react-jsx`, `paths` mapping
`@hundredfold/app` to the shipped `app-sdk/index.d.ts`) and runs the compiler with no emit; it runs oxlint with a shipped
JS plugin `hundredfold-app` holding the app rules (FR-041). If either is missing, `check` reports that part as skipped,
not passed. `@types/react` and `@types/node` are optional dependencies too: without `@types/react` the type-check is skipped
the same way; without `@types/node` it still runs, with every `node:` module typed `any` and no implicit-any errors reported
in `.server` files, and `check` says so in one line (`note: @types/node is not installed: Node modules are not type-checked`)
and still exits 0 if nothing else is wrong.

**Rationale**: the operator wants TypeScript and lint feedback in the agent's loop; both are native and fast; optional keeps
an install working on a platform without their binaries.

**Alternatives**: download on demand with `npx` (needs the network at check time). Compile-only checks (misses the type
errors agents most often make). The repo's own oxlint config (not shipped; the app rules belong to the product).

## R5. Shared data

**Decision**: a list is stored one row per item and a map one row per entry, so a write costs one item, not the
whole key: `app_shared (app_id, key, kind, value)` holds each key's kind and, for a `value`, the value;
`app_shared_items (app_id, key, item_id, pos, value, updated_at)` holds list items (sparse integer `pos`, a move takes the
midpoint and renumbers the list in the same transaction only when no gap is left) and map entries (`item_id` is the map
key); `app_shared_version (app_id, version, bytes)` holds the per-app counter and stored size (data-model.md). Every
write is an op applied in one transaction: it validates the kind, applies the op to the affected row, bumps the version,
adjusts `bytes` by the delta and refuses the op past 5 MB per app (one `value` at most 256 KB), then broadcasts
`{ key, op, ..., version }` to the app's socket subscribers and its worker. List items carry gateway-made 8-character
ids. The gateway keeps each loaded app's shared data parsed in memory, updated by the same ops, for snapshots.

**Main-thread budget** (with R3): the main thread takes `ctx` requests from a per-app queue, round robin across apps, for
at most 4 ms per loop turn, then yields with `setImmediate`. With per-item rows a write is a few small statements, so a
turn applies many. T020 floods a 30,000-item list with 100,000 un-awaited `update`s while a second app's call completes
and the event-loop delay stays under 50 ms at p99.

**Rationale**: last write wins per item field is the spec's rule (Decision 3); versioned ops let a client detect a gap and
reload, and keep updates small.

**Alternatives**: Yjs/CRDT (spec Decision 3 defers it). Whole-value replacement per write (large messages; loses concurrent
edits to different items).

## R6. Timers

**Decision**: table `app_timers`. A single scheduler keeps one `setTimeout` for the earliest `armed` timer, re-armed on every
insert, cancel and fire. Firing: set `status = 'firing'`, `fire_id` (stable for that firing), call the function in the
app's worker, then `fired`; a throw also ends as `fired` with the error kept. At boot, `firing` rows re-fire with the same
`fire_id`; overdue `armed` rows fire with `lateMs`. A timer due while its app cannot run (disabled, failing to load after
an edit, unstable, or not yet built at boot) stays `armed` and is never dropped; it fires, with `lateMs`, as soon as the
app can run again (spec Decision 11). A firing whose function no longer exists after an edit ends `fired` with that
error.

**Rationale**: meets "within 1 second" without a sweep; at-least-once with a stable id (spec Decision 11).

**Alternatives**: the heartbeat scheduler (15 s sweep, session-owned). A sweep every second (wasteful, still late).

## R7. Navigation order

**Decision**: config `navigation: { sidebar: string[], bottomBar: string[], more: string[] }` of item ids. Built-in ids are
the nav items' stable names (`chat`, `todos`, `calendar`, `notes`, `org`, `cron`, `limits`, `statistics`,
`auto-dispatch`, `hooks`, `logs`, `skills`, `settings`, `consoles`); apps are `app:<id>`. The dashboard merges each list
with the items that exist: listed first in list order, then the rest in default order. With no lists set, the order is
exactly today's. Settings writes the lists through the existing config save path.

**Alternatives**: per-item `order` numbers (hard to edit by hand, collisions). Storing order per device (operator wants one
order everywhere).

## R8. Webhook secrets and history

**Decision**: `app_webhook_secrets (app_id, name, secret, created_at)` with a 32-byte random secret, base64url; compared in
constant time. `app_webhook_calls` keeps the last 100 calls per webhook and 14 days (pruned on insert and daily), bodies
truncated to 64 KB, `Authorization` and `Cookie` masked. `/hooks/` is answered before the gateway's login gate, like
`/mcp`'s metadata (`G/gateway/request-handler.ts:143`), and only for a matching secret.

## R9. CLI transport

**Decision**: `hundredfold app` calls the gateway's HTTP API. Inside a session it uses `HUNDREDFOLD_GATEWAY_URL`, the token
and `HUNDREDFOLD_SESSION_ID` from the environment (`G/sessions/context.ts:929`); outside, `gatewayBaseUrl` and
`resolveServerToken` (`G/mcp/server.ts:45`). It sends `X-Hundredfold-Caller-Kind: cli` and `X-Hundredfold-Session-Id`.
`check` runs locally (it needs no gateway).

## R10. Who may call the app routes

**Decision**: the routes are not operator-only as a whole, because FR-004 lets any agent enable an app. Authority per
route, using the gateway's existing caller identity (`resolveScopedWriteCallerIdentity`, `G/gateway/api.ts:887`):

| Route | Operator | Capability-bound session | Unidentified tool / unauthenticated |
|---|---|---|---|
| reads: list, describe, `client.js`, icon, shared read, timers, webhook list and history | yes | yes | no |
| files under `assets/` | yes | yes | unauthenticated: **yes**; an unidentified tool: no |
| call a function, shared write (page) | yes | yes | no |
| enable / disable | yes | yes (FR-004) | no |
| settings save, webhook rotate, delete data, reveal folder | yes | **no** (403, as `control-plane-routes.ts:77`) | no |

`assets/` needs no identity because a page shows its files with `<img>` and the like, which cannot pass the operator
check on a gateway with no sign-in; where sign-in is on, the login gate still applies. So those files are not private. Every asset response carries
`Cross-Origin-Resource-Policy: same-origin`, so another website cannot embed or run them.

The operator-only ones go in `OPERATOR_ONLY_ROUTES` (`G/gateway/control-plane-routes.ts`) through one `appAdminAction`
function, as plugins do (`plugins-admin-api.ts:38`). The `hundredfold app` CLI sends the gateway token, so from a shell it
is the operator, as every `hundredfold` command is today. Department-scoped sessions are refused all app routes, as
they are plugin routes, because `ctx.host` is unscoped. Every new route literal gets a rule in
`G/gateway/private-read-rules.ts`: the reads are `not-enforced` (app data cannot be sorted by board, like plugin data),
the writes `write-only`. `/hooks/*` is outside `/api/` and answered before the login gate (R8).

## R11. The quick side-session preset

`spawnSession` (`G/gateway/spawn-session.ts:51`) has no option for a session with no tools or a short system prompt.

**Decision**: add one, `quick: true` on `SpawnSessionInput`, carried to the engine adapter. An adapter that can run a turn
with no tools and a replaced system prompt does so with its CLI's own flags (Claude Code first; T032 names the flags after
reading the installed CLI's `--help`, and tests the argv it builds). An adapter that cannot runs a plain session and the
app's row shows the warning "quick preset not supported on <engine>; ran a plain session". Either way the model is
`apps.sessions.quickModel` (default: the default engine's smallest model, `haiku` on Claude) at low effort, no employee,
and the session is archived once its callback has run. `agent` is a normal session with the employee and model given.

**Alternatives**: dropping "no tools" from US6 (changes what the operator approved). A direct model API call outside
sessions (a second way to reach a model, with its own keys and accounting).

## R12. App settings and secrets

**Decision**: the gateway validates a save against the app's declared settings (R1a): unknown keys and values of the wrong
type are refused with the key and the reason; `number` checks `min`/`max`; `url` must parse. Values are stored under
`apps.settings.<id>` in `config.yaml` through the existing atomic save. `GET /api/apps/<id>/settings` returns, per key,
the value, or for a `secret` only `{ set: boolean, envRef?: "VAR" }`; a save that leaves a secret out keeps it.
`GET /api/config` **omits** `apps.settings` from the document it serves: its key-name redaction (`config-payload.ts:13`)
would miss a secret called `printerPin`, and a redacted value would be written back as `"***"` by the next whole-document
save (`deepMerge`, `config-payload.ts:107`, keeps stored values only for secret-looking keys). An omitted subtree is kept
as stored. Workers get resolved values (`${VAR}` expanded, `G/shared/env-ref.ts:20`). A setting of any type may be stored as
`${VAR}`: a save accepts it unchecked, and the variable is converted to the declared type and checked when it is read; one
that does not fit is left out, as an unset one is.

**Delete data** (`DELETE /api/apps/<id>/data`, `hundredfold app <id> purge --yes`) deletes the app's rows in every
`app_*` table and its data directory; it does not touch the folder or config.

## R13. Telling the dashboard an app changed

**Decision**: two gateway events in `packages/gateway-events`, replacing `plugins:changed` and `plugin:notice`:
`apps:changed { id?: string }` after a scan, build, enable, disable or error, and `app:notice { appId, message, level }`
for `ctx.host.notify`. The list response carries each app's `build` (a hash of its browser bundle). On `apps:changed`
the dashboard refetches the list; an open view whose `build` changed re-imports `client.js?build=<hash>` and remounts
inside its error boundary. Shared data lives in the gateway, so the view comes back with its state (SC-002).

## R14. Drawing an app's SVG icon

An app's `icon.svg` is a file the app's author wrote, so it is not trusted as markup.

**Decision**: the file never enters the dashboard's document; it is drawn as an image. A browser runs no script in an
SVG used as an image and loads nothing external from it, which leaves nothing for the dashboard to clean.

- The gateway serves `icon.svg` as bytes only: at most 16 KB (else 404 and a warning on the app's row),
  `Content-Type: image/svg+xml`, `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'` and
  `X-Content-Type-Options: nosniff`, so opening it directly runs nothing.
- A small file of nested references can freeze the tab that draws it. So the gateway also refuses one with a DOCTYPE or
  entity, more than 8 `<use>` elements or more than 16 `url()` references: the row carries a warning naming the limit and
  the route answers 404. This count of the text is a guard against accidents, not a security boundary (CSS rules get
  round it). The dashboard asks for the file only of an app that is on, so `hundredfold app disable <id>` from a shell
  always recovers a dashboard that such a file has frozen.
- The dashboard fetches it, makes a `data:` URL of it and loads that in an `Image`. An error there (a file that is not
  well-formed SVG), a response that is not OK, or a file over 16 KB draws the fallback icon.
- A file that uses `currentColor`, or names no colour at all, follows the theme: it is the CSS mask of a block in
  `currentColor`, so it is one solid shape and its cut-outs must be transparent. A file with its own colours is drawn
  with an `img` element and keeps them.

Rejected: rebuilding the SVG from an allowlist of elements, attributes and value grammars and drawing it inline. It is a
security boundary the dashboard would have to keep up to date with every engine, and it refused ordinary icons.

Tests (T028): which way each file is drawn, the fallback for an image error, an oversize file and a 404, and nothing from
the file in the document. In a browser, a hostile file (`onload`, `<script>`, CSS `@import` and external fill, external
image, `foreignObject` with an `iframe`) drawn both ways makes no request and sets no global.

