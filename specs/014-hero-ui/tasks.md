# Tasks: Hero UI and one tab system

Seven units, each on its own branch `feat/hero-ui-<unit>` cut from `feat/hero-ui`, with its own PR
against `feat/hero-ui` and its own principal QA. Wave 1 (U1–U4) starts at once; wave 2 (U5, U6)
starts when U2 is merged into `feat/hero-ui`; U7 starts when U1–U6 are merged. The main PR
(`feat/hero-ui` → `main`) is readied only after U7 and a QA pass on the whole.

Every unit:
- reads `spec.md`, `plan.md` (Decisions), `research.md` and `data-model.md` first; the decisions
  there are made and are not re-opened in the unit (raise a disagreement with the orchestrator);
- uses only semantic tokens and `components/ui` primitives in new or changed UI (plan, Collisions);
- writes the red test first where it changes an existing behaviour (Principle III);
- runs only the touched tests while iterating, and `pnpm --filter ./packages/web test`,
  `typecheck` and `lint` once at the end (plus the gateway package's tests for U4);
- checks its screens in the live app (quickstart.md), desktop 1440×900 and phone 390×844, light
  and dark, and attaches before/after screenshots to its PR (`gh pr edit --attach`);
- keeps the repository public-safe: no internal ids, hosts, people or projects in code, commits,
  PR text or screenshots;
- rebases onto `feat/hero-ui` before its final QA.

## U1: Theme and primitives

- [ ] T101 Red test: a render test that fails while any of the four bridge/glass stylesheets or
  `glass-chat.css` is imported.
- [ ] T102 `globals.css`: semantic variables as aliases of HeroUI tokens for light and dark
  (research R1); type scale 12/14/16/18/22/28 fixed rem; Inter; `:focus-visible` ring.
- [ ] T103 Delete `heroui-bridge.css`, `heroui-glass.css`, `glass-identity.css`,
  `heroui-theme-restore.css`, `routes/chat/glass-chat.css` and their imports; remove glass/blur
  utilities left in components (`rg -n "backdrop|blur|glass"`).
- [ ] T104 `cli-terminal.tsx` xterm palettes to Hero colours (light and dark).
- [ ] T105 Theme picker: Light, Dark, System (unchanged ids); remove any Aero/glass option.
- [ ] T106 Primitives (research R4): `lazy-overlay` → `dialog` loading mode; `hover-card` →
  `popover` hover mode; `todo-filter-sheet` → `dialog` `sheet-bottom`; `dictation-unavailable-modal`
  → `dialog`; local tab rows in `routes/cron/page.tsx` and `routes/auto-dispatch/sessions-list.tsx`
  → `ui/tabs`; `toggle-switch` folded into `switch` if it duplicates it. Each call site's tests
  updated.
- [ ] T107 ESLint `no-restricted-imports` in `eslint.config.mjs`: `react-aria-components` overlay
  and tab modules and `@heroui/react` overlay/tab components banned outside `components/ui`; a
  fixture test that the rule fires.
- [ ] T108 Restyle pass over every shipped screen against the mock-ups (chat, board, todo, palette,
  org, cron, limits, settings, notes, skills, hooks, auto-dispatch, logs; phone chat, board, todo,
  more): spacing on the 4px scale, radii, surfaces (canvas / panel / well), state glyphs with text.
  No layout changes that belong to U2–U6.
- [ ] T109 Contrast check (adapt `docs/design/hero-theme/mockups/build/check.mjs` or Playwright +
  axe) over those screens, light and dark: zero AA failures; no document scroll.

## U2: One tab system

- [ ] T201 Red test (Principle III): restore a real v1 layout fixture with the new code path; it
  must keep every tab (fails against a naive version bump).
- [ ] T202 `shell/tabs/registry.ts` (data-model "Registry entry"); move the existing kinds onto it;
  `tab-kind.ts` predicates delegate to it.
- [ ] T203 Layout v2 in `split-layout-storage.ts` (data-model): `tabState`, upgrade from v1, drop
  unknown kinds, app tabs ordered first in a group.
- [ ] T204 Lift `PaneTabsProvider` and the split tree to the authenticated app shell
  (`shell/`); every authenticated route renders the shell.
- [ ] T205 App kinds `app:*` for every destination (data-model table), each rendering its existing
  page body inside the tab; `PageScaffold` without an outer page frame.
- [ ] T206 Settings tab with its own section list (desktop: list beside content; phone: `ui/tabs`
  or a list that pushes); Settings → Plugins as a section; section is tab state and in the URL.
- [ ] T207 Intents: `openOrFocus(ref, { pane? })`; rail, sidebars, links (`AriaRouter`), palette and
  plugin host navigator (`plugins/sdk/host-bridge`) call it. Section (which sidebar shows) is shell
  state (plan D10).
- [ ] T208 URL and history (plan D7): focused tab ⇄ URL; push on operator focus, replace on
  restore/close; popstate focuses (re-opening if closed); every existing path deep-links.
- [ ] T209 Minimum pane width 360px in the split handle and drop logic; each kind renders at 360px.
- [ ] T210 Phone: one pane, the strip holds every kind (drawn with the pane strip's tab item); tab
  bar Chat · Todos · Notes · More; More sheet (`ui/dialog` sheet) opens or focuses tabs.
- [ ] T211 Screen dialogs → tabs (research R3, rows marked U2): sub-agent transcript, sub-board,
  attachment gallery and image lightbox (desktop tab, phone pushed view; reuse the in-app viewer if
  on `main`), thread peek → preview tab, sprints → Todos board tab panel, member sign-ins → member
  Settings section.
- [ ] T212 e2e (`e2e/`): open a fixed two-pane layout, visit every rail destination, assert the
  serialized layout is unchanged except the focused tab (SC-002); reload restores it; Back/Forward
  focus; deep links open in the focused pane.

## U3: Todo detail

- [ ] T301 Red tests: the page renders exactly one tab row with the six tabs; the rail renders no
  sessions, attachments, sub-tasks, comments or activity.
- [ ] T302 One tab row Overview · Comments · Activity · Sub-tasks · Sessions · Files on `ui/tabs`
  (task-page, the Todo tab at pane width, phone).
- [ ] T303 Comments tab with the comment composer; Activity = history feed (old → new field
  changes) with runs as plain lines "<who> worked on this · <outcome>" with the handoff, no filter
  bar (`activity.tsx`, `activity-feed.ts`, `runs.tsx`).
- [ ] T304 Rail (`rail-rows.tsx`): status, people, priority, labels, dates, Schedule group (start,
  deadline; Dispatch later per D16), Dispatch (held by, Open / Detach), Auto-start, Spend; nothing
  else.
- [ ] T305 Under 720px of pane width the rail folds into the top of Overview.
- [ ] T306 D16: if send-later/dispatch-later is on `main`, restyle Dispatch later and add the board
  clock chip ("Starts Mon 09:00"); otherwise say "not on main" in the PR.
- [ ] T307 Phone m-todo: nav ‹ Todos, title and chips, scrollable one-row tabs, 44px targets.

## U4: Chat context inspector

- [ ] T401 Gateway: `GET /api/sessions/:id/context` (contracts/http.md) with tests for auth parity
  with `GET /api/sessions/:id`, each section's source (research R5) and nulls when unknown.
- [ ] T402 Web API client + query; invalidated with the session's existing queries.
- [ ] T403 Inspector column (`components/chat/inspector/`), mounted through the `ChatInspectorSlot`
  in the chat pane body (plan, Collisions); collapsible, open state in tab state; collapses to a
  toggle under 640px.
- [ ] T404 Sections: Todos (main first, links open Todo tabs), engine/model/effort/fallback/profile
  with Switch (existing picker), context meter with Compact now (existing route), teammates
  (replaces the child-sessions dialog, R3), attachments (open file/image tabs), skills, spend,
  scheduled sends (D16).
- [ ] T405 Red test, then pare the composer to attach, text field, Queue / Send now, voice, stop,
  send (+ Schedule split per D16); the model chooser and Compact now leave it.
- [ ] T406 Chat header: main Todo link and the others (main first, "+N" overflow).
- [ ] T407 Phone: a compact context line above the composer opening the inspector as a
  `sheet-bottom` dialog; the Todo chip "+N" in the header.

## U5: Tabs polish (after U2)

- [ ] T501 App tabs drawn as icons, name shown when active or hovered (FR-023).
- [ ] T502 Todo groups (plan D14): adjacency kept in the strip, tinted group headed by the Todo tab.
- [ ] T503 Chat tabs: running ring and unread count, distinct from failed and queued (text/icon too).
- [ ] T504 Hover preview card on tabs (`popover` hover mode).
- [ ] T505 Layout menu: split right, split down, 2×2 for the focused group, honouring the 360px
  minimum; drag-to-split, pin and preview unchanged for every kind.
- [ ] T506 Strip states crafted per the mock-ups: pinned, preview (italic), running, unread, failed,
  close ×, focused strip.

## U6: Consoles (after U2)

- [ ] T601 Red test: the chat sidebar renders no Terminals section.
- [ ] T602 Rail item "Consoles"; consoles sidebar (`components/consoles/`): sections by host,
  status, New console (the host menu from `sidebar-terminals.tsx`), search.
- [ ] T603 Console tab kind on the registry (terminal sessions), `/consoles/<id>` path, details
  panel (cwd, command, started by, linked session).
- [ ] T604 Phone m-console: ‹ Consoles, output, input, key row (Esc, Tab, Ctrl, ↑, ↓, ^C), 44px.
- [ ] T605 `docs/terminals.md`: describe the Consoles section (UI word) and keep the API terms.

## U7: Acceptance (after U1–U6)

- [ ] T701 Rebase check: `feat/hero-ui` up to date with `main`; whole web and gateway suites,
  typecheck, lint, e2e (chat grid, tab system) green.
- [ ] T702 Screenshot set: each in-scope mock-up screen (SC-001) from the live app, light and dark,
  desktop and phone, beside the mock-up and the `main` before; contrast and no-scroll check.
- [ ] T703 Video (≤ 60s) of US2: tabs across two panes, every rail destination visited, layout
  unchanged, reload, Back/Forward.
- [ ] T704 Attach T702–T703 to the main PR; PR body lists what was built and the spec's Out of scope
  table.
