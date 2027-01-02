# Implementation Plan: Hero UI and one tab system

**Branch**: `feat/hero-ui` | **Date**: 2026-12-13 (rev. 2 after analyze) | **Spec**: [spec.md](spec.md)
**Input**: `specs/014-hero-ui/spec.md`; design handover `docs/design/hero-theme/` and the in-app file
viewer branch (`fix/web-in-app-file-viewer`), both merged into this branch (D1).

## Existing infrastructure (Principle VII)

Verified against `feat/hero-ui` at the commit that adds this revision. Paths are under
`packages/web/src/` unless they start with `packages/` or name a repo-root file.

| `path:line` | What it is | Use / reject |
|---|---|---|
| `main.tsx:161` | `createBrowserRouter`: every page is its own route; `ChatPage` (`:28`) owns the layout | Use: routes stay as deep links, each resolves to an open-or-focus intent (D6, D7) |
| `lib/app-routes.ts:18-40` | route table (`chat`, `cron-detail`, `todo-detail`, `settings`, `settings-plugins`, `skill-detail`, `view`, `plugin-contributed` …) | Use: source for the app kinds and their paths (data-model) |
| `routes/chat/layout/split-layout.ts:15-24` | layout doc: a layout must hold a chat or a standalone tab, else it empties; working set and URL see chats only | Change: the anchor rule (D6) |
| `routes/chat/layout/split-layout.ts:263` | `holdsAnchor`: chat or standalone tab | Change (D6) |
| `routes/chat/layout/split-layout.ts:842` | `evictToCap` keeps the last anchor group | Change with the anchor rule (D6) |
| `routes/chat/layout/split-layout.ts:187` | `workingSetFromLayout`: chats only, gives `focusedId` | Keep for the working-set projection; stop using its `focusedId` as the route (D6) |
| `routes/chat/layout/split-layout-storage.ts:11-12,22,85,93` | key `hundredfold-chat-split-layout`; `version: 1`; restore discards any other version | Change: v2 read with v1 upgrade (D8) |
| `routes/chat/working-set.ts:16` | `hundredfold-chat-working-set`, which the layout writes as its projection | Keep, chats only (D6) |
| `routes/chat/layout/use-split-working-set.ts:82`, `routes/chat/page.tsx:791-792,934`, `routes/chat/layout/pane-tabs-provider.tsx:108,114`, `routes/chat/layout/split-geometry.ts:214`, `routes/chat/use-todos-tab-page.ts:96`, `routes/chat/grid-drop-target.ts:20` | readers of the working set's `focusedId` as "the route's chat" (all in U2's files) | Change: read the focused tab instead (D6, T205) |
| `routes/chat/layout/tab-kind.ts:21,65-72` | `PaneTabKind`; `paneTabKind` falls back to chat for any string | Change: explicit unknown-kind rule (D5) |
| `routes/chat/layout/view-tab.ts:18` | `view:` kind (any gateway file); still parses legacy `image:` ids | Use as is (merged from the viewer branch) |
| `routes/chat/layout/pinned-order.ts:11` | `isStandaloneTab` (pinned tabs anchor a layout) | Folded into the new anchor rule |
| `routes/chat/layout/pane-tabs-provider.tsx:170` | `PaneTabsProvider`, mounted by the chat route | Move to the shell (D6) |
| `routes/chat/layout/pane-tab-strip.tsx:83` | the pane tab strip | Keep as the one window-level strip; U5 polishes |
| `routes/chat/mobile-session-tabs.tsx:105` | the phone's own strip | Change: drawn with the pane strip's tab item (U2) |
| `components/chat/chat-route-helpers.ts:72-73` | `sessionPath`: canonical chat URL is `/?session=<id>` | Use (D7) |
| `routes/chat/legacy-chat-redirect.tsx:4-11` | `/chat/:id` redirects to `/?session=`; refuses a second chat URL model | Keep |
| `routes/contributed-route.tsx:22-27,181` | a plugin contributes route paths with `:param` segments | Use: app kind keyed by contribution (D5) |
| `routes/member/member-routes.tsx:24-33` | members have three routes and no Settings | Members stay outside the tab shell (D17) |
| `routes/settings/page.tsx:254-1366` | Settings as one long page of `Section`s | Change: a tab with a section list (data-model "Settings sections") |
| `components/shell/page-scaffold.tsx:26` | page frame primitives | Use: the new shell lives in `components/shell/` too (D6) |
| `plugins/sdk/host-bridge.ts:27`, `components/ui/aria-router.tsx:17` | plugin navigation and link routing | Change: both go through `openOrFocus` (T207) |
| `routes/app.css:5-30` | stylesheet order: HeroUI theme map after `globals.css`, radius names put back, HeroUI theme variables and variants file deliberately not imported | Change in U1a (D2) |
| `routes/globals.css:4` | `@custom-variant dark` on `data-theme`, never prefers-color-scheme | Keep (D2) |
| `lib/themes.ts:1` | `ThemeId = 'dark' | 'light' | 'system'` | Keep |
| `routes/settings/appearance-pickers.tsx:133` | `TransparencyPicker` (glass) | Remove (U2, with the Settings split; U1a's CSS removal makes it inert first) |
| `components/ui/dialog.tsx:25`, `components/ui/lazy-overlay.tsx:11`, `components/ui/hover-card.tsx:224`, `components/ui/tabs.tsx:3` | the overlay and tab primitives | Consolidate (D3, research R4) |
| `eslint.config.mjs:145-165` | `no-restricted-imports`: `@heroui/react` only from `components/ui`, by deep path | Extend to `react-aria-components` (T107) |
| `routes/todos/task-page/task-page.tsx:61`, `props-rail.tsx:217`, `runs.tsx:40`, `activity-feed.ts:61` | Todo detail, the rail's session tree, runs, the feed | Change (U3) |
| `components/chat/chat-pane.tsx:113` (769 lines) | the chat pane; renders terminals by engine (`lib/terminal-session.ts:5`) | U4 adds the inspector slot; U2 stays out of this file |
| `components/chat/chat-input.tsx:32`, `components/chat/model-picker-panels.tsx:20` | the composer and its model picker | Change (U4) |
| `components/chat/sidebar-terminals.tsx:26` | Terminals section of the chat sidebar | Move to the Consoles sidebar (U6) |
| `packages/hundredfold/src/gateway/api.ts:2409-2414` | **existing** `GET /api/sessions/:id/context?message=` (search-hit window) | Reject the name: the new route is `/inspector` (D13) |
| `packages/hundredfold/src/gateway/session-context-api.ts:29,199`; `lib/api-context-usage.ts:20,47` | `GET /api/sessions/:id/context-usage`: tokens, window, auto-compact, compact availability | Use for the context meter and Compact now (D13) |
| `packages/hundredfold/src/gateway/api.ts:2400-2401` | `GET /api/sessions/:id/children` | Use for teammates (D13) |
| `packages/hundredfold/src/sessions/registry.ts:563` | session ids are `uuidv4()`: no colon | Basis of the unknown-kind rule (D5) |

## Summary

Restyle the web UI to HeroUI v3 as designed (Hero · Advanced), lift the chat route's split layout
into the app shell so every destination is a tab in one tab system, rebuild Todo detail as one tab
row with a properties-only rail, add a context inspector beside each chat, give consoles their own
section, and collapse overlay and tab components onto one primitive each. Built as stacked unit
PRs on `feat/hero-ui`, four units in the first wave.

## Technical Context

**Language/Version**: TypeScript 5, React 19, Node 22 (gateway)
**Primary Dependencies**: `@heroui/react` + `@heroui/styles` 3.2.6, `react-aria-components` 1.22,
Tailwind v4, React Router 7, TanStack Query 5, Vite 7
**Storage**: `localStorage` for the layout; gateway SQLite read only, plus one index (U4, `work-items/migrate.ts`) so the inspector's session→Todo lookup does not scan the events table
**Testing**: Vitest (web, gateway), Playwright (`e2e/`), axe or the mock-up checker for contrast
**Target Platform**: desktop browsers, the PWA and the native shell (`platform/`)
**Project Type**: web application + gateway
**Performance Goals**: switching tab or section repaints only the focused pane; each kind stays a
lazy chunk; first load no heavier than today
**Constraints**: AA contrast, 44px phone targets, no document scroll; public repo
**Scale/Scope**: 18 mock-up screens, 16 in scope (calendar pair out)

## Constitution Check

| Principle | How this plan meets it |
|---|---|
| I. No upstream | The shell, theme and layout format diverge freely. |
| II. Direction | Rung 4: the inspector and Todo detail make session and Todo state legible, which II requires before more autonomy. It stops there because this is a UI rebuild the operator asked for, not a scheduling change. |
| III. Verify the premise | Red tests first wherever existing behaviour changes: v1 layout restore, the anchor rule, dialogs → tabs, the composer, the Todo rail and tab row. |
| IV. Footprint Ladder | No MCP tool added or changed. One gateway read route, no config key. |
| V. No speculative extension | No calendar kind or fields (Out of scope). The kind registry has 15 consumers on day one. |
| VI. Tests that can fail | Tests on branching logic: registry parsing and the unknown-kind rule, v1→v2 upgrade, anchor rule, URL ⇄ focus, route auth parity, the inspector's null handling. No snapshot tests; the lint rule's test runs ESLint on a fixture (not a source-reading test). |
| VII. `file:line` table | Above. |
| VIII. Comments stay true | `split-layout.ts:15-24`, the `app.css` header and `docs/terminals.md` describe behaviour this changes; each is rewritten in the unit that changes it (U2, U1a, U6). |

No violations; Complexity Tracking is empty.

## Decisions (made here so units do not re-decide them)

- **D1 Branches.** `feat/hero-ui` (from `main`) carries the design handover and the in-app viewer
  branch merged in, and the one main PR (https://github.com/hundredfoldhq/hundredfold/pull/611),
  draft until the whole passes QA. The viewer branch is in so U2 builds on its `view:` kind
  (`view-tab.ts:18`) rather than colliding with it; whenever that branch moves, the orchestrator
  merges its head in again, and the main PR's body says it must land after (or with) the viewer's
  own PR. Units branch from `feat/hero-ui` as `feat/hero-ui-<unit>`, open their own PR against
  it, and rebase onto it before their final QA. The orchestrator merges unit PRs after their QA Pass.
- **D2 Theme.** HeroUI's stylesheet is the theme. In `app.css`, U1a imports HeroUI's default theme
  variables in place of `heroui-bridge.css`; HeroUI's variants file stays out, so dark mode stays on
  `data-theme` (`globals.css:4`). If HeroUI's variables file keys its dark values on
  prefers-color-scheme rather than a class or attribute, U1a puts its light and dark values under
  `:root` and `[data-theme="dark"]` in `globals.css` instead (taken from the installed package
  version, with a comment naming it). The product's semantic variables become aliases of HeroUI
  tokens (research R1), so call sites do not change. The radius put-back after the theme map
  (`app.css` header) stays, with Hero's radii 8/12/16/24. `heroui-bridge.css`, `heroui-glass.css`,
  `glass-identity.css`, `heroui-theme-restore.css` and `routes/chat/glass-chat.css` are deleted;
  `TransparencyPicker` goes (U2, T207); the xterm palettes take Hero colours. Type: Inter, 12/14/16/18/22/28.
- **D3 One primitive per role** (research R4): `dialog` (placements `center`, `sheet-bottom`,
  `sheet-side`, and a lazy-loading mode), `popover` (with a hover/focus trigger mode),
  `menu-*` (the context menu is the menu opened at a point), `tooltip`, `select`, `tabs` (in-page
  rows) and the pane tab strip (window level). Folded-in components keep their export names as thin
  wrappers until every caller has moved, so U1a changes no file another wave-1 unit owns.
- **D4 Dialog rule.** A dialog holds only a transient action (confirm, create, pick, a short form,
  the palette). Verdicts for every current dialog: research R3.
- **D5 Tab-kind registry** at `components/shell/tabs/registry.ts` (data-model "Registry entry").
  - Every kind but sessions owns a prefix: an id matching `^[a-z][a-z0-9-]*:` belongs to the kind
    owning that prefix, and an id with such a prefix that no kind owns is **unknown** and dropped on
    restore. An id with no such prefix is a **session** (session ids are UUIDs with no colon,
    `registry.ts:563`).
  - A session tab is drawn as a chat or a console by its session's engine
    (`lib/terminal-session.ts:5`), as `chat-pane.tsx` does today: registry calls get a
    `ctx: { session(id) }` read from the sessions query cache, and fall back to the chat drawing
    until it loads. Console tabs therefore keep bare session ids, and no v1 id is rewritten.
  - App kinds: `app:settings`, `app:org`, `app:cron`, `app:limits`, `app:notes`,
    `app:auto-dispatch`, `app:hooks`, `app:logs`, `app:skills`, and `app:contrib:<contributionId>`
    for a plugin route (its `:param` values are tab state, `contributed-route.tsx:22-27`).
  - `tab-kind.ts`'s predicates become wrappers over the registry so callers keep compiling.
- **D6 Shell and anchors.** `PaneTabsProvider` (`pane-tabs-provider.tsx:170`) and the split tree
  move from the chat route to the authenticated shell in `components/shell/`. Every authenticated
  route renders the shell, and its match becomes an `openOrFocus` intent.
  - **Anchors:** every tab is an anchor. The rule "a layout must hold a chat or a standalone tab"
    (`split-layout.ts:15-24,263,842`) existed because the chat route needed a chat. The shell does
    not, so the layout empties only when its last tab closes, and an empty layout shows today's
    new-chat empty pane. Document tabs opened from a chat still open in that chat's group and draw
    over it, as today. A document tab in a group with no chat draws on its own, as a dragged-out
    one does today. Document tabs opened from a chat belong to it and close with it (today's `strandedFiles`, `split-layout.ts:487-496`); anchoring decides only when the layout empties.
  - **Working set:** `workingSetFromLayout` and its projection to `hundredfold-chat-working-set`
    (`working-set.ts:16`) stay, chats only: they feed session pruning
    (`use-split-working-set.ts:82`) and older builds. The places that read its `focusedId` as
    "the route's chat" read the shell's focused tab instead.
- **D7 URL and history.** The URL is the focused tab's canonical path (data-model). A chat's is
  `/?session=<id>` (`chat-route-helpers.ts:72-73`), and `/chat/:id` stays a redirect
  (`legacy-chat-redirect.tsx`). An operator focus (click, rail, link, palette) pushes a history
  entry. Restoring or closing replaces it. Popstate resolves the URL through the registry and
  focuses its tab, re-opening it if it was closed. Every path in `app-routes.ts` still deep-links,
  and `/more` stays the phone's More sheet.
- **D8 Layout v2.** Same key, `version: 2`, plus `tabState` keyed by tab id; every v1 field keeps
  its meaning. v1 payloads are upgraded (`tabState: {}`); unknown kinds (D5) are dropped; app tabs
  are ordered ahead of a group's other unpinned tabs.
- **D9 App tabs.** Singletons, closeable, not pinnable, first in their strip after the pinned tabs, drawn as an icon with
  the name shown when active or hovered. A new one opens in the focused pane.
- **D10 Section state.** The rail selects a section: Chats or Consoles, the two items with a sidebar
  of their own. The section decides which sidebar shows (chat list or consoles list) and which of the
  two items reads as current, and is shell state, not layout. A page (Todos, Org, ...) is not a
  section: picking one only opens or focuses its app tab, so the sidebar and the current item stay
  as they are, a folded sidebar stays folded, and focusing or closing tabs and Back and Forward
  never hide it. Picking Chats or Consoles changes only the sidebar. A link or reload on a page
  address opens on the sidebar last used, Chats when none was kept (the chat address is Chats;
  Consoles has no address). The phone has no rail and is unchanged. (Revised from "a page has no
  sidebar": picking a page used to drop the sidebar and shift the layout.)
- **D18 Inspector open state** is a small per-session store (`localStorage` key
  `hundredfold-chat-inspector`, a map of session id to open), not layout tab state. The inspector
  belongs to a chat, not to the tab it is shown in, so U4 does not wait on U2's `tabState`.
- **D19 Sheets.** A long `sheet-bottom` body scrolls inside the sheet (`overflow-hidden` on the
  box, `min-h-0 overflow-y-auto` on the body) so the handle stays put. The 85dvh cap stays: the
  More sheet and the inspector sheet hold no text input, so the on-screen keyboard does not cover them.
- **D11 Widths.** Desktop panes have a 360px minimum (split handle, drop logic, layout menu). Todo
  detail folds its rail into a disclosure above the description under 720px of pane width; the chat inspector collapses to
  a toggle under 640px.
- **D12 Phone.** One pane, whose strip holds every kind. The tab bar is Chat · Todos · Notes ·
  More, and the More sheet opens or focuses tabs. Files open as the viewer's pushed view.
- **D13 Inspector data.** A new `GET /api/sessions/:id/inspector` (contracts/http.md) for what
  no route serves yet: Todos, engine/effort/fallback/profile, attachments, skills, spend and
  scheduled sends. The context meter and Compact now use the existing `context-usage` route and
  client (`api-context-usage.ts:47`); teammates use the existing `children` route. The name
  `/context` is taken (`api.ts:2409-2414`).
- **D14 Todo groups.** A tab belongs to Todo T when it is T's Todo or sub-board tab, a chat whose
  session is linked to T, or a `view:` tab opened from T. Group membership is computed, not stored.
  Members are kept adjacent in their strip, headed by the Todo tab when it is there.
- **D15 Consoles.** "Consoles" is the UI word for terminal sessions (A2). The sidebar groups them by
  host, with status, New console (today's host menu) and search. There are no agent-owned
  consoles (Out of scope).
- **D16 Scheduling UI.** Send-later and dispatch-later are on `feat/scheduled-dispatch-send-later`,
  which conflicts with the viewer branch on gateway files and is not merged here. If it is on
  `main` when U3 or U4 starts its final pass, that unit merges `main` and restyles its pieces (U3:
  Dispatch later and the board clock chip; U4: the scheduled strip and Schedule split). Otherwise
  the unit's PR says "not on main", and the separate retrofit Todo keeps them.
  **Landed:** the retrofit merged `main` into the send-later branch and restyled the strip, the Schedule split,
  Dispatch later and the board clock chip (T113) there, on the app's own popover, menu and picker shells.
- **D17 Members.** Members (`member-routes.tsx:24-33`) get the restyle only. They stay outside the
  tab shell, with their three routes, and their sign-ins dialog stays a transient dialog.

## Units

| Unit | Scope | Owns (wave-1 file ownership) | Depends on | Wave |
|---|---|---|---|---|
| U1a Theme and primitives | D2, D3 internals, lint rule, xterm palette; **first PR is T106a alone** (dialog `sheet-bottom`/`sheet-side` placements), merged early so U2 and U4 can use it | the stylesheet import lines `main.tsx:22` and `routes/chat/page.tsx:27` (removal only), `routes/*.css`, `routes/globals.css`, `routes/app.css`, `components/ui/**` except `image-lightbox.tsx`, `lib/themes.ts`, `components/global-search.tsx`, `components/cli-terminal.tsx`, `packages/web/vite.config.ts` (UI font preload, and removing the then-unused `heroui-theme-map` alias), the PWA manifest colours, `packages/web/index.html` (theme-color only), `src/fonts/` (Inter; Geist Mono stays for code), and path-only fixes in tests elsewhere that read a deleted stylesheet, `eslint.config.mjs`, `components/stt/**`, `routes/cron/page.tsx`, `routes/auto-dispatch/**`, `routes/todos/todo-filter-sheet*` | none | 1 |
| U2 One tab system | D5–D12, D17's routing; "screen" dialogs → tabs (R3) | `main.tsx` (except U1a's one import line), `components/pill-nav.tsx` (the rail), `components/page-layout.tsx`, `lib/app-routes.ts`, `components/shell/**`, `routes/chat/layout/**`, `routes/chat/*.ts(x)` (except U1a's one import line in `page.tsx`; not `components/chat/`), `routes/settings/page.tsx`, `routes/settings/appearance-pickers.tsx`, route page wrappers, `plugins/sdk/host-bridge.ts`, `routes/todos/board/**`, `routes/todos/task-page/attachment-preview.tsx`, `routes/todos/sprints/**`, `components/chat/subagent-transcript-dialog.tsx`, `components/chat/thread-peek.tsx`, `components/chat/doc-view.tsx`, `components/chat/doc-view-test-id.ts` (DocView dispatches through the registry), `components/ui/image-lightbox.tsx`, `e2e/` | T211 (More sheet) waits on U1a's first PR (dialog placements) | 1 |
| U3 Todo detail | FR-040–FR-045 | `routes/todos/task-page/**` except `attachment-preview.tsx` | none | 1 |
| U4 Chat inspector | FR-050–FR-054, D13 | `components/chat/**` except the four U2 files above and `sidebar-terminals.tsx`; `packages/hundredfold/src/gateway/` (new route) | T407 (phone sheet) waits on U1a's first PR | 1 |
| U5 Tabs polish | FR-023 drawing, FR-033, FR-034, FR-055, FR-056, D14 | strip and layout files | U2 | 2 |
| U6 Consoles | FR-060–FR-062, D15 | `components/chat/sidebar-terminals.tsx`, `components/consoles/**`, `docs/terminals.md` | U2 | 2 |
| U1b Screen restyle | every screen's spacing, surfaces and states against the mock-ups; contrast and no-scroll check | any screen file | U1a–U6 | 3 |
| U7 Acceptance | SC-001–SC-007 evidence, whole-suite run | none | U1b | 4 |

A wave-1 unit that needs a change in a file another wave-1 unit owns asks the orchestrator, and does
not make it. Three consequences are settled here:
- **Navigation:** the chat sidebar (`components/chat/chat-sidebar.tsx`, U4's) and the palette
  (`components/global-search.tsx`, U1a's) are not edited for navigation in wave 1. They keep
  navigating through router links, which D6/D7 turn into open-or-focus intents.
- **Clock chip:** on the D16 path, the board clock chip (`routes/todos/board/card.tsx`, U2's) is done
  in U1b, not U3.
- **Ordering:** wave-1 dependencies are in the Units table and are handled by ordering, not by
  editing across units. U1a changes token values and primitive internals, not call sites, so U2–U4 pick up the
look when U1a merges. Merge order into `feat/hero-ui` is first to pass, and the others rebase.

## Project Structure

### Documentation (this feature)

```
specs/014-hero-ui/
├── spec.md
├── plan.md            # this file
├── research.md        # R1 token map, R2 tab/URL design, R3 dialog verdicts, R4 primitives, R5 inspector sources
├── data-model.md      # tab ids and paths, registry entry, layout v2, Settings sections
├── contracts/http.md  # GET /api/sessions/:id/inspector
├── quickstart.md
├── checklists/requirements.md
└── tasks.md
```

### Source Code (repository root)

```
packages/web/src/
├── main.tsx                         # U2
├── components/shell/                # U2: app shell, rail sections, tabs/registry.ts, intents, URL sync
├── routes/chat/layout/              # U2 (storage v2, anchors); U5 (strip polish, groups, layout menu)
├── routes/settings/page.tsx         # U2: Settings tab with sections
├── routes/todos/task-page/          # U3
├── components/chat/                 # U4: composer, inspector slot in chat-pane.tsx
├── components/consoles/             # U6
├── components/ui/                   # U1a
└── routes/*.css                     # U1a
packages/hundredfold/src/gateway/    # U4: GET /api/sessions/:id/inspector
e2e/                                 # U2, U7
```

## Complexity Tracking

None.
