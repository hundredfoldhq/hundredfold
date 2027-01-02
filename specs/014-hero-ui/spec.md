# Feature Specification: Hero UI and one tab system

**Feature branch**: `feat/hero-ui`
**Created**: 2026-12-13
**Status**: Draft (no clarification round: every open point is decided below and recorded under Assumptions)
**Input**: The operator chose the **Hero · Advanced** design (`docs/design/hero-theme/`, handover
`HANDOVER.md`, screen contract `CONTRACT.md`, v4.1 wins) and asked for it to be built, with these
requirements, which win over the mock-ups where they differ:

1. Everything opens as a tab in one tab system, Settings included. No screen is a dialog.
2. Switching between chats, consoles and other sections never swaps or resets the set of open tabs.
3. Settings uses the tabbed layout.
4. UI primitives are shared wherever possible: one dialog primitive, not several.
5. Todo detail has one top-level tab row (Comments · Activity · Sub-tasks · Sessions · Files; the
   Overview tab it first had was removed, and the description sits above the row), no sub-tabs or
   filter bar under Activity; Activity is the history with runs inline in
   plain wording.
6. Todo detail's right-hand rail repeats nothing that has its own tab (no Sessions list there).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - The app looks like Hero, light and dark (Priority: P1)

The operator opens Hundredfold on a desktop or a phone and every screen has the Hero look: HeroUI v3
as designed, grey canvas with rounded white (dark: raised grey) work surfaces, Inter, blue accent, a
designed dark theme. No glass, blur or Aero styling remains.

**Why this priority**: it changes every screen at once, ships alone, and everything else is drawn on it.

**Independent Test**: load each shipped screen in light and dark at 1440×900 and 390×844 and compare
with the matching mock-up in `docs/design/hero-theme/mockups/site/hero-plus/`.

**Acceptance Scenarios**:

1. **Given** any shipped screen, **When** it renders in light or dark, **Then** its surfaces, type,
   radii and accent use the Hero tokens and no bridge or glass stylesheet is loaded.
2. **Given** the theme setting is System, **When** the OS switches appearance, **Then** the app follows.
3. **Given** any screen, **When** checked for contrast, **Then** text meets 4.5:1 (3:1 large) in both themes.

---

### User Story 2 - Everything is a tab, and switching section keeps my tabs (Priority: P1)

The operator has two panes open: a chat, a Todo and the Todos board on the left, another chat and an
image on the right. They click Settings in the rail: Settings opens as a tab (or is focused if open);
the panes, their tabs and the split are unchanged. They click Consoles, pick a console: it opens as a
tab; nothing else moves. They go back to Chats and pick a chat that is open: it is focused where it
is. Reloading the page restores exactly that layout with the same tab focused.

**Why this priority**: it is the operator's first requirement and the largest change.

**Independent Test**: open a fixed set of tabs across two panes, visit every rail destination in
turn, and compare the layout (panes, tabs, order, split sizes) before and after; reload and compare.

**Acceptance Scenarios**:

1. **Given** any open layout, **When** the operator picks any rail destination (Chats, Consoles,
   Todos, Notes, Org, Cron, Limits, Auto-Dispatch, Hooks, Activity, Skills, Settings, a plugin
   page), **Then** that destination opens as a tab or is focused, and no other tab, pane or split
   changes. A page leaves the sidebar and the current rail item as they were; only Chats and
   Consoles change the sidebar.
2. **Given** the Settings tab, **When** it is open, **Then** it shows its own section list inside
   the tab and the chosen section is remembered per tab and in the URL.
3. **Given** a deep link such as `/?session=<id>`, `/todos/PLT-214`, `/settings/engines` or `/cron/<id>`, **When** it
   is opened, **Then** the matching tab is opened (or focused) in the focused pane and the rest of
   the stored layout is kept.
4. **Given** the operator focused tabs A then B then C by navigating, **When** they press Back,
   **Then** B is focused again (re-opened if it had been closed) and the layout is otherwise kept.
5. **Given** a layout stored by the current release (format v1), **When** the new release loads,
   **Then** every tab is restored; nothing is lost.
6. **Given** a phone, **When** the operator opens destinations from the tab bar or the More sheet,
   **Then** they open as tabs in the phone's tab strip, which keeps the same mixed set.

---

### User Story 3 - Todo detail is one tab row with a properties-only rail (Priority: P1)

The operator opens a Todo (as a tab, or on the phone). Under its title and chips is the description,
in full and editable, then one tab row: Comments · Activity · Sub-tasks · Sessions · Files, with
Comments selected. The description stays there whichever tab is selected. Activity is the history:
field changes as old → new and runs as cards in plain words ("Kavya worked on this", Completed, with its
handoff). The right rail holds only properties.

**Independent Test**: open a Todo with comments, runs, sub-tasks, sessions and files at desktop and
phone widths; check each tab and that the rail holds none of them.

**Acceptance Scenarios**:

1. **Given** a Todo, **When** it renders, **Then** there is exactly one tab row with those five tabs,
   Comments selected, the description above it, and no filter bar or second row anywhere under them.
2. **Given** the Activity tab, **When** the Todo has runs, **Then** each run is one card naming
   who worked on it and the outcome, with its handoff, never "Run N".
3. **Given** the right rail, **When** it renders, **Then** it shows status, people, priority, labels,
   dates, a Schedule group, Dispatch, Auto-start and Spend, and no session tree, attachment list,
   sub-task list, comments or activity.

---

### User Story 4 - Chat shows its context outside the composer (Priority: P2)

Beside each chat is a collapsible context inspector: the session's Todos (main and others it is
linked to), model, effort, fallback and profile with Switch, the context window with Compact now,
its session tree, attachments, skills, spend and scheduled sends. The composer is reduced
to attach, the text field, Queue / Send now, voice, stop and send. The chat header links its Todos.

**Independent Test**: open a chat linked to a Todo with child sessions and attachments; check every
inspector section against the gateway's data; check the composer holds only the listed controls.

**Acceptance Scenarios**:

1. **Given** a chat, **When** the inspector is open, **Then** each section shows the gateway's value
   or is hidden when there is none; nothing shows invented data.
2. **Given** the inspector, **When** the operator presses Switch or Compact now, **Then** the same
   actions the composer offered today run.
3. **Given** a narrow pane (under the inspector's width threshold), **When** it renders, **Then**
   the inspector collapses to a toggle and the chat stays usable.

---

### User Story 5 - Tabs feel crafted (Priority: P2)

Tabs that belong to one Todo run together as a tinted group headed by that Todo. Chat tabs show a
running ring and an unread count. Hovering a tab shows a preview card. A layout menu snaps the panes
(split right, split down, 2×2). Drag-to-split stays. App pages sit at the front of a strip's unpinned tabs as
icon tabs that show their name when active.

**Independent Test**: open a Todo, its chat and a file it owns; check the group; start a turn in a
background chat and see the ring and unread count; use the layout menu.

---

### User Story 6 - Consoles have their own section (Priority: P2)

Consoles (today's terminals) get their own rail item and sidebar, like chats; the chat list loses its
Terminals section. Console tabs live in the shared strip.

**Independent Test**: open the Consoles section, start a console, check it opens as a tab in the
focused pane and the chat list no longer lists terminals.

---

### User Story 7 - Phone (Priority: P2, delivered with each story)

Each story above ships its phone surface: the mixed tab strip, the one-row Todo, the console with
its key row, the in-app file view, touch targets of at least 44px.

### Edge Cases

- A deep link names a Todo, session or file that no longer exists: the tab opens and shows the
  product's existing not-found state; the layout is kept.
- A stored layout holds a tab kind this build does not know (a downgrade, a removed plugin): it is
  dropped on restore and the rest is kept.
- The operator opens Settings while it is already open in another pane: that tab is focused where it
  is; it is never opened twice.
- A pane is dragged narrower than the minimum: the split stops at the minimum.
- A plugin page is contributed after the layout was stored: its tab restores once the plugin loads;
  a plugin that is gone drops its tab.
- Two windows on the same origin: the last writer's layout is stored; the other window keeps its own
  until reload (unchanged from today).

## Requirements *(mandatory)*

### Functional Requirements

**Theme (FR-001–FR-006)**

- **FR-001**: The web UI MUST use HeroUI v3's default design tokens for light and dark, taken from
  `docs/design/hero-theme/mockups/concepts/hero-plus/style.mjs`, mapped onto the existing semantic
  CSS variables so components keep their token names.
- **FR-002**: The bridge, glass, Aero identity and theme-restore stylesheets MUST be removed, not
  overridden. No glass, blur, gradient text or hard offset shadows remain.
- **FR-003**: Type MUST use Inter at a fixed rem scale (1.125–1.2 steps), no UI text under 11px,
  body line height 1.45–1.6.
- **FR-004**: The theme setting MUST keep Light, Dark and System.
- **FR-005**: Every state (running, failed, queued, blocked, unread, done) MUST be distinct by icon
  or text as well as colour, and focus MUST have a visible `:focus-visible` ring.
- **FR-006**: Text contrast MUST meet WCAG AA in both themes.

**Shared primitives (FR-010–FR-013)**

- **FR-010**: There MUST be one primitive per overlay role, all in `components/ui`: Dialog (with a
  sheet placement for phone and side panels, not a separate primitive), Popover (HoverCard is a
  Popover mode), Menu (context menus included), Tooltip, Select.
- **FR-011**: Every in-page tab row (Todo detail, Settings sections on phone, Cron, Auto-Dispatch,
  Org) MUST use the one `components/ui/tabs` primitive. The pane tab strip is the one window-level
  strip, used for desktop panes and the phone strip alike.
- **FR-012**: Feature code MUST NOT import overlay or tab components from `react-aria-components` or
  `@heroui/react` directly; a lint rule MUST enforce it outside `components/ui`.
- **FR-013**: A dialog MAY hold only a transient action (confirm, create, pick, a short form, the
  command palette). Anything the operator reads or works in MUST be a tab. The current dialogs that
  are screens MUST become tabs (list and verdicts in `research.md`, R3).

**One tab system (FR-020–FR-034)**

- **FR-020**: The split layout (panes, tab strips, split tree) MUST live in the app shell and hold
  every tab kind, not only on the chat route.
- **FR-021**: Every rail destination MUST be a tab kind: Todos board, Notes, Org, Cron (list and a
  job), Limits, Auto-Dispatch, Hooks, Activity (logs), Skills (list and a skill), Settings (each
  section, plugins included), and plugin-contributed pages; plus the existing chat, new chat, file,
  view, Todo, sub-board and sub-agent kinds, and consoles.
- **FR-022**: App tabs (every rail destination except chats and consoles) MUST be singletons: opening
  one that is open focuses it where it is. An app tab keeps its own inner location (Settings
  section, cron job, skill, note path) as tab state.
- **FR-023**: App tabs MUST sit at the front of their strip's unpinned tabs (pinned tabs always lead) as icon tabs that show their name when
  active or hovered, and MUST be closeable.
- **FR-024**: The rail, the section sidebars, links and the command palette MUST only open or focus
  tabs. Changing section MUST NOT add, remove, reorder or resize any tab or pane.
- **FR-025**: Which sidebar is shown (chat list or consoles list) MUST be state separate from the
  layout. Opening a page MUST NOT change it, nor the current rail item, nor reopen a folded sidebar;
  only the Chats and Consoles rail items change it. A link or reload on a page address MUST open
  on the sidebar last used (Chats when none).
- **FR-026**: The URL MUST name the focused tab (its canonical path; a chat's stays `/?session=<id>`). Opening a URL MUST open or focus
  that tab in the focused pane. Back and forward MUST move through focus history, re-opening a
  closed tab when needed.
- **FR-027**: The stored layout MUST move to format v2 under the same storage key, and v1 payloads
  MUST be read and upgraded with every tab kept. Unknown kinds MUST be dropped, not fail the restore.
- **FR-028**: No pane MAY be narrower than 360px on desktop; every tab kind MUST be usable at 360px.
- **FR-029**: Settings MUST be a tab with its own section list inside it; Settings → Plugins becomes a
  section of it.
- **FR-030**: On the phone, the layout MUST be one pane whose strip holds the same mixed tab set, and
  the tab bar and More sheet MUST open or focus tabs.
- **FR-031**: The phone tab bar MUST be Chat · Todos · Notes · More (unchanged; see Assumptions A6).
- **FR-032**: Opening a gateway file or image MUST open an in-app tab on desktop and a pushed
  full-screen view on the phone, never a browser tab.
- **FR-033**: Drag-to-split, pinning and preview (italic) tabs MUST keep working for every kind.
- **FR-034**: A layout menu MUST snap the focused pane's group: split right, split down, 2×2.

**Todo detail (FR-040–FR-045)**

- **FR-040**: Todo detail MUST have one tab row: Comments · Activity · Sub-tasks · Sessions · Files,
  with Comments selected by default, the same in a route-free Todo tab, a Todo tab at pane width and
  on the phone. The description MUST sit under the title and chips and above the tab row, shown in
  full and editable, whichever tab is selected. Contributed sections follow the description on the
  Todo's own page.
- **FR-041**: Comments MUST be its own tab with the comment composer.
- **FR-042**: Activity MUST be the history feed: field changes as old → new, session links,
  comments, and runs as cards in plain words ("<who> worked on this", the outcome, its handoff), as
  `specs/016-threads-conversations/spec.md` section 3 details. It MUST NOT carry a filter bar or sub-tabs.
- **FR-043**: The right rail MUST hold properties only: status, people, priority, labels, dates, a
  Schedule group (start, deadline, Dispatch later when available), Dispatch (held by, Open / Detach),
  Auto-start and Spend. Nothing with its own tab may repeat there.
- **FR-044**: Below 720px of pane width, and on a phone, the rail MUST fold into a collapsed
  Properties disclosure ("All properties") above the description. A chip that opens a picker drawn in
  the rail MUST open it.
- **FR-045**: The board MUST show the clock chip ("Starts Mon 09:00") on a Todo with a scheduled
  dispatch, once scheduled dispatch is on `main` (A4).

**Chat (FR-050–FR-056)**

- **FR-050**: Each chat MUST have a collapsible context inspector column, its open state remembered
  per tab.
- **FR-051**: The inspector MUST show, when the gateway has them: the session's Todos (main, and any
  other Todo the session is linked to), engine, model, effort, fallback and profile with Switch; the
  context used of the window with Compact now; its session tree; attachments; the
  agent's skills and attached MCP servers; spend; and scheduled sends (A4).
- **FR-052**: The gateway MUST serve the inspector's data not already served elsewhere from one new
  read route (`contracts/http.md`); the context meter and session tree use the existing
  `context-usage` and `children` routes.
- **FR-053**: The composer MUST hold only attach, the text field, Queue / Send now, voice, stop and
  send (with a Schedule split when send-later is on `main`, A4). The model chooser and Compact now
  move to the inspector.
- **FR-054**: The chat header MUST link the session's main Todo and its other Todos, main first.
- **FR-055**: Chat tabs MUST show a running indicator and an unread count.
- **FR-056**: Tabs that belong to one Todo (its Todo tab, its sessions' chats, its files) MUST run
  together as a tinted group headed by that Todo; hovering a tab MUST show a preview card.

**Consoles (FR-060–FR-062)**

- **FR-060**: Consoles (terminal sessions) MUST have their own rail item and sidebar (sections by
  host, status, New console, search). The chat list MUST lose its Terminals section.
- **FR-061**: Console tabs MUST live in the shared strip like any tab.
- **FR-062**: The phone console MUST show its key row (Esc, Tab, Ctrl, ↑, ↓, ^C) with 44px targets.

### Out of scope (each with its reason)

| Shown in the mock-ups | Why not built here |
|---|---|
| Calendar view, Settings → Calendar, calendar side lists, the Calendar phone tab | Its data and scheduler are spec 013 (`spec/todo-calendar`), which is at its spec gate and not built. Building a view with no data is speculative (Principle V). The tab system takes a calendar tab kind in one line when 013 lands. |
| Todo rail Schedule fields: estimate, progress, minimum chunk, Add to calendar | Same: they are spec 013 data. Start and deadline exist and are shown. |
| Context window broken down by source | Engines report one context total (`contextTokens` / `contextWindow`), not a breakdown. Shown as one meter. |
| Workspace in the inspector (branch, ahead/dirty, changed files) | Sessions run on remote build hosts through the staging layer; the gateway has no probe of a session's git state. Needs its own gateway design; a follow-up Todo. |
| Agent consoles that are read-only with Take over | The product has no agent-owned console: a console is an operator-opened shell. Nothing to take over. |
| Scheduler proposals ("Scheduler proposes 3 changes"), at-risk flags, capacity | Spec 013. |
| Send-later strip, Schedule split, Dispatch later, board clock chip, *if* their branch is not on `main` when U3/U4 make their final pass | They are being built on `feat/scheduled-dispatch-send-later`. They are restyled here only once on `main`; otherwise a separate retrofit owns them (A4, plan D16). |
| Old → new values for every field change in Activity | The gateway records old and new values for status and sprint only; other edits record which fields changed. Those lines name the fields ("changed the priority and due date"). Recording values is a gateway change for a follow-up. |
| The tool list in the inspector | The gateway decides which MCP servers attach (`Employee.mcp`, `hundredfoldMcp`, `toolset`) but not the tools they expose, and engines add their own built-ins. The inspector shows skills and the attached MCP servers instead. |

### Key Entities

- **Tab**: an id in a kind's prefixed namespace, or a bare session id (`data-model.md`). Kinds:
  session (drawn as a chat or a console), new-chat, file, view, todo, todo-board, todos, subagent,
  and app (`app:<page>`).
- **Layout v2**: split tree of groups (as v1) plus per-tab state (an app tab's inner location, a
  chat's inspector state) and the focus history.
- **Session context**: the read model behind the inspector (`contracts/http.md`).

## Success Criteria *(mandatory)*

- **SC-001**: Every mock-up screen the product has today (chat, chat-solo, viewer, console, board,
  todo, palette, org, utility/Cron, limits, settings; m-chat, m-board, m-todo, m-viewer, m-console)
  renders in Hero in light and dark, at 1440×900 and 390×844, with zero AA contrast failures and no
  document scroll.
- **SC-002**: Visiting every rail destination in turn leaves the layout byte-identical apart from
  the focused tab (an e2e test asserts it).
- **SC-003**: A v1 layout fixture restores with 100% of its tabs.
- **SC-004**: `rg` finds no import of an overlay or tab component from `react-aria-components` or
  `@heroui/react` outside `components/ui`, and the lint rule fails a file that adds one.
- **SC-005**: No screen opens as a dialog (R3's list is empty of "screen" verdicts at the end).
- **SC-006**: The PR carries before/after screenshots of each screen (light and dark, desktop and
  phone) and a short video of the tab requirements (US2).
- **SC-007**: The web package's tests, typecheck and lint pass; the e2e suites for chat grid and
  tabs pass.

## Assumptions

- **A1**: No clarification round with the operator (their instruction). Decisions are recorded here
  and in `plan.md`; where the design does not fit the product it is adapted and said so.
- **A2**: "Consoles" is the UI name for today's terminal sessions (the contract renames them); the
  API, `docs/terminals.md` and config keep "terminal".
- **A3**: Activity on the phone is the same feed; the attachment row the phone mock-up kept beside
  Files is dropped (it repeats the Files tab; the contract itself calls it a compromise).
- **A4**: Send-later, scheduled dispatch and the in-app file viewer are built on their own branches
  (`feat/scheduled-dispatch-send-later`, `fix/web-in-app-file-viewer`). The viewer branch is merged
  into this work (plan D1) and its `view:` kind is used as is. Send-later is restyled only once on
  `main` (plan D16). Neither is rebuilt here.
- **A9**: Members (invited people with board access) keep their own three routes and get the
  restyle only; the tab shell is the operator's (plan D17).
- **A5**: App tabs are not pinnable (they are already ordered ahead of the other unpinned tabs); they are closeable.
- **A6**: The phone tab bar keeps Notes in its third slot until the calendar exists; the handover
  puts Calendar there only alongside spec 013.
- **A7**: The palette (⌘K) stays an overlay: it is a transient action, not a screen.
- **A8**: Values the mock-ups invented (thread text, uptimes, capacity) are not product data and are
  not reproduced.
