# Hero theme mock-ups: design contract

This is the contract the **Hero · Advanced** mock-ups (`mockups/concepts/hero-plus`) were built and
reviewed against. Two versions of Hero were explored, a safe one and an advanced one; Advanced was
chosen and is the only one included here. Read it together with `HANDOVER.md`. Where the v4.1
section differs from an earlier item, **v4.1 wins**.

The standing rule from earlier rounds still holds: **mirror the product** (`PRODUCT.md`, the
inventory of the shipped UI) and change the look, plus the departures listed below.

## What the operator asked for in v4

1. **Orca's ideas, context outside the composer.** The composer is cluttered. Show what the session
   is working with *outside* it: model and effort, the context window, the workspace (branch,
   changed files), teammates, attachments, skills and tools, spend (`contextV4`). The composer keeps
   only: attach (+), the text field, Queue / Send now, voice, stop, and send. The model chooser and
   Compact now are reached from the context surface.
2. **Beautiful tabs.** The pane tab strips (chat, Todo, file, image, console tabs) are the
   signature surface of v4. Pinned, preview (italic), running, unread and failed states; close ×;
   the focused strip; drag-to-split. They must look crafted, not default.
3. **Todo detail: Jira-style activity filter.** The Activity tab carries filter tabs
   **All · Comments · History · Runs · Sessions** (`activityFilters`), switchable like tabs. "All"
   interleaves comments (`todoDetail.timeline`), field changes (`todoHistory`) and run cards
   (`todoExtra.runs`).
4. **Consoles get their own sidebar**, like chats: a rail item "Consoles" opens a consoles list
   (`consoles.sections`) beside a console work area with the same tab system. The chat list loses
   its Terminals section.
5. **A chat shows its Todos**: the main one it was started under and the ones it was mentioned on
   (`sessionTodos.s1`), each a link with its status. Main is visually primary.
6. **Calendar** (the Motion replacement; spec on the branch `spec/todo-calendar`:
   `specs/013-todo-calendar/spec.md` on the `spec/todo-calendar` branch, user stories 1 to 7). Data: `calendar`. Show: auto-scheduled work blocks with chunks
   ("2 of 3") and progress; fixed-time pinned Todos; busy blocks and Google meetings; repeating Todos,
   must-do (stacked "×2") versus skippable; suggested estimates ("~45m", visibly provisional); time off
   (Wed "Day off"); weekends as non-working; **deadlines in a strip at the top of their day**
   ("Deadline: …", hard ones marked); the now line; at-risk and unscheduled lists; the scheduler
   status (last run, next run, Run now) and Google sync status; the Personal board note.
7. **Also from today:**
   - **Send later** in chat (`scheduledMessages`, `schedulePresets`): a "Schedule message…" control
     beside send, a scheduled strip above the composer listing the pending sends with Edit /
     Send now / Cancel.
   - **Delayed dispatch** (`scheduledDispatch`): a clock chip "Starts Mon 09:00" on the board card;
     "Dispatch later…" beside Dispatch.
   - **Attachments open in an in-app tab** (`viewer`), never a browser tab: on desktop as a pane tab
     beside the chat; on the phone as a pushed full-screen view with ‹ back.

## v4.1: one tab system (operator decision, after picking Hero · Advanced)

Hero · Advanced is the chosen direction. Two requirements now apply to it, both in this contract and
in the implementation it hands off:

1. **Everything opens as a tab in one tab system.** Chats, consoles, Todos, the board, the calendar,
   files and images, and Settings (also Org, Cron and Limits) are tabs in the same pane and tab
   system. No screen opens as a dialog or a separate page. Settings uses that tabbed layout: it is a
   tab, with its own section navigation inside the tab.
2. **Switching section never swaps the open tabs.** The rail and the section sidebar (chat list,
   consoles list, and so on) change what you can *open*. The open tab set (panes, their tabs and
   splits) stays exactly the same when you move from Chats to Consoles to Calendar to Settings;
   only the active tab changes, and only when you open something. Only Chats, Consoles and Calendar
   (section 9) have a sidebar. Opening any other rail page leaves the sidebar (and its open or folded state) and the
   active rail item exactly as they were, so nothing shifts; a link or reload on a page address
   shows the last used sidebar, Chats if none.
   The Calendar tab is opened by View all in the Calendar sidebar: `calendar`, `cal-risk`, `cal-moved`, `cal-dayoff` and `cal-series` draw the tab
   set after that, with the Calendar tab at the end of pane 1's strip. Every other screen, `cal-side` included, is drawn
   before it was opened, so its strip has no Calendar tab. In the product, switching section keeps an open
   Calendar tab like any other tab; nothing here removes it.

3. **Todo detail: one tab row.** No second row of tabs under Activity. The single top-level row is
   **Overview · Comments · Activity · Sub-tasks · Sessions · Files** (`todoTabsV41`). Comments is its
   own tab. Activity is the history feed (field changes) with runs as plain lines in it
   (`runLines`: "Kavya worked on this · Completed", never "Run 2"); no All / History / Runs /
   Sessions filter bar. This replaces v4 ask 3 (the Jira-style filter) everywhere: todo, the Todo
   tab in the chat pane, m-todo.
   **Changed after v4.1:** there is no Overview tab. The description sits under the title and chips,
   above a row of **Comments · Activity · Sub-tasks · Sessions · Files** with Comments selected, and
   stays there on every tab. On a narrow pane or phone the rail folds into an "All properties"
   disclosure above the description. The mock-ups still draw the earlier row.

4. **Todo detail: no repeats in the right rail.** Nothing that has its own tab appears again in the
   right-hand rail: no session tree (Sessions tab), no attachment list (Files tab), no sub-task list
   (Sub-tasks tab), no recent comments or activity. The rail keeps properties only (status, people,
   priority, labels, dates, Schedule, Dispatch, Auto-start, Spend).

In the mock-ups, every desktop screen therefore shows **the same open tab set** in its panes (one
shared definition), with that screen's own tab active. For example, the console screen activates the
"export tests" console tab in the same strip that holds the chats, and the settings screen activates
the Settings tab beside them.

v4.1 layout of the shared tab set (supersedes the v4 screen notes where they differ): the left pane
(two thirds) holds the app tabs (Todos, Settings, Org, Cron, Limits; the Calendar is a regular tab, section 9) and the PLT-214 group
(its chat, its "export tests" console and the PLT-214 Todo tab); the right pane (one third) holds the
Triage chat, memory-profile.png and staging-timeout.log. The chat screen's right pane shows the
Triage chat; the todo screen shows the Todo at two-thirds width; chat-solo is the one screen with a
different layout (a single pane being split), which is a layout the user chose, not a section switch.

## Files

| Path | What it is |
|---|---|
| `mockups/build/*` | The harness: shared sample data (`data.mjs`, `data-v3.mjs`, `data-v4.mjs`), icons, the page builder, the index generator and the checker. |
| `mockups/concepts/hero-plus/` | The Hero · Advanced concept: one module that renders every screen. |
| `mockups/site/` | Generated, static, self-contained: `index.html` plus `hero-plus/<screen>.html`. Fonts and the HeroUI v3.2.6 stylesheet are vendored with their licences. |

Module shape: `export default { meta, css, screens }`, `meta.stylesheets: ["../vendor/heroui.min.css"]`,
`ctx = { data, icon, href, id }` where `data` is `build/data-v4.mjs` (it re-exports `data-v3.mjs` and
`data.mjs`). All content is invented sample data.

## Screens (all 18 required, light and dark)

Desktop renders at **1440×900**, phone at **390×844** (DPR 2). The document never scrolls; regions
scroll inside themselves; the first viewport looks finished. Desktop rail uses `railV4`.

1. **chat**: v3's split work area (rail, chat list without Terminals, two panes with tab strips,
   folded earlier turn, running turn, queued card) plus v4 asks 1, 2, 5 and send-later (7): the
   context surface, the Todo links in the chat header, the scheduled strip (2 pending), and the
   pared-down composer with the schedule control beside send. Right pane: the PLT-214 Todo tab at
   pane width (Overview in the mock-up; see the change under v4.1 item 3).
2. **chat-solo**: the single-pane chat with its header and Todo links, the context surface, the
   **Schedule message popover open** from the send control (presets + date and time row), and the
   drag-to-split overlay (`dragSplit`).
3. **viewer**: the chat in the left pane; the right pane's strip holds the PLT-214 tab, the active
   **memory-profile.png** image tab and the staging-timeout.log preview tab. Draw the image in SVG
   from `viewer.chart`. Toolbar: zoom, fit, Download, Share, Open in Todo; file info (`viewer.file`).
   The chat or Todo attachment it came from reads as the thing that opened it.
4. **console**: rail with Consoles active; the consoles sidebar (sections, status, owner avatars on
   agent consoles, New console, search); the console work area with its tab strip
   (`consoles.tabs`), the k1 output (mono is right here) and the input line; the console's details
   (cwd, command, started by, linked session for k2).
5. **board**: v3's kanban, plus the scheduled-dispatch clock chips (PLT-221, RSH-34).
6. **todo**: PLT-214 with the tabs; **Activity active with All selected** in the filter tabs; the
   comment composer; the right rail with v3's groups plus a **Schedule** group (`todoSchedule`:
   estimate, progress bar 4h 10m of 6h, min chunk, deadline, Add to calendar) and Dispatch later…
7. **calendar**: rail with Calendar active; the 7-day view (Fri 13 → Thu 19, 08:00–19:00) with
   everything in ask 6; the ME-12 block selected with its popover or side panel (`calendar.selected`).
   Items outside working hours (Gym 07:00) still show (e.g. an "early" row).
8. **palette**, 9. **org**, 10. **utility** (Cron), 11. **limits**: as v3.
12. **settings**: as v3, plus a **Calendar** section shown open: Google Calendar connection and sync
    state, working hours, time zone, default estimate 30m, default minimum chunk, the scheduler
    (hourly, engine and model, employee: none).
13. **m-chat**: v3's phone chat plus the Todo links (main chip, "+2"), a compact context line that
    opens a sheet, the scheduled strip, the pared-down composer.
14. **m-board**: v3 plus the clock chip.
15. **m-todo**: PLT-214 at phone width: nav bar ‹ Todos, title and chips, scrollable tabs with
    Activity active and the filter tabs, an attachment row that opens m-viewer.
16. **m-calendar**: the Day view of Fri 13 with the deadline strip on top, a day switcher
    (Fri 13 … Thu 19, dots for busy days, Wed marked off), the now line, the blocks; tab bar with
    Calendar active.
17. **m-viewer**: the pushed full-screen image view: ‹ PLT-214, file name, the image fitted, Share /
    Save / Open in Todo. No browser chrome, no token prompt.
18. **m-console**: ‹ Consoles, "export tests", the output, the input with a key row (Esc, Tab, ⌃,
    ↑, ↓, ⌃C).

### Links (phone links must work over the LAN server)

Every link is a relative `href(screen)` so it works at `http://<host>:8828/<id>/<screen>.html`.
- Desktop: rail items; chat-list rows → chat; the Todo link chip PLT-214 → todo; board card PLT-214
  → todo; an attachment chip → viewer; the Consoles rail item → console; the Calendar rail item → cal-side (its View all → calendar).
- Phone: tab bar Chat → m-chat, Todos → m-board, Calendar → m-calendar, More → m-console (stands in
  for the More sheet); m-board card PLT-214 → m-todo; the Todo chip in m-chat → m-todo; ‹ in m-todo
  → m-board; the attachment row in m-todo → m-viewer; ‹ in m-viewer → m-todo; ‹ in m-console →
  m-chat. Unmocked targets are `#`.
- Touch targets ≥ 44px on every phone screen, including tab-strip tabs and chips.

## Design rules (Impeccable; unchanged from v2 and v3)

The Impeccable design skill is downloaded at
`https://github.com/pbakaus/impeccable` (Apache 2.0, not vendored here). Before building, read
`reference/craft-floor.md`, `reference/operate.md` and `reference/mode-operate.md` there (all
short). Every screen here is an **Operate** surface. In particular:

- **Standard shell, standard controls.** The concept's world lends only type, palette, density
  and ONE signature move (named in your brief). Navigation reads as navigation; buttons, tabs,
  inputs, selects, switches, tables, chips are the ordinary web controls. No costume of a
  newspaper, terminal, ledger, poster or IDE.
- **Clean.** Aligned grid, one spacing scale (4px base), one radius scale, a real type scale
  (1.125-1.2 steps, fixed rem, at least one 1.25x step between body and page title),
  line-height ≥ 1.3 (body 1.45-1.6), no UI text under 11px (12px+ preferred), padding ≥ 8px
  inside anything with a border or background.
- **Banned:** cream / beige / warm off-white grounds (neutrals are true greys or cool, or tinted
  by the brief's hue); kicker or eyebrow labels above headings; a coloured bar down one side of
  a rounded box (use a full border, tint or leading icon); gradient text; glass / blur;
  hard offset shadows; hero-metric tiles; sparklines or progress rings standing in for content;
  emoji or unicode glyphs as icons (use `ctx.icon` or your own SVG) (agent emoji avatars from `data.avatar` are product content and allowed; the "✦" in the model chip is product copy); monospace as decoration;
  nested cards; section numbers (01/02).
- **Colour does jobs.** Accent only for primary action, current selection, focus and state.
  State colours (running, failed, blocked, done) carry meaning and always come with an icon or
  text. Dark theme is designed (own greys, raised surfaces lighter, not inverted).
- **States show.** Hover/focus styles exist (`:focus-visible` ring); running, failed, queued,
  blocked and unread are each visibly distinct.
- **Self-check every PNG:** with the name covered, does it read as a polished product of its
  category (agent workspace / issue tracker / admin)? Is it at least as clean as Linear,
  HeroUI's own docs or Orca, and recognisably its own? If not, fix before reporting.

## Quality bar (checked by `node build/check.mjs <id>`)

- `IMPECCABLE FINDINGS` (Impeccable's detector, light and dark): **zero**, except
  `overused-font` (Inter is HeroUI's pinned face). Any other finding you
  keep must be argued in your report, one line each.

- 56 renders (28 screens × light/dark): zero page errors, zero failed requests, no
  document scroll (`HSCROLL`/`VSCROLL` flags), zero AA contrast failures (4.5:1 text, 3:1
  large). Exceptions only for decorative glyphs, explained in your report.
- Look at every PNG yourself (`shots/<id>/*.png`): nothing clipped, overlapping, cut off or
  misaligned; the dark theme is designed, not inverted.
- Accessible basics: real `<button>`/`<a>`/`<input>`, visible focus style, status never by
  colour alone (icon or text too), touch targets ≥ 44px on mobile.

## Current product, for the implementation-cost trade-off

React 19 + Vite, Tailwind v4 (`@theme inline` maps to semantic CSS variables: `--bg`,
`--text-primary/secondary/tertiary`, `--accent`, `--fill-*`, `--material-*`, `--separator`,
`--radius-sm..xl`), HeroUI v3 components re-themed through a bridge stylesheet, an Apple-HIG
fluid type scale, and an "Aero" glass identity layer (translucent blurred chrome). Desktop
navigation is a left icon rail; mobile is a bottom tab bar; chat is a session list + thread.
A token-only concept is cheap; a new shell layout (panes, docks, mastheads) is expensive.
None of the concepts may be a restyle of the glass/Aero identity. Both v4 versions are HeroUI v3 as designed.

## Commands

```
cd docs/design/hero-theme/mockups
npm install                        # playwright-core, only needed for check.mjs
node build/build.mjs hero-plus     # writes site/hero-plus/*.html
node build/site.mjs                # regenerates site/index.html
python3 -m http.server 8828 -d site   # then open http://127.0.0.1:8828/
node build/check.mjs hero-plus     # screenshots + overflow + contrast into shots/ (needs the server
                                   # and a Chromium; set CHROME=<path>; IMPECCABLE_BIN optional)
```

Index: `?c=hero-plus&s=<screen>&t=light|dark|both`. On a phone-width window the index turns into a
list of direct links; every page also works opened on its own.

## 8. Calendar states (spec 013), added after v4.1

Eight more screens draw the calendar states the first 18 do not. They use the same shell, open tab
set, tab strip and primitives (one dialog, popover, menu, tabs, switch, select), Hero tokens only,
and meet the same quality bar (`node build/check.mjs hero-plus` covers all 28 screens). Where they
differ from an earlier item, this section wins. In particular the scheduler banner reads
**"Scheduler moved N blocks · Review / Undo"** everywhere (runs apply their change set and are
undone, spec call C17); the earlier "proposes … Accept all" wording no longer applies.

| Screen | Shows |
|---|---|
| `cal-risk` | A deadline warning open on a block: state "Will miss", why (work left against free time before the deadline, what took the time), shortfall, five quick fixes (FR-032, FR-033). One day over capacity with "Move lowest-priority work" (FR-035). |
| `cal-moved` | The banner with Review open: what moved, was added and removed, each with its reason; the run's trigger, cost and what it decided against; Undo run (FR-034, FR-039, FR-057). |
| `cal-google` | Settings → Calendar with a failing Google sync: last sync time, the fix as the reconnect steps (open Google, paste the address from the browser bar), calendars to read, ignore or turn off, hide titles, rules for events that become Todos (FR-009, FR-060 to FR-069). |
| `cal-series` | The repeating-series editor in the shared dialog (rule, fixed time, must-do or skippable in one line each, stack limit, pause, end date) over the calendar, with a stacked "Weekly review ×2" and a faded skipped occurrence behind it (FR-040 to FR-048). |
| `cal-dayoff` | The single-day override menu (Start later today, Stop early, Block 13:00–15:00, No tasks today, Reset) and the busy block editor with repeat and per-event buffers (FR-025, FR-029a). |
| `board-private` | A private board: lock badge and "Private" in text, the personal board listed apart in the board switcher, the confirm when making a board not private (FR-073, FR-075, FR-076). |
| `m-cal-sheet` | Phone: the block action sheet: Mark done, Mark done for one minimum chunk (only when the Todo sets a minimum chunk), Move to (day and 5-minute time steps), Re-plan from now (FR-008, FR-036). |
| `m-cal-risk` | Phone: the deadline warning with its fixes, pushed from the calendar with the tab bar. |

Sample data is `calendarStates` in `build/data-v4.mjs` (invented content only). The screens are
`concepts/hero-plus/calstates.mjs`; the calendar renderer in `calendar.mjs` takes options so every
state reuses the same blocks, day heads, deadline strip and tray.

## 9. The Calendar sidebar and the Calendar as a regular tab (operator feedback, after section 8)

Two operator asks, drawn in `calside.mjs`, `calendar.mjs` and `calstates.mjs`. Where this section differs
from sections 1 to 8, this section wins. Each call below is a design call and is
reversible; the file to change is named.

**A. Calendar section sidebar (desktop).** With the Calendar rail item current the shell shows a sidebar
in the Chats and Consoles slot (same 280px width, `h-list surface`). It only opens things: the panes keep
whatever tabs they had. Top to bottom:

1. Header: "Today" and the date, previous / next day, and a Today button when the sidebar is on another day.
2. Compact scheduler line: status, and "Scheduler moved N blocks" with Review / Undo (C17). With deadline
   warnings open it reads "N Todos will miss their deadlines" with Review.
3. Day view: a deadline row (or "No deadlines today · Next: …") and the early row, then a time column over
   work hours with the now line, Todo blocks (at-risk flag, chunk "2 of 3"), busy and Google blocks, Done
   blocks struck through. It is drawn at a readable scale (52px an hour, 08:00 to 19:00) with no inner scroll. A block is a
   button that opens its Todo as a tab; the mock-up shows the hover and picked states, no popover.
4. At risk (n), Unscheduled (n) and Repeating (n), further down the column: the items and wording of the old bottom
   trays; Unscheduled keeps its drag grip and "Add estimate".
5. View all: full-width button pinned to the bottom. It opens, or focuses, the Calendar tab.

**B. The Calendar is a regular tab.** Same markup and styling as the Todo, chat and console tabs (icon, title
"Calendar", close button), placed after the existing tabs because it was opened last. It is no longer an app
icon tab at the front of the strip; Settings, Org, Cron and Limits are unchanged. It only exists in the strip
once opened (View all), so `cal-side` and every other screen show the strip without it. Its content is the
standard in-tab page: `largeTitle` header (title "Calendar", sub the date range; actions previous / next,
Today, the Day / Week / 7 days / Month switch, the Google sync status), `h-page h-intab`. The scheduler
banner (C17), grid, deadline rows and block popover stay. The At risk / Unscheduled / Repeating trays are gone
from the tab; they live in the sidebar.

**C. Phone.** No sidebar. `m-calendar` is the same daily home: the day view, then At risk / Unscheduled /
Repeating, then View all (opens the week view). Phone has no drag: Unscheduled shows a Place button that opens
the move sheet (the board's phone rule), and its hint reads "Tap Place to pick a time". The bottom tab bar is unchanged (C18). `m-cal-home` draws the home scrolled to the lists
(the first viewport of `m-calendar` is the day view); `m-cal-sheet` opens over
the home with the picked block behind the scrim; `m-cal-risk` carries an "At risk · 1 of 2" row back to the list.

| Screen | Shows |
|---|---|
| `cal-side` (new) | The moment after clicking the rail item: Calendar current, the sidebar on today, the panes untouched (the chat tabs, no Calendar tab yet). |
| `calendar` | The sidebar plus the Calendar tab active in pane 1 (opened by View all). |
| `cal-risk` | Sidebar on Mon 16: warning line, "Will miss" on the block, both Todos under At risk. The tab holds the warning card (one column now) and the over-capacity notice. |
| `cal-moved` | Sidebar scheduler line with Review open; today's moved block flagged. The tab holds the review panel. |
| `cal-dayoff` | Sidebar day view shows the early-stop hours; the tab holds the hours menu and the busy block editor. |
| `cal-series` | The series dialog over the sidebar and tab; the skipped Gym is in the sidebar's early row. |
| `m-calendar`, `m-cal-home`, `m-cal-sheet`, `m-cal-risk` | The phone home at the top of the day; the same home scrolled to At risk / Unscheduled / Repeating / View all (`m-cal-home`, new); the block sheet over it; the warning. |

`cal-google` and `board-private` are unchanged. Every other screen is pixel-identical to before except its
pane 1 tab strip, which no longer has the Calendar icon at the front (nothing below the strip changes).

**Calls made (all reversible):**

1. *Sidebar slot:* Calendar reuses the Chats/Consoles slot, width and surface, rather than a new region.
   Reverse: drop `sidebar` from `calendarScreen`.
2. *Tab default view:* beside the sidebar the pane is about 720px, where seven columns leave about 105px per
   weekday, too narrow for block titles. The tab opens on **Week** (working days only, about 125px each; the
   non-working weekend is hidden), and the switch shows Week selected. 7 days stays one click away and keeps the
   weekend as two 40px strips (`view: "7 days"` in `calendarScreen`). Work week over 3 days because the sample
   week has only one working day before the weekend and every state (Mon over capacity, Tue deadline, Wed off) fits.
3. *Calendar tab only when opened:* it is not part of the shared tab set (`openTabs({ cal: true })`), so the
   other screens lose the front icon rather than gain an end tab. The phone strip on `m-chat` keeps its
   Calendar tab unchanged.
4. *Sidebar day shown:* today by default; `cal-risk` shows Mon 16 so the Today button and a flagged block are
   drawn. The at-risk flag on today's own blocks needs an at-risk Todo scheduled today, which the sample data has none of.
5. *Day view and lists:* the sidebar is one scrolling column (header and scheduler line, then the day view, then the lists, with View all pinned outside the scroll). The day view takes the top of the column at 52px an hour so 08:00 to 19:00 shows without an inner scroll at 900px tall; shorter windows scroll the column. `cal-risk` is drawn scrolled to the At risk list.
6. *Close button reachable:* the active tab's close button is a tab stop (the others stay out of the tab order,
   as before), for every tab kind.
7. *Risk card:* the deadline warning card is one column, 372px, docked right so the Mon block it describes stays visible.
8. *Phone View all:* opens the week view (not drawn as its own screen); the home opens at the top of the day, with
   the lists below the fold, so the check renders a tall copy as evidence.


## 10. Memory page (spec 017)

An app page at `/memory`: a rail item after Limits on desktop, under More on the phone. It opens as a tab
like Cron and Limits, has no section sidebar, and keeps its store switcher and filters inside the page. On
desktop an entry opens in a side panel inside the tab; on the phone it is a pushed view with a back control,
following the Todo detail. Drawn in `concepts/hero-plus/memory.mjs`. The Memory app tab and rail item appear
on these screens only, so the earlier screens are unchanged. Every field drawn is one in
`specs/017-memory-stores/contracts/memory-api.md`.

**Strength in words.** The number is never shown. A word always carries the state; the three bars only repeat it.

| Word | Strength | Said in the details |
|---|---|---|
| Strong | 0.5 and over | Used or changed recently. |
| Fading | 0.15 to 0.5 | Not used for a while. It is archived if this goes on. |
| Nearly archived | under 0.15 | It will be archived soon unless an agent uses it, or you edit or pin it. |
| Pinned | pinned | It never fades or gets archived. |

The gateway archives an entry under 0.05, so "Nearly archived" covers 0.05 to 0.15.

| Desktop | Phone | Shows |
|---|---|---|
| `mem-list` | `m-mem` | Entries of one store (phone: all stores), search and the six filters |
| `mem-all` | `m-mem-search` | A search over all stores with filters set |
| `mem-stores` | `m-mem-stores` | The store switcher: private, only you, no new entries |
| `mem-filter-strength`, `mem-filter-project` | `m-mem-filters`, `m-mem-filter-project` | The strength and project filters (phone: the filter sheet, and the project picker) |
| `mem-entry` | `m-mem-entry` | Text, actions, strength, where it came from, history |
| `mem-edit`, `mem-conflict` | `m-mem-edit`, `m-mem-conflict` | Editing, and an edit that someone else saved first |
| `mem-add` | `m-mem-add` | Adding an entry: the edit form plus the store, offering only stores the viewer may write to |
| `mem-move` | `m-mem-move` | Choosing a store to move to |
| `mem-pinned` | `m-mem-pinned` | Pinned tab |
| `mem-review`, `mem-review-change`, `mem-review-skipped` | the same with `m-` | Bulk accept, change and reject; one not accepted (desktop), which stays listed and marked with the counts of what is left; and a "looks personal" suggestion with no store: it offers Choose store and Keep here, and a bulk accept skips it and says so |
| `mem-archive`, `mem-delete` | `m-mem-archive`, `m-mem-archived`, `m-mem-delete` | Archive tab, restore, delete for good and its confirmation |
| `mem-activity` | `m-mem-activity` | Activity, refused requests included, never their text |
| `mem-private`, `mem-move-private` | `m-mem-private`, `m-mem-move-private` | A private store, and the confirmation that names who will be able to read a moved entry |
| `mem-member-home`, `mem-member`, `mem-member-add`, `mem-member-entry` | the same with `m-`, and `m-mem-member-stores` | A board member: Memory beside Calendar in their app's header, their boards' stores and their own, adding, and a store they can only read |
| `mem-empty`, `mem-nomatch`, `mem-loading`, `mem-degraded` | the same with `m-` | Empty store, nothing matching, loading, memory backend down (word search only) |
| | `m-mem-more` | Memory under More |

**Choices a build should keep.**

- The strength words and thresholds live in the web app. No forecast of when an entry will be archived is shown.
- A session, Todo or project the viewer may not read comes back empty. Its row is left out, with no hint that
  anything is hidden.
- The gateway's own automatic archiving has the actor kind `gateway` and is shown as "Hundredfold".
- A "looks personal" suggestion with no target has no Accept. "Keep here" rejects it.
- A moved entry says "First written in" and has a "moved it from X to Y" line in its history. A viewer who
  cannot read the store it came from gets no "First written in" row, no line for the write, and the move reads
  "from another store".
- Delete for good does not promise the text is gone: the search server, backups and chats may still hold it,
  and the dialog says to change a password or key.
- A member's screens never link to the operator's.
- A focus ring is drawn inside anything that sits against the edge of a box that scrolls or clips.
- An archived department's store takes no new entry and no move into it, and is not offered by Add or Move. What
  it holds can still be changed.
- On a phone the member header tightens its gaps so two boards, Calendar, Memory and the account fit 390px. More
  boards scroll, as they do today.

**When the search server cannot be used.** Only the operator is told why:

- "The search server is not answering, so search matches words, not meaning."
- "The search server accepts requests without a key, so memory will not use it."
- "The search server refused the key."

Everyone else sees only that results come from a word search. No further screens.
