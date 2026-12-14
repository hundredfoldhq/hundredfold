# Tasks: Hero UI and one tab system

Units are stacked PRs. Each works on its own branch `feat/hero-ui-<unit>`, cut from `feat/hero-ui`,
with its own PR against `feat/hero-ui` and its own principal QA.

- **Wave 1** (U1a, U2, U3, U4) starts at once. Each wave-1 unit edits only the files plan.md's
  Units table gives it.
- **Wave 2** (U5, U6) starts when U2 is merged into `feat/hero-ui`.
- **Wave 3** (U1b) starts when U1a–U6 are merged.
- **Wave 4** (U7) starts when U1b is merged.

The main PR (https://github.com/hundredfoldhq/hundredfold/pull/611) is readied only after U7 and a
QA pass on the whole.

Every unit:
- reads `spec.md`, `plan.md` (the `file:line` table and Decisions), `research.md` and
  `data-model.md` first. The decisions there are made; a unit that disagrees raises it with the
  orchestrator and does not re-decide it;
- uses only semantic tokens and `components/ui` primitives in new or changed UI;
- writes the red test first where it changes an existing behaviour (Principle III);
- while iterating, runs only the touched tests. At the end it runs these once:
  `pnpm --filter ./packages/web test`, `typecheck` and `lint`, plus the gateway package's tests for U4;
- checks its screens in a sandbox instance (quickstart.md), desktop 1440×900 and phone 390×844,
  light and dark, and attaches before/after screenshots to its PR (`gh pr edit --attach`);
- rewrites any comment or doc its change makes false (Principle VIII);
- stays public-safe: no internal ids, hosts, people or projects in code, commits, PR text or
  screenshots;
- rebases onto `feat/hero-ui` before its final QA.

## U1a: Theme and primitives (wave 1)

- [x] T101 Red test: a test that fails while `heroui-bridge.css`, `heroui-glass.css`,
  `glass-identity.css`, `heroui-theme-restore.css` or `routes/chat/glass-chat.css` is still imported.
- [x] T102 `app.css` / `globals.css` per plan D2:
  - HeroUI's default theme variables in place of the bridge, with dark kept on `data-theme` (or
    their values copied under `:root` / `[data-theme="dark"]` if the package keys dark on
    prefers-color-scheme);
  - the semantic variables as aliases (research R1);
  - the radius put-back set to 8/12/16/24;
  - the Inter type scale 12/14/16/18/22/28;
  - the `:focus-visible` ring;
  - the `app.css` header comment rewritten.
- [x] T103 Delete the five stylesheets and their imports (including the one-line removals at
  `main.tsx:22` and `routes/chat/page.tsx:27`, which plan gives U1a). Remove glass and blur utilities only in
  files U1a owns (`rg -n "backdrop|blur|glass"`). List the rest for U1b.
- [x] T104 Hero colours for the xterm palettes in `components/cli-terminal.tsx`, light and dark.
- [x] T105 Theme ids stay `dark | light | system` (`lib/themes.ts:1`). Remove the glass
  transparency setting's effect in files U1a owns. U2 removes the picker itself (T207).
- [x] T106a **First, as its own small PR:** `dialog` gains `sheet-bottom` and `sheet-side` placements.
  U2 T211 and U4 T407 wait on it.
- [x] T106 Primitive internals (research R4), keeping every export name so callers do not change:
  - `lazy-overlay` becomes a `dialog` loading mode;
  - `hover-card` becomes a `popover` hover/focus mode;
  - `todo-filter-sheet` moves onto `sheet-bottom`;
  - `dictation-unavailable-modal` and `global-search` move onto `dialog`;
  - the local tab rows in `routes/cron/page.tsx` and `routes/auto-dispatch/sessions-list.tsx` move
    to `ui/tabs`;
  - `toggle-switch` folds into `switch` if it duplicates it.
- [x] T107 `eslint.config.mjs:145-165`: add `react-aria-components` and `react-aria-components/*`
  to the web `patterns` and to the `components/ui` override that restates them. Add a test that
  runs ESLint on a fixture importing `react-aria-components/Dialog` outside `components/ui` and
  expects the error.

## U2: One tab system (wave 1)

- [x] T201 Red tests (Principle III):
  - a real v1 layout fixture, including a terminal session, a `view:` and a legacy `image:` tab,
    restores every tab under v2 (fails against a bare version bump);
  - a layout holding only an app tab does not empty (fails against `holdsAnchor`,
    `split-layout.ts:263`);
  - an unowned `calendar:x` id is dropped rather than restored as a chat (fails against
    `paneTabKind`'s fallback, `tab-kind.ts:65-72`).
- [x] T202 `components/shell/tabs/registry.ts` (data-model "Registry entry"), with the unknown-kind
  rule and the session kind drawn as chat or console through `ctx.session`. Move the existing kinds
  onto it; `tab-kind.ts` predicates delegate to it.
- [x] T203 Layout v2 in `split-layout-storage.ts` (data-model): `tabState`, the v1 upgrade,
  dropping unknown kinds, app tabs first in a group.
- [x] T204 Anchors (plan D6): every tab anchors (`holdsAnchor`, `normalizedRoot`, `evictToCap`,
  `pinned-order.ts:11`). An empty layout shows the new-chat empty pane. Rewrite the
  `split-layout.ts:15-24` header.
- [x] T205 Lift `PaneTabsProvider` and the split tree to the authenticated shell
  (`components/shell/`). Every operator route renders the shell. Move every
  working-set `focusedId` route reader (plan table) to the shell's focused tab. Keep
  the chats-only working-set projection. Members keep `MemberRoutes` (D17).
- [x] T206 App kinds for every destination (data-model table). Each renders its existing page body
  inside the tab, and `PageScaffold` loses its outer page frame. Plugin routes become
  `app:contrib:<contributionId>` with params as tab state.
- [x] T207 Settings tab: a section list (data-model "Settings sections") beside the content on
  desktop, a pushed list on the phone. Plugins is a section. The section is tab state and in the
  URL. Save status and the conflict notice stay above the section. Remove `TransparencyPicker`
  (`appearance-pickers.tsx:133`) from Appearance.
- [x] T208 Intents: `openOrFocus(ref, { pane? })`. The rail (`pill-nav.tsx`), `AriaRouter`
  (`aria-router.tsx:17`) and the plugin navigator (`host-bridge.ts:27`) call it. The chat sidebar
  and the palette are not edited: their router links reach it through the route-to-intent step
  (plan, Units).
  Section state (plan D10).
- [x] T209 URL and history (plan D7):
  - the focused tab ⇄ URL, with `/?session=` for sessions;
  - push on an operator focus, replace on restore or close;
  - popstate focuses, re-opening a closed tab;
  - every `app-routes.ts` path deep-links.
- [x] T210 Minimum pane width 360px in the split handle and drop logic; every kind usable at 360px.
- [x] T211 Phone:
  - one pane, whose strip holds every kind, drawn with the pane strip's tab item
    (`mobile-session-tabs.tsx`);
  - tab bar Chat · Todos · Notes · More;
  - the More sheet (`dialog` `sheet-bottom`) opens or focuses tabs.
- [x] T212 Screen dialogs to tabs (research R3, rows marked U2):
  - sub-agent transcript;
  - sub-board;
  - the attachment gallery and `image-lightbox` become `view:` tabs (desktop) or the pushed view
    (phone);
  - thread peek becomes a preview tab;
  - sprints becomes a panel inside the Todos board tab.
- [x] T213 e2e (`e2e/`):
  - open a fixed two-pane layout, visit every rail destination, and assert the serialized layout is
    unchanged apart from the focused tab (SC-002);
  - reload restores it;
  - Back and Forward move focus;
  - deep links open in the focused pane.

## U3: Todo detail (wave 1)

- [x] T301 Red tests: exactly one tab row with the six tabs; the rail renders no session tree,
  attachments, sub-tasks, comments or activity.
- [x] T302 One tab row Overview · Comments · Activity · Sub-tasks · Sessions · Files on `ui/tabs`
  (the route, the Todo tab at pane width, the phone). Content:
  - `SessionTreePanel` moves from `props-rail.tsx:217` to Sessions;
  - `attachments.tsx` goes to Files (it keeps using `attachment-preview.tsx`, which U2 owns);
  - `subtasks.tsx` goes to Sub-tasks;
  - the comment thread and composer go to Comments;
  - the description and key properties go to Overview.
- [x] T303 Activity is the history feed: field changes as old → new, and runs as plain lines,
  "<who> worked on this · <outcome>" with the handoff (`activity.tsx`, `activity-feed.ts:61`,
  `runs.tsx:40`). No filter bar.
- [x] T304 The rail holds only these: status, people, priority, labels, dates, a Schedule group
  (start, deadline, and Dispatch later per D16), Dispatch (held by, Open / Detach), Auto-start and
  Spend.
- [x] T305 Under 720px of pane width the rail folds into the top of Overview.
- [x] T306 D16. If send-later is on `main`: merge `main` and restyle Dispatch later. Otherwise write
  "not on main" in the PR. The board clock chip is U1b's (T113).
- [x] T307 Phone m-todo: nav ‹ Todos, the title and chips, scrollable one-row tabs, 44px targets.
- [x] T308 The Overview tab is removed (FR-040, FR-044): the description, in full, sits above the tab
  row; Comments is selected by default; under 720px and on the phone the rail folds into an "All
  properties" disclosure. This supersedes the Overview parts of T301, T302 and T305.

## U4: Chat context inspector (wave 1)

- [x] T401 Gateway: `GET /api/sessions/:id/inspector` (contracts/http.md). Tests:
  - auth parity with `GET /api/sessions/:id`, member and department scope included;
  - each section's source (research R5);
  - nulls when the data is unknown;
  - `/context?message=` is unchanged.
- [x] T402 Web client and query, invalidated with the session's existing queries. Reuse
  `contextUsageApi` (`api-context-usage.ts:47`) and the existing children query.
- [x] T403 Add the inspector slot to `components/chat/chat-pane.tsx` and the column in
  `components/chat/inspector/`. It is collapsible, its open state lives in the per-session store (plan D18),
  and it collapses to a toggle under 640px.
- [x] T404 Sections:
  - Todos, main first; links open Todo tabs;
  - engine, model, effort, fallback and profile, with Switch (the existing picker);
  - the context meter with Compact now (context-usage, honouring its refusal reasons);
  - teammates, from children; this replaces the child-sessions dialog (R3);
  - attachments, which open `view:` tabs;
  - skills and attached MCP servers;
  - spend;
  - scheduled sends (D16).
- [x] T405 Red test, then pare the composer (`chat-input.tsx:32`) down to: attach, the text field,
  Queue / Send now, voice, stop, and send (plus the Schedule split per D16). The model chooser and
  Compact now leave the composer.
- [x] T406 Chat header: the main Todo link and the others, main first, with a "+N" overflow.
- [x] T407 Phone: a compact context line above the composer opens the inspector as a `sheet-bottom`
  dialog, and the header shows the Todo chip with "+N".

## U5: Tabs polish (wave 2, after U2)

- [x] T501 App tabs drawn as icons, with the name shown when active or hovered (FR-023).
- [x] T502 Todo groups (plan D14): members kept adjacent in their strip, a tinted group headed by
  the Todo tab.
- [x] T503 Chat tabs show a running ring and an unread count, distinct from failed and queued (with
  text or an icon too). The gateway keeps no unread count (the sidebar has only a read flag), so the
  count is kept per browser: replies and notices that arrive on the existing event stream while the
  tab is open but not in front, cleared when it comes to the front.
- [x] T504 A hover preview card on tabs (`popover` hover mode).
- [x] T505 Layout menu: split right, split down, or 2×2 for the focused group, honouring the 360px
  minimum. Drag-to-split, pin and preview stay as they are for every kind.
- [x] T506 Strip states drawn as in the mock-ups: pinned, preview (italic), running, unread,
  failed, close ×, and the focused strip. One deliberate departure: pinned tabs keep their full
  width with the mock-ups' pin mark, not the compact glyph-only tab, because compact pinned tabs
  were already tried and reversed for truncating their titles.

## U6: Consoles (wave 2, after U2)

- [x] T601 Red test: the chat sidebar renders no Terminals section.
- [x] T602 A "Consoles" rail item and a consoles sidebar (`components/consoles/`):
  - sections by host;
  - status;
  - New console (the host menu from `sidebar-terminals.tsx:26`);
  - search.
- [x] T603 Console drawing in the registry's session kind: the icon, and a details panel (cwd,
  command, started by, linked session).
- [x] T604 Phone m-console: ‹ Consoles, the output, the input and the key row (Esc, Tab, Ctrl, ↑,
  ↓, ^C), with 44px targets.
- [x] T605 `docs/terminals.md`: describe the Consoles section, keeping "terminal" for the API and
  config.

## U1b: Screen restyle (wave 3, after U1a–U6)

- [x] T111 Restyle every shipped screen against the mock-ups: spacing on the 4px scale, radii,
  surfaces (canvas / panel / well), and state glyphs with text.
  - Desktop: chat, board, todo, palette, org, cron, limits, settings, notes, skills, hooks,
    auto-dispatch, activity, and the member views.
  - Phone: chat, board, todo, more and console.
  This includes the glass remnants U1a listed and the R3 "stays" dialogs outside U1a's files.
- [ ] T113 **Skipped.** D16: if send-later is on `main`, add the board clock chip ("Starts Mon 09:00") in
  `routes/todos/board/card.tsx` and on the phone board.
  Send-later (https://github.com/hundredfoldhq/hundredfold/pull/612) is not on `main`, so the board has no
  start time to show; per D16 the chip goes in with the retrofit that lands send-later.
- [x] T112 Contrast and overflow check (axe, or `docs/design/hero-theme/mockups/build/check.mjs`
  adapted to the live app) on those screens in light and dark: zero AA failures and no document
  scroll.

## U7: Acceptance (wave 4)

- [x] T701 Bring `feat/hero-ui` up to date with `main` and the viewer branch. The whole web and
  gateway suites, typecheck, lint and the e2e runs (chat grid, tab system) pass.
- [x] T702 Screenshot set: each in-scope mock-up screen (SC-001) from the live app, light and dark,
  desktop and phone, beside the mock-up and `main`'s before.
- [x] T703 A video (60s at most) of US2: tabs across two panes, every rail destination visited, the
  layout unchanged, reload, and Back/Forward.
- [x] T704 Attach T702–T703 to the main PR. Its body lists what was built and the spec's Out of
  scope table.
