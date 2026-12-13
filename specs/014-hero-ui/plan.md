# Implementation Plan: Hero UI and one tab system

**Branch**: `feat/hero-ui` | **Date**: 2026-12-13 | **Spec**: [spec.md](spec.md)
**Input**: `specs/014-hero-ui/spec.md`; design handover `docs/design/hero-theme/` (merged into this
branch from `design/hero-theme-mockups` so the build and its reference travel together).

## Summary

Restyle the web UI to HeroUI v3 as designed (Hero · Advanced), lift the chat route's split layout
into the app shell so that every destination is a tab in one tab system, rebuild Todo detail as one
tab row with a properties-only rail, add a context inspector beside each chat, give consoles their
own section, and collapse overlay and tab components onto one primitive each. Built as six stacked
units on `feat/hero-ui`, four in the first wave.

## Technical Context

**Language/Version**: TypeScript 5, React 19, Node 22 (gateway)
**Primary Dependencies**: `@heroui/react` + `@heroui/styles` 3.2.6, `react-aria-components` 1.22,
Tailwind v4, React Router 7 (`createBrowserRouter`), TanStack Query 5, Vite 7
**Storage**: browser `localStorage` for the layout (key `hundredfold-chat-split-layout`); gateway
SQLite for everything the inspector reads (no schema change)
**Testing**: Vitest (web and gateway unit), Playwright (`e2e/`, `playwright.chat-grid-drop.config.ts`),
the mock-up checker (`docs/design/hero-theme/mockups/build/check.mjs`) adapted for live screenshots
**Target Platform**: desktop browsers, iOS/Android PWA and the native shell (`platform/`)
**Project Type**: web application (`packages/web`) + gateway (`packages/hundredfold`)
**Performance Goals**: switching tab or section paints in one frame (no remount of other panes);
first load no heavier than today (each tab kind stays a lazy chunk)
**Constraints**: AA contrast, 44px phone targets, no document scroll, public repo (no internal ids
in code, commits or PRs)
**Scale/Scope**: ~1,500 web source files; 18 mock-up screens, 16 in scope (calendar pair out)

## Constitution Check

| Principle | How this plan meets it |
|---|---|
| I. No upstream | Divergence is deliberate: the shell, theme and layout format depart from upstream freely. |
| II. Direction | Rung 4 (a better view of decisions the operator still makes): the inspector and Todo detail make session and Todo state legible, which II requires before more autonomy. Stated, not hidden. |
| III. Verify the premise | Every unit that changes existing behaviour (layout restore, dialogs → tabs, composer controls) writes the red test first; the v1 → v2 migration test runs against a real v1 fixture. |
| IV. Footprint Ladder | No MCP tool is added or changed. One gateway read route, no new config key. |
| V. No speculative extension | The calendar kind and calendar fields are not built (spec Out of scope). The tab-kind registry exists because 14 kinds use it today, not for future ones. |
| VI–VIII (AGENTS.md rubric) | Each unit's PR carries before/after screenshots and its own tests; QA is `principal-developer-qa` per unit and once on the whole. |

No violations; the Complexity table is empty.

## Decisions (made here so units do not re-decide them)

- **D1 Branches.** `feat/hero-ui` (from `main`, with the design handover merged in) is the
  integration branch and carries the one main PR to `main`, draft until the whole passes QA. Each
  unit branches from `feat/hero-ui` as `feat/hero-ui-<unit>` and opens its own PR against
  `feat/hero-ui`. Units rebase onto `feat/hero-ui` before their final QA. The orchestrator merges
  unit PRs into `feat/hero-ui` after their QA Pass. `feat/hero-ui` is rebased (or `main` merged in)
  when the in-flight branches of A4 land on `main`.
- **D2 Theme.** HeroUI's own stylesheet (`@heroui/styles`) is the theme. The product's semantic
  variables (`--bg`, `--text-primary/secondary/tertiary`, `--accent`, `--fill-*`, `--material-*`,
  `--separator`, `--radius-*`) become aliases of HeroUI tokens (`--background`, `--surface`,
  `--surface-secondary`, `--foreground`, `--muted`, `--accent`, `--default`, `--border`,
  `--focus`, radii 8/12/16/24), defined once in `globals.css`; call sites do not change. Mapping
  table: `research.md` R1. `heroui-bridge.css`, `heroui-glass.css`, `glass-identity.css`,
  `heroui-theme-restore.css` and `routes/chat/glass-chat.css` are deleted; the xterm palettes in
  `cli-terminal.tsx` take Hero colours. Type scale 12/14/16/18/22/28 (fixed rem), Inter.
- **D3 One primitive per role.** `components/ui` keeps exactly: `dialog` (placements `center`,
  `sheet-bottom`, `sheet-side`), `popover` (with a `hover` trigger mode that replaces
  `hover-card`'s own implementation), `menu-*` (the context menu is a Menu opened at a point),
  `tooltip`, `select`, `tabs` (in-page rows) and the pane tab strip (window level). Duplicates are
  folded in (`research.md` R4). An ESLint `no-restricted-imports` rule bans `react-aria-components`
  overlay/tab modules and `@heroui/react` overlay/tab components outside `components/ui`.
- **D4 Dialog rule.** A dialog holds only a transient action. Verdicts for every current dialog are
  in `research.md` R3; "screen" verdicts become tabs in the unit named there.
- **D5 Tab-kind registry.** `packages/web/src/shell/tabs/registry.ts` (new): each kind registers
  `{ kind, idPrefix, singleton, matchPath(pathname) → TabRef | null, toPath(ref, state) → string,
  title(ref), icon(ref), render: lazy component, minWidth? }`. The existing kinds move onto it;
  `tab-kind.ts`'s predicates become thin wrappers so existing callers keep compiling during the
  move. App kinds use ids `app:<page>` (`app:settings`, `app:org`, `app:cron`, `app:limits`,
  `app:notes`, `app:auto-dispatch`, `app:hooks`, `app:logs`, `app:skills`, `app:plugin:<id>`);
  consoles keep their session ids (a terminal is a session) and are a kind by session `engine`.
- **D6 Shell.** The layout provider (`pane-tabs-provider.tsx` and the split tree) moves from the
  chat route to the authenticated app shell. Every authenticated route renders the shell; the route
  match is turned into an open-or-focus intent (`openOrFocus(ref, { pane })`). Pages that were
  routes render inside their tab with no page chrome of their own beyond the tab body
  (`PageScaffold` loses its outer frame).
- **D7 URL and history.** The URL is the focused tab's `toPath`. A focus change caused by the
  operator (click, rail, link, palette) pushes a history entry; one caused by restore or by closing
  a tab replaces. Popstate parses the URL through the registry and focuses (re-opening if closed).
  Existing paths (`/`, `/chat/:id`, `/todos`, `/todos/:id`, `/todos/b/:board`, `/settings`,
  `/settings/plugins`, `/cron/:id`, `/skills/:name`, `/notes/*`, `/file`) keep working as deep
  links. `/more` stays the phone's More sheet.
- **D8 Layout v2.** Same storage key; `version: 2`; adds `tabState: Record<tabId, unknown>` (an app
  tab's inner location, a chat's inspector open flag); every v1 field keeps its meaning. v1 is read and upgraded (its ids are a subset
  of v2's); unknown kinds are dropped. `data-model.md` holds the schema.
- **D9 App tabs.** Singletons, closeable, not pinnable, ordered at the front of whichever strip
  holds them, drawn as an icon with the name shown when active or hovered. A new app tab opens in
  the focused pane.
- **D10 Sidebar state.** The rail selects a *section* (Chats, Consoles, or a page); the section
  decides which sidebar shows (chat list, consoles list, none). Section is shell state, not layout.
  Picking a page section opens or focuses its app tab; picking Chats or Consoles changes the
  sidebar only.
- **D11 Widths.** Desktop panes have a 360px minimum, enforced by the split handle and by the
  layout menu. Todo detail folds its rail into Overview under 720px; the chat inspector collapses
  to a toggle under 640px of pane width.
- **D12 Phone.** One pane; its strip holds every kind. The tab bar is Chat · Todos · Notes · More;
  the More sheet lists every other destination and opens or focuses its tab. Attachments open as a
  pushed full-screen view (from the in-app viewer work, A4).
- **D13 Inspector data.** One read route, `GET /api/sessions/:id/context` (`contracts/http.md`),
  aggregating what the gateway already holds; the web polls it with the session's existing query
  invalidation (no new socket event). Optional fields are omitted when unknown and the section
  hides.
- **D14 Todo groups.** A tab belongs to Todo T when it is T's Todo or sub-board tab, a chat whose
  session is linked to T, or a file/image tab opened from T. Grouping is computed, not stored;
  members are kept adjacent in their strip, the group headed by the Todo tab when it is in that
  strip.
- **D15 Consoles.** "Consoles" is the UI word (A2). The section lists terminal sessions grouped by
  host with status, New console (the host menu from today's sidebar), search. No employee-owned
  consoles (spec Out of scope).
- **D16 Scheduling UI (A4).** If `feat/scheduled-dispatch-send-later` is on `main` when U3 or U4
  starts its final pass, that unit restyles its pieces (U3: Dispatch later and the board clock chip;
  U4: the scheduled strip and Schedule split). Otherwise the unit records "not on main" in its PR
  and the separate retrofit Todo keeps them.

## Units

| Unit | Scope | Depends on | Wave |
|---|---|---|---|
| U1 Theme + primitives | D2, D3, D4 (sweep of dialogs that stay dialogs onto `ui/dialog`), lint rule, every screen restyled, phone included | none | 1 |
| U2 One tab system | D5–D12: registry, shell lift, app kinds for every destination, Settings tab with sections, intents, URL/history, layout v2 + migration, widths, phone strip and More sheet; "screen" dialogs → tabs (R3) | none | 1 |
| U3 Todo detail | FR-040–FR-045: one tab row, Comments tab, Activity feed with run lines, properties-only rail, fold under 720px, phone m-todo; D16 for Dispatch later and the clock chip | none (renders in a Todo tab as today) | 1 |
| U4 Chat inspector | FR-050–FR-054, D13: gateway route, inspector column, pared composer, header Todo links, phone context line + sheet; D16 for the strip | none | 1 |
| U5 Tabs polish | FR-023 drawing, FR-033, FR-034, FR-055, FR-056, D14: groups, running/unread, hover card, layout menu, crafted strip states | U2 | 2 |
| U6 Consoles | FR-060–FR-062, D15 | U2 | 2 |
| U7 Acceptance | SC-001–SC-007: e2e for SC-002/003, the screenshot set and the tab video, attached to the main PR | U1–U6 | 3 |

**Collisions in wave 1 and how they are avoided.** U1 changes token values and primitive internals,
not call sites; U2–U4 use only semantic tokens and `components/ui` primitives, so U1 restyles their
output when merged. U2 owns `routes/chat/layout/`, `main.tsx`, the shell and route page wrappers;
U4 owns `components/chat/` composer and the new inspector, mounted by the chat pane body through a
single slot U2 must keep (`ChatPaneBody` renders `<ChatInspectorSlot sessionId>`), so U4 does not
touch layout files. U3 owns `routes/todos/task-page/`. Merge order into `feat/hero-ui`: U1 first
if it is ready (others then rebase), otherwise first to pass.

## Project Structure

### Documentation (this feature)

```
specs/014-hero-ui/
├── spec.md
├── plan.md            # this file
├── research.md        # R1 token map, R2 tab/URL design, R3 dialog verdicts, R4 primitive inventory, R5 inspector sources
├── data-model.md      # tab ids, registry entry, layout v2
├── contracts/http.md  # GET /api/sessions/:id/context
├── quickstart.md      # how to verify each unit and the whole
├── checklists/requirements.md
└── tasks.md
```

### Source Code (repository root)

```
packages/web/src/
├── main.tsx                       # U2: routes render the shell; route → intent
├── shell/                         # U2 (new): app shell, rail sections, tab registry, intents, URL sync
│   └── tabs/registry.ts
├── routes/chat/layout/            # U2: layout lifted out; storage v2; U5: strip polish, groups, layout menu
├── routes/settings/               # U2: Settings tab with section list
├── routes/todos/task-page/        # U3
├── components/chat/               # U4: composer, inspector; U6: chat sidebar loses Terminals
├── components/consoles/           # U6 (new): consoles sidebar
├── components/ui/                 # U1: primitives, one per role
├── routes/*.css, routes/globals.css  # U1: Hero tokens, glass layers removed
└── eslint (repo root eslint.config.mjs)  # U1: no-restricted-imports rule
packages/hundredfold/src/gateway/  # U4: GET /api/sessions/:id/context
e2e/                               # U2 and U7: tab-system e2e
```

**Structure Decision**: web application; the only gateway change is one read route.

## Complexity Tracking

None.
