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

**Migration**: v1's ids are all valid v2 ids, so v1 → v2 is "add empty `tabState`, set version".
The red test: a stored v1 fixture taken from a real browser restores 100% of its tabs under v2 code,
and fails under a naive version bump (restore discarding the v1 payload).

## R3. Dialog verdicts (rule: a dialog holds only a transient action)

| Current dialog | Verdict | Becomes | Unit |
|---|---|---|---|
| `components/chat/subagent-transcript-dialog.tsx` | screen | `subagent:` tab (kind exists) | U2 |
| `routes/todos/board/sub-board-dialog.tsx` | screen | `todo-board:` tab (kind exists) | U2 |
| `routes/todos/task-page/attachment-preview.tsx` gallery | screen | `image:`/`file:` tab; phone pushed view | U2 (with A4's viewer) |
| `components/ui/image-lightbox.tsx` | screen | `image:` tab; phone pushed view | U2 |
| `components/chat/thread-peek.tsx` (custom overlay) | screen | preview (italic) chat tab | U2 |
| `components/chat/child-sessions-menu.tsx` dialog | screen (a list you work in) | the Sessions section of the inspector (U4) and the Todo's Sessions tab; the dialog goes | U4 |
| `routes/todos/sprints/sprints-dialog.tsx` | screen (manage sprints) | a section of the Todos board tab's settings panel, opened in-tab | U2 |
| `components/member/member-sessions-dialog.tsx` | screen (member's sign-ins) | a section of the member's Settings tab | U2 |
| `components/global-search.tsx` (palette) | transient | stays, on `ui/dialog` | U1 |
| new Todo, member new Todo, create workspace, change password, board share, department archive, archive done, cascade close, Todo detach, fallback children, cron delete, chat sidebar confirms, native pairing, dictation unavailable | transient | stay, all on `ui/dialog` | U1 |
| `routes/todos/todo-filter-sheet.tsx` | transient (phone filters) | `ui/dialog` with `sheet-bottom` | U1 |
| `components/org/employee-editor.tsx` | transient (an edit form) | stays, on `ui/dialog` | U1 |

A unit that finds a dialog not listed classifies it by the rule and adds a row in its PR.

## R4. Primitive inventory (`components/ui`)

| Role | Keep | Fold in |
|---|---|---|
| Dialog | `dialog.tsx` + `dialog-root/popup/content/actions/load` | `lazy-overlay.tsx` becomes a `dialog` loading mode; `stt/dictation-unavailable-modal.tsx` and any direct `Modal` use go through `dialog` |
| Sheet | — (a `dialog` placement) | `todo-filter-sheet`, the phone More sheet, the inspector's phone sheet |
| Popover | `popover.tsx` | `hover-card.tsx` becomes `popover` with a hover/focus trigger |
| Menu | `menu-root/popup/parts/selection-parts`, `dropdown-menu.tsx` | `context-menu.tsx` stays as "menu at a point" on the same parts |
| Tooltip | `tooltip.tsx` | — |
| Select | `select.tsx`, `option-pills.tsx` | — |
| Tabs (in page) | `tabs.tsx` | `routes/cron/page.tsx` and `routes/auto-dispatch/sessions-list.tsx` local tab rows; Todo detail's row (U3) |
| Tab strip (window) | `routes/chat/layout/pane-tab-strip.tsx` | `routes/chat/mobile-session-tabs.tsx` draws with the same tab item component (U2) |
| Switch | `switch.tsx` | `toggle-switch.tsx` if it duplicates it (U1 checks) |

Overlay imports from `react-aria-components` today are all inside `components/ui` (checked
2026-12-13), so the lint rule lands green and only guards the future.

## R5. Inspector data sources (U4 confirms field names)

| Inspector section | Where the gateway has it |
|---|---|
| Todos (main, others) | the work-item ↔ session links (`session_linked` events / runs): main is the Todo with the session's execute link, others are every other Todo linking the session |
| Engine, model, effort, fallback, profile | the session record and its employee's config; the composer's model picker reads the same today (`components/chat/model-picker-panels.tsx`) |
| Context used / window | `contextTokens` / `contextWindow` on the session's last turn (engines report one total) |
| Teammates | sessions whose parent is this session (the data the "Child sessions" menu uses) |
| Attachments | the session's uploaded files (chat uploads) |
| Skills | the session employee's skills |
| Spend | the session's `costUsd` |
| Scheduled sends | the send-later store, if on `main` (A4) |
| Workspace (branch, files) | not available — out of scope (spec) |
