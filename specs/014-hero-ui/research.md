# Research: Hero UI and one tab system

## R1. Theme: semantic variables onto HeroUI tokens

**Decision**: HeroUI's stylesheet (`@heroui/styles` 3.2.6, already a dependency) is the theme. The
product's semantic variables stay as names and become aliases, defined once in `globals.css` for
`:root` and `[data-theme="dark"]`:

| Product variable | HeroUI token |
|---|---|
| `--bg` | `--background` (the grey canvas) |
| `--material-*` (panel surfaces) | `--surface`, `--surface-secondary` (wells), `--overlay` (popovers) |
| `--text-primary` | `--foreground` |
| `--text-secondary`, `--text-tertiary` | `--muted` (tertiary: `--muted` at the lower step HeroUI defines; check AA) |
| `--accent` | `--accent`; soft variants `--accent-soft`, `--accent-soft-foreground` |
| `--fill-*` | `--default` and `color-mix` steps of `--foreground` as `style.mjs` does (`--hover`) |
| `--separator` | `--border` (lines: `--line` per `style.mjs`) |
| `--radius-sm/md/lg/xl` | 8 / 12 / 16 / 24px |
| state colours | `--success`, `--warning`, `--danger` and their `-soft-foreground` |

The exact values are HeroUI's; `docs/design/hero-theme/mockups/concepts/hero-plus/style.mjs` shows
how the mock-ups used them (layout classes `h-*` are mock-up only and are not ported as classes).
U1 confirms each mapping against AA in both themes and adjusts the alias, never the call site.

**Rationale**: call sites keep their token names, so U2–U4 can build in parallel and U1's merge
restyles them. **Rejected**: porting `style.mjs` classes (they are mock-up layout, not a system);
keeping the bridge and overriding it (the handover says retire it).

## R2. Tab system, URL and history

**Today** (`routes/chat/layout/`): a split tree of groups, each a list of string tab ids; chats are
bare session ids, other kinds are prefixed (`file:`, `todo:`, `todo-board:`, `subagent:`, `image:`,
`todos:`, `new:`). It lives under the chat route; other pages are separate routes that unmount it.
Stored under `hundredfold-chat-split-layout` as `{ version: 1, ... }`; restore drops any other
version.

**Decision**: keep the string-id model (it already proves out: dedupe, drag, pin, preview), add a
registry so a kind is one record, and lift the provider into the shell (plan D5–D8). URL ⇄ focus as
plan D7. Inner navigation of an app tab (a Settings section, a cron job) is tab state, so the tab
stays a singleton while its URL still deep-links.

**Rejected**: one tab per sub-page (`app:cron:<id>` beside `app:cron`) — it makes Cron two tabs
that fight for one name and breaks the singleton rule; a router-driven layout (layout derived from
the URL) — it cannot hold two panes' worth of state in a URL and is exactly what made switching
section swap the tabs.

**Migration**: v1's ids are all valid v2 ids, so the stored bytes need only "add empty `tabState`,
set version". The semantics change separately and are plan D6: every tab anchors a layout (the
route no longer needs a chat), and the chats-only working-set projection stays for pruning and
older builds while route focus moves to the shell's focused tab. An id with an unowned `x:` prefix
is dropped instead of falling back to a chat (plan D5).
The red test: a stored v1 fixture taken from a real browser restores 100% of its tabs under v2 code,
and fails under a naive version bump (restore discarding the v1 payload).

## R3. Dialog verdicts (rule: a dialog holds only a transient action)

| Current dialog | Verdict | Becomes | Unit |
|---|---|---|---|
| `components/chat/subagent-transcript-dialog.tsx` | screen | `subagent:` tab (kind exists) | U2 |
| `routes/todos/board/sub-board-dialog.tsx` | screen | `todo-board:` tab (kind exists) | U2 |
| `routes/todos/task-page/attachment-preview.tsx` gallery | screen | `view:` tab; phone pushed view (the merged viewer) | U2 |
| `components/ui/image-lightbox.tsx` (chat media, tool-call images, attachment refs) | screen | `view:` tab; phone pushed view | U2 (callers in `components/chat/` are changed by U2 only through the lightbox's own export, which opens the tab) |
| `components/chat/thread-peek.tsx` (custom overlay) | screen | preview (italic) chat tab | U2 |
| `components/chat/child-sessions-menu.tsx` dialog | screen (a list you work in) | the Sessions section of the inspector (U4) and the Todo's Sessions tab; the dialog goes | U4 |
| `routes/todos/sprints/sprints-dialog.tsx` | screen (manage sprints) | a section of the Todos board tab's settings panel, opened in-tab | U2 |
| `components/member/member-sessions-dialog.tsx` | transient (members have no tab shell or Settings, plan D17) | stays, on `ui/dialog` | U1a |
| `components/global-search.tsx` (palette) | transient | stays, on `ui/dialog` | U1a |
| new Todo, member new Todo, create workspace, change password, board share, department archive, archive done, cascade close, Todo detach, fallback children, cron delete, chat sidebar confirms, native pairing, dictation unavailable | transient | stay, all on `ui/dialog` (only files U1a owns change in wave 1; the rest in U1b) | U1a / U1b |
| `routes/todos/todo-filter-sheet.tsx` | transient (phone filters) | `ui/dialog` with `sheet-bottom` | U1a |
| `components/org/employee-editor.tsx` | transient (an edit form) | stays, on `ui/dialog` | U1b |

A unit that finds a dialog not listed classifies it by the rule and adds a row in its PR.

## R4. Primitive inventory (`components/ui`)

| Role | Keep | Fold in |
|---|---|---|
| Dialog | `dialog.tsx` + `dialog-root/popup/content/actions/load` | `lazy-overlay.tsx` becomes a `dialog` loading mode behind its current export (callers such as `sub-board-dialog-lazy.tsx` unchanged); `stt/dictation-unavailable-modal.tsx` goes through `dialog` |
| Sheet | — (a `dialog` placement) | `todo-filter-sheet`, the phone More sheet, the inspector's phone sheet |
| Popover | `popover.tsx` | `hover-card.tsx` becomes `popover` with a hover/focus trigger, its exports kept (`hover-card.tsx:224`) |
| Menu | `menu-root/popup/parts/selection-parts`, `dropdown-menu.tsx` | `context-menu.tsx` stays as "menu at a point" on the same parts |
| Tooltip | `tooltip.tsx` | — |
| Select | `select.tsx`, `option-pills.tsx` | — |
| Tabs (in page) | `tabs.tsx` | `routes/cron/page.tsx` and `routes/auto-dispatch/sessions-list.tsx` local tab rows; Todo detail's row (U3) |
| Tab strip (window) | `routes/chat/layout/pane-tab-strip.tsx` | `routes/chat/mobile-session-tabs.tsx` draws with the same tab item component (U2) |
| Switch | `switch.tsx` | `toggle-switch.tsx` if it duplicates it (U1 checks) |

Overlay imports from `react-aria-components` today are all inside `components/ui` (checked
2026-12-13). `@heroui/react` is already confined to `components/ui` by deep-path patterns
(`eslint.config.mjs:145-165`); T107 adds `react-aria-components` and its subpaths
(`react-aria-components/*`) to the same `patterns`, with the `components/ui` override restating them.

## R5. Inspector data sources (U4 confirms field names)

| Inspector section | Source |
|---|---|
| Context used / window, Compact now | existing `GET /api/sessions/:id/context-usage` (`packages/hundredfold/src/gateway/session-context-api.ts:29,199`; web client `lib/api-context-usage.ts:47`, `ContextUsageWire` `:20`): tokens, window, auto-compact and compact availability with refusal reasons |
| Teammates | existing `GET /api/sessions/:id/children` (`packages/hundredfold/src/gateway/api.ts:2400-2401`) |
| Todos (main, others) | new `/inspector` route: the work-item ↔ session links; main is the Todo with the session's execute link, others every other Todo linking it |
| Engine, model, effort, fallback, profile | new route: the session record and its employee's config (the composer's picker reads the same today, `components/chat/model-picker-panels.tsx:20`) |
| Attachments | new route: the session's uploaded files |
| Skills | new route: the session employee's skills |
| Spend | new route: the session's `costUsd` |
| Scheduled sends | new route, when send-later is on `main` (D16) |
| MCP servers attached | new route: the employee's `mcp` / `hundredfoldMcp` / `toolset` resolved as the gateway attaches them (`packages/hundredfold/src/shared/types.ts:711-724`) |
| Tool list | not known to the gateway (servers expose their own, engines add built-ins): out of scope |
| Workspace (branch, files) | no probe: out of scope |

Rejected: one route for everything (duplicates two working routes and their clients); the name
`/context` (taken by the search-hit window, `api.ts:2409-2414`).
