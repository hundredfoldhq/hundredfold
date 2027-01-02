# Hero theme: implementation handover

This handover is written so that someone who was not part of the design work can build from it.
It holds static HTML/CSS mock-ups and their written contract. It is not product code and not an
implementation plan: plan the build in Spec Kit (`specs/NNN-*`) from this material.

## 1. Decision

- **Concept: Hero.** HeroUI v3 as designed, using its default tokens, radii, surfaces and
  components. The product's own bridge and glass layers are dropped. The look is a grey canvas
  with rounded white work surfaces inset from it, Inter throughout, and blue as the accent. The
  dark theme is designed rather than inverted.
- **Version: Hero · Advanced** (`hero-plus`). A plainer "Safe" version was explored and dropped.
  Where the mock-ups' own notes compare costs with "Safe", that is the dropped version.
- **Rule:** mirror the shipped product's regions, controls and words, and change the look. The
  only departures are the ones listed in section 3, and each was asked for explicitly.

## 2. What is here

| Path | What |
|---|---|
| `HANDOVER.md` | This file. Start here. |
| `CONTRACT.md` | The contract the mock-ups were built and reviewed against: every request, the 18 screens and what each must show, the links, the design rules, the quality bar and the commands. **v4.1 wins over earlier items.** |
| `BRIEF.md` | The design direction for Advanced, in the author's words. |
| `PRODUCT.md` | An inventory of the shipped web UI (regions, controls, words), taken from `packages/web/src`. The mock-ups follow it wherever no departure applies. |
| `mockups/` | The mock-ups: `concepts/hero-plus/` (source), `build/` (shared sample data, page builder, checker), `site/` (generated, static pages; open them directly or serve the folder). |

**To view:** run `python3 -m http.server 8828 -d docs/design/hero-theme/mockups/site` and open
`http://127.0.0.1:8828/`. Use the header to pick a screen and Light, Dark or Both. Every page also
opens on its own, e.g. `site/hero-plus/chat.html?theme=dark`. Desktop screens are 1440×900 and
phone screens 390×844.

**The 18 screens:**
- **Desktop:** `chat`, `chat-solo`, `viewer` (an attachment open as a tab), `console`, `board`,
  `todo`, `calendar`, `palette` (⌘K), `org`, `utility` (Cron), `limits`, `settings`.
- **Phone:** `m-chat`, `m-board`, `m-todo`, `m-calendar`, `m-viewer`, `m-console`.

All content is invented sample data.

## 3. What changes from the shipped app

1. **Theme.** HeroUI v3 as designed, on the existing React 19 + Tailwind v4 + semantic-token
   stack. Retire the bridge and glass stylesheets rather than adding a new theme on top. The
   tokens to use are in the concept's `style.mjs` (`:root` and `[data-theme="dark"]`).
2. **One tab system for everything (v4.1).**
   - Chats, consoles, a Todo, the Todos board, the calendar, files and images, Settings, Org,
     Cron and Limits all open as tabs in the same panes. No screen is a dialog or a separate
     page.
   - The rail and the section sidebars (chat list, consoles list) only *open or focus* tabs.
     Switching section never changes the open tab set, the panes or the split.
   - **Every rail destination is a tab kind**, not only the ones mocked. That covers console,
     settings, calendar, org, cron and limits (mocked), and also Notes, Auto-Dispatch, Hooks,
     Activity, Skills and pages contributed by plugins (not mocked; they follow the same rule).
   - App pages (Todos, Settings, Org, Cron, Limits) sit at the front of the strip as icon tabs that show
     their name when active. The Calendar is not one: it is a regular tab (icon, title, close button) that
     lands after the others when you open it (`CONTRACT.md` section 9).
   - Tabs that belong to one Todo run together as a tinted group headed by that Todo.
   - Chat tabs show a running ring and an unread count.
   - Hovering a tab shows a preview card. A layout menu snaps the panes (split right, split down,
     2×2). Drag-to-split stays.
   - `shell.mjs` defines the shared tab set; every desktop screen renders it with its own tab
     active.
3. **Chat.**
   - **Context inspector:** a collapsible column to the right of each chat, holding everything
     the composer used to carry and more. It shows:
     - the session's Todos (the main one and the ones it was mentioned on);
     - model, effort, fallback and profile, with Switch;
     - the context window, broken down by source, with Compact now;
     - the workspace (branch, ahead and dirty counts, changed files with +/−);
     - teammates, attachments, skills and tools;
     - spend and scheduled sends.
   - **Composer:** reduced to attach, the text field, Queue / Send now, voice, stop and send.
     Send has a Schedule split.
   - **Header:** the session's main Todo and its mentioned-on Todos appear as links.
   - **Scheduled messages:** a strip above the composer lists them, with Edit / Send now /
     Cancel.
4. **Todo detail (v4.1).**
   - **One tab row:** Overview · Comments · Activity · Sub-tasks · Sessions · Files, with no
     second row of filters.
   - **Activity** is the history feed (field changes as old → new) with runs as plain lines:
     "Kavya worked on this · Completed" with its handoff, never "Run 2".
   - **The right rail holds properties only**, so nothing that has its own tab repeats there. It
     carries status, people, priority, labels, dates, a Schedule group (estimate, progress,
     minimum chunk, deadline, Add to calendar), Dispatch (held by, Open / Detach, Dispatch
     later…), Auto-start and Spend.
5. **Consoles.** They get their own rail item and sidebar, like chats. Console tabs live in the
   shared strip. An agent's console is read-only with Take over.
6. **Board.** The shipped kanban, plus a clock chip on Todos with a scheduled dispatch
   ("Starts Mon 09:00").
7. **Calendar** (the product spec is `specs/013-todo-calendar` on the `spec/todo-calendar` branch).
   - **The view:** a 7-day grid with deadlines in a strip at the top of each day and a now line.
   - **What it shows:**
     - auto-scheduled work blocks with chunks ("2 of 3") and progress;
     - pinned fixed-time Todos, and busy blocks and external meetings;
     - repeating Todos: must-do ones stack ("×2"), skippable ones do not;
     - suggested estimates ("~45m"), time off and non-working weekends.
   - **The scheduler as a collaborator:** a banner that says what the last run did ("Scheduler
     moved 3 blocks": Review / Undo; runs apply their change set and are undone, not accepted),
     per-day capacity, and at-risk flags on the blocks themselves.
   - **More calendar states** are drawn in sections 8 and 9 of `CONTRACT.md` (the `cal-*`,
     `board-private` and `m-cal-*` screens): deadline warning, what a run moved, Google
     connection, repeating series, day override, private boards and the phone sheets.
   - **Side lists:** at risk, unscheduled, and repeating, in the Calendar sidebar under today's day view
     (View all opens the Calendar tab); on the phone they follow the day view on `m-calendar`.
   - **Calendar sidebar and tab:** the rail item opens a sidebar (today's day view, scheduler line, the three
     lists, View all); the full calendar is a regular tab that defaults to the working week beside it
     (`CONTRACT.md` section 9).
   - **Settings → Calendar** covers Google Calendar sync, working hours, time zone, default
     estimate and chunk, and the scheduler.
8. **Attachments open in-app.**
   - **Desktop:** as an image or file tab in the panes, with zoom, fit, Download, Share and Open
     in Todo.
   - **Phone:** as a pushed full-screen view with ‹ back. Never a browser tab, and no token
     prompt.
9. **Phone.**
   - **Tab bar:** Chat, Todos, Calendar, More. Calendar takes the slot Notes has today, and
     Notes moves into the More sheet with Consoles, Org, Cron, Limits, Auto-Dispatch, Hooks,
     Activity, Skills and Settings. Revisit this if Notes turns out to be used daily on the phone.
   - **m-chat's strip** carries the same mixed set of tabs (chats, a console, Settings, the
     Todo, the image).
   - **Other screens:** m-todo has the single tab row, m-calendar is the daily home (day view with a day
     switcher, then At risk / Unscheduled / Repeating, then View all), and m-console has a key row.
   - **Touch targets** are at least 44px.

## 4. Where the current code lives (origin/main, `packages/web/src`)

- **Tabs and panes are scoped to the Chat route.**
  - **Layout:** `routes/chat/layout/`. `tab-kind.ts` lists the kinds (`PaneTabKind`: chat,
    new-chat, file, todo, subagent, image, todos, todo-board). Tabs are prefixed string ids.
  - **Split tree and persistence:** `split-layout.ts` and `split-layout-storage.ts`. The
    localStorage key (`hundredfold-chat-split-layout`) is not versioned; the stored payload carries
    `version: 1`, and restore discards any other version and starts from an empty layout. So a
    new layout format must read and migrate v1 payloads, not just bump the number, or every
    user's open tabs are lost.
  - **Strip, drag-to-split and pinning:** `pane-tab-strip.tsx`, `split-drop*.ts` and
    `pinned-tabs.ts`.
  - **Phone screens:** `routes/phone/` (the strip of tabs they replaced is gone).
  - **Chat glue:** `components/chat/chat-tabs.tsx` and `hooks/use-chat-tabs.ts`.
  - **What v4.1 needs:** lift this layout to the app shell. Give every rail destination a tab kind
    (see section 3, item 2), and turn rail and sidebar navigation into open-or-focus intents. Keep
    shareable URLs and migrate the stored layout.
- **Other pages are separate routes:** `routes/settings/page.tsx`, `routes/org`, `routes/cron`,
  `routes/limits` and `routes/todos`. The Todo page is `routes/todos/task-page/`
  (`task-page.tsx`, `activity.tsx`, `activity-feed.ts`, `runs.tsx`, `rail-rows.tsx`,
  `attachments.tsx`). Runs are real: the shipped activity feed already shows them.
- **Terminals** are a "Terminals" section in the chat sidebar
  (`components/chat/sidebar-terminals.tsx`), rendered by `terminal-pane-body.tsx` and
  `components/cli-terminal.tsx`. See also `docs/terminals.md`.
- **Composer:** `components/chat/chat-composer-presentation.ts`, the model picker in
  `components/chat/model-picker-panels.tsx`.
- **Styling:**
  - HeroUI v3 is restyled by `routes/heroui-bridge.css`, `heroui-glass.css`,
    `glass-identity.css` and `heroui-theme-restore.css`, on top of `globals.css` and `app.css`.
  - Theme choices live in `lib/themes.ts`. The shell primitives are in `components/shell/`.
  - Earlier design docs: `docs/design/web-ui-heroui-glass-plan.md`, `docs/design/aero-identity/`,
    `docs/design/hundredfold-shell-contract.md`.
- **Image tabs already exist** (`routes/chat/layout/image-tab.ts`, `components/chat/image-tab-view.tsx`).

## 5. Related work in flight (build on it, don't duplicate it)

- **Send-later messages and dispatch-later for Todos** are being built separately in the
  current design, on branch `feat/scheduled-dispatch-send-later`. They need restyling to Hero, not
  rebuilding.
- **Opening attachments and images in-app** (desktop tab, phone pushed view) is being built
  separately, on branch `fix/web-in-app-file-viewer`.
- **The calendar** (`specs/013-todo-calendar` on branch `spec/todo-calendar`) is at its spec gate.
  Its UI should follow this design.

## 6. Open points for the implementer

- **Narrow panes.** At one third of the work area some tabs are cramped. For example, the image
  tab shows the chart at about 24% and its labels can't be read. Decide minimum pane widths and
  what each tab kind does when narrow.
- **App tabs.** Are app tabs singletons (one Settings tab), and can they be pinned or closed?
  The mock-ups show them as icon tabs at the front of the strip.
- **URLs and history** for tabs that were routes: deep links, back and forward, reload.
- **Persistence and migration** of the stored layout, now that it holds every kind of tab.
- **New data the inspector needs:**
  - a per-session context summary: window breakdown by source, workspace branch and changed
    files, spend, scheduled sends;
  - the session's Todos: main and mentioned-on.
- **Calendar.** Data and scheduler behaviour come from the calendar spec once it is settled. The
  mock-up values are illustrative.
- **Values the mock-ups made up** where the data had none: the Triage chat thread, the schedule
  preset times, the Settings → Calendar values, console uptimes, calendar capacity, and the phone
  "Next: Mon 16" line.
- **Mock-up compromises, not intended behaviour:**
  - chat-solo shows a single pane being split, which is a layout the user chose;
  - the hover card is shown open over Limits;
  - the scheduler banner's summary line is truncated;
  - the phone key row reads "Ctrl";
  - m-todo keeps an attachment row that repeats its Files tab, because the contract asked for it
    as the link to the phone viewer.

## 7. Suggested phases (rough sizes; to be planned properly in Spec Kit)

1. **Theme swap (M).** HeroUI default tokens, light and dark; remove the bridge and glass layers;
   type scale. Ships alone and changes the look everywhere.
2. **One tab system (L, the largest piece).**
   - Lift the split layout to the app shell.
   - Add a tab kind for every rail destination: settings, org, cron, limits, calendar, console,
     notes, auto-dispatch, hooks, activity, skills and plugin pages.
   - Make rail and sidebar navigation into open-or-focus intents.
   - Handle URLs and history, and migrate the stored layout.
   - Settings becomes a tab with its own section list.
3. **Todo detail (S–M).** One tab row, Comments tab, Activity feed with run lines, properties-only
   rail with the Schedule group.
4. **Chat context inspector (M).** A per-session context endpoint, the inspector column, the
   pared-down composer, the Todo links in the header, and the scheduled-send strip.
5. **Tabs polish (S–M).** Todo tab groups, running and unread states, hover card, layout menu.
6. **Consoles (S–M).** Their own sidebar, console tabs in the shared strip, read-only with Take
   over.
7. **Calendar UI (L).** Waits on the calendar spec. Covers the Calendar sidebar (day view, lists, View all),
   the Calendar tab with its views, deadline strip and blocks, run review (Review / Undo).
8. **Phone (M, alongside each phase).** Tab bar with Calendar, the mixed tab strip, m-todo,
   m-calendar and m-console.

Phase 1 is independent. Phases 3 to 6 each depend on phase 2. Phase 7 depends on the calendar
spec.
