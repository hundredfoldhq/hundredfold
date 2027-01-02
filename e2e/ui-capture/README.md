# UI captures: before/after evidence for pull requests

Every pull request that changes how the web UI looks carries the same
evidence: each affected screen in light and dark, at desktop (1440×900) and
narrow (390×844) widths, before and after, laid out as one comparison sheet
per screen.

## What runs

- `scripts/capture-ui.sh` creates a throwaway sandbox gateway (its own port,
  its own temporary home, no engine credentials), seeds it with neutral
  fixtures, photographs the screens, and destroys the sandbox on exit.
- `seed.mjs` is the fixture set: one chat with a short markdown conversation
  that ends on a message naming the first Todo (so there is a mention to
  hover), and six Todos across the board's columns. Every string is generic,
  because the images go on public pull requests.
- `screens.mjs` lists the screens, themes and viewports. Add a screen here
  when a change touches one that is not listed. A screen that only makes sense
  at one width (the nav rail and the Todo mention's glance are desktop only)
  names it with `viewports: ['desktop']`; `prepare(page)` drives the page into
  the state to photograph, by the pointer or by a real Tab and focus. A screen
  that refuses a chunk on purpose names the page error that causes in
  `expectedErrors`; any other page error still fails it.
- `capture.mjs` takes the photographs. It fails a screen that never shows its
  fixture text, throws a page error, or shows the sandbox token or anything
  shaped like an id.
- `sheet.mjs` pairs a `before` and an `after` directory into one sheet per
  screen.

## Recipe

```sh
# 1. The base: a detached worktree of main, built once.
git worktree add --detach ../base origin/main
(cd ../base && pnpm install && pnpm build)

# 2. Before, from the base build; after, from your branch's build.
HUNDREDFOLD_CAPTURE_REPO=../base scripts/capture-ui.sh shots/before chat settings
pnpm build && scripts/capture-ui.sh shots/after chat settings

# 3. One sheet per screen, attached to the PR.
node e2e/ui-capture/sheet.mjs shots/before shots/after shots/sheets
gh pr edit <PR> \
  --attach './shots/sheets/chat.png#Chat: before and after, light and dark, desktop and narrow' \
  --attach './shots/sheets/settings.png#Settings: before and after, light and dark, desktop and narrow'
```

Name only the screens the change affects; with no names every screen is
captured. Keep the shots out of the repository.

## Menus

`HUNDREDFOLD_CAPTURE_TOOL=menus.mjs` drives the dropdown and context menus in the
sandbox and checks how they behave (focus returns to the trigger, typeahead,
nested submenus, Escape, an outside press reaching its target, the context menu
by right-click and Shift+F10, a phone tap, a held touch that opens the context
menu and leaves it open when the finger lifts (Chromium only, over CDP touch), a
cold first open, a popup that cannot be fetched, and the idle warm-up), in whichever browser `HUNDREDFOLD_CAPTURE_BROWSER` names. It exits
non-zero when a check fails and photographs the open states. The screens
`session-row-menu`, `pane-menu`, `board-card-menu` and `model-menu` are the menus'
before and after. `HUNDREDFOLD_CAPTURE_TOOL=measure-open.mjs` reports what a menu's first
open downloads on the chat and board routes (gzip bytes of the scripts).

## Selects

`HUNDREDFOLD_CAPTURE_TOOL=selects.mjs` writes a small org into the sandbox (one scoped
department, whose option is disabled) and drives the agent editor's selects:
a click and the keyboard open the list, typeahead, arrow keys skip a disabled
option, Escape and an outside press close it with focus back on the trigger, a
choice sticks, and a phone tap. It runs against any build, so the same command
gives the before and the after, exits non-zero when a check fails, and
photographs the closed and open states and the settings page's native selects.

## Org screens

`org-map`, `org-employee`, `org-employee-editor` and `org-department` show a seeded org (`seed-org.mjs`:
four departments, one scoped, managers with reports). `capture-ui.sh` writes it only when one of those
screens is named, or no screen is, so the other screens' fixtures and baselines do not move.

## Every row of a chat

`chat-rows-notices`, `-receipts`, `-receipts-open`, `-work`, `-work-open` and `-composer` (`screens-chat-rows.mjs`) show each
kind of row a transcript draws beside plain messages, closed and open, in windows tall enough to hold them all. Their chats are
`seed-chat-rows.mjs`: add a row there when the chat gains a new kind.

## The Memory page

`memory-list`, `-entry`, `-edit`, `-delete`, `-add`, `-archive`, `-activity`, `-empty` and `-down` (`screens-memory.mjs`). A
sandbox has no search server and no sign-in, so the gateway's answers are written there and given in the browser.

## The inspector's fallback chain

`chat-fallback-chain`, `-serving`, `-override`, `-none` and `-auto-resume` (`screens-fallback.mjs`) show the chat
inspector's Model section in each state of a session's fallback chain. The chain is written into the gateway's answers
in the browser, so they need no engine installed.

## Settings-family screens

`settings`, `settings-engines`, `settings-connectors`, `settings-apps`, `skills`, `skill-detail`, `cron`,
`cron-detail`, `logs`, `limits`, `auto-dispatch`, `hooks`, `notes`, `notes-editor` and `more`
(`screens-pages.mjs`). Skills, cron jobs with run history, a small notes folder and a `hooks` block come
from `seed-pages.mjs`, written (with notes switched on) only when one of the skills, cron, notes or hooks
screens is named, or no screen is. The hooks block makes the api seed's Todo writes fire, so the Hooks
screen's run log holds real rows. The logs screen filters to the cron lines and the auto-dispatch screen
rewrites the rules path, because the gateway's own lines name the sandbox's paths.

## The calendar's screens

`scripts/check-calendar-ui.sh <out-dir> [scene ...]` opens every calendar screen and state, desktop and phone, light
and dark, photographs each one and holds it to the same rules. It exits non-zero when a scene breaks one, so it can be
run again after a merge:

```sh
pnpm build
scripts/check-calendar-ui.sh shots/calendar            # everything, 45 minutes or more
scripts/check-calendar-ui.sh shots/calendar 'tab-*' settings-file
```

- `calendar/seed.mjs` fills a sandbox through the gateway's own routes: a full week for the operator (risk, conflicts,
  a day off, repeating Todos with a stack, every way a scheduler run can end) and a member for each state that would
  spoil it: not turned on, nothing planned, a broken config file with a failing sync, a model with no known price, a
  run that is going with Google's consent gone.
- `calendar/fake-google.mjs` stands in for Google inside the gateway, and the repository's fake engine for Claude.
  Nothing leaves the machine.
- `calendar/fake-clock.mjs` holds the clock of the sandbox and of the seed at today 08:00 (`CALENDAR_CHECK_AT`, set by
  `scripts/check-calendar-ui.sh`), and `check.mjs` holds the browser at the same instant unless a scene names its own `time`. Blocks are
  placed from "now", so the check gives the same result at any hour of the day.
- `calendar/scenes.mjs` lists the scenes: whose browser, which address, and the presses that lead there. A state that
  would take hours to come about, and a refusal, are answered by the scene instead. `shows` is what must be on the
  screen for the scene to count: without it, a state that has gone would pass for one that is fine.
- `calendar/rules.mjs` (with `in-page.js`, the part run in the page) is what each is held to: WCAG AA contrast as the mock-ups' `build/contrast.mjs` works it out,
  text cut off without an ellipsis, anything that scrolls sideways or spills out of its box, a control under another
  one, and on a phone a control smaller than 44px (40px in Settings, which draws its rows so; 24px for a block of the calendar's
  grid, an exception that `rules.mjs` gives its reason for: 44px for a quarter of an hour would need 176px an hour). Text that is cut short with
  an ellipsis is listed in `report.json` to be compared with the mock-up, and fails nothing.

A card's last lines, and a day's spare time, are left out whole when there is no room for them, and all of it is in their
names. That passes; half a line does not.

The calendar's look has its own captures, in `calendar-look/`. They need no seed: `wire.mjs` is the fortnight the mock-ups
draw, as the gateway would send it, and it is answered in the browser, so the app can be laid beside them.

```sh
scripts/capture-ui.sh shots/look look-week look-month look-phone-day        # screens-calendar-look.mjs, look-*
HUNDREDFOLD_CAPTURE_SEED_CALENDAR=1 HUNDREDFOLD_CAPTURE_TOOL=calendar-look/measure.mjs scripts/capture-ui.sh shots/look
```

- `measure.mjs` holds the drawn page to the rules of `docs/design/hero-theme/CALENDAR-LOOK.md` and times how long the calendar
  takes to appear on a slow line. `HUNDREDFOLD_MEASURE=times` takes only the times, for a build from before the look.
- `keyboard.mjs` walks it with the keyboard alone, and `drag-video.mjs` records View all being dragged into the tabs.

`HUNDREDFOLD_CHECK_THEMES`, `HUNDREDFOLD_CHECK_VIEWPORTS`, `HUNDREDFOLD_CHECK_BROWSER` and `HUNDREDFOLD_CHECK_REPO`
narrow it or point it at another build; `HUNDREDFOLD_CHECK_HOLD=1` leaves the sandbox up afterwards to look around in.

## Shared controls

`member-board`, `member-account-menu`, `member-new-todo` and `board-share-dialog` (`screens-controls.mjs`) show a board
member's header, a menu opened by a click, their New Todo dialog, and a board's sharing dialog with a removal to confirm
and its filled button hovered. Headless Firefox reports no hover, so take the last one with
`HUNDREDFOLD_CAPTURE_BROWSER=chromium`.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `HUNDREDFOLD_CAPTURE_REPO` | this checkout | The built checkout to photograph. |
| `HUNDREDFOLD_CAPTURE_PORT` | `8062` | Sandbox port, at or above 8060. |
| `HUNDREDFOLD_CAPTURE_TMP` | `/tmp` | Where the throwaway host home goes. |
| `HUNDREDFOLD_CAPTURE_NODE` | node beside pnpm | Node binary for the sandbox and scripts. |
| `HUNDREDFOLD_CAPTURE_BROWSER` | `firefox` | `firefox` or `chromium`. Use the same one for both sides. |
| `HUNDREDFOLD_CAPTURE_KEEP_DRI` | unset | Set to leave `/dev/dri` visible to Chromium. |
| `HUNDREDFOLD_CAPTURE_MESSAGES` | unset | Pads the seeded chat with generic filler to this many messages. The `chat-long` screen (the thread scrolled to the middle, so text passes under the chrome) is only captured when it is set, and the `chat` screen needs it unset. |
| `HUNDREDFOLD_CAPTURE_TOOL` | `capture.mjs` | The script to run against the sandbox: `capture.mjs`, `blur-count.mjs` or `perf.mjs` (below). |
| `HUNDREDFOLD_SHEET_LABELS` | `Before,After` | Column names for `sheet.mjs`, e.g. `Firefox,Chromium` to compare two browsers. |

Firefox is the default. Both render `backdrop-filter` and `light-dark()`.

Headless Chromium still opens `/dev/dri` from its GPU process. On a host whose
GPU driver is wedged (`nvidia-smi` cannot find the device) that open blocks in
the kernel, and anything that needs the GPU process hangs the page: the app's
emoji favicon draws on a canvas, so every route freezes, as does WebGL or a
screenshot. With `HUNDREDFOLD_CAPTURE_BROWSER=chromium` the script therefore runs the
capture under `bwrap --dev-bind / / --tmpfs /dev/dri`, which makes Chromium
fall back to software rendering. It needs `bwrap` with unprivileged user
namespaces; without `bwrap` a warning is printed and the device stays visible,
and where `bwrap` cannot create the sandbox the run fails with its error. On a
host with a working GPU the sandbox masks it (captures are software-rendered
either way); set `HUNDREDFOLD_CAPTURE_KEEP_DRI=1` to skip it.

Every capture also gets an axe pass (`@axe-core/playwright`, WCAG 2 A and AA).
It only reports: a line per capture on the console and `axe.json` in the
out-dir (rule, impact, node count and the first selectors). Violations never
fail the run. "To review" counts are axe's incomplete results, which includes
text on gradients and translucent surfaces that it cannot resolve; the contrast
unit test in `packages/web/src/routes/__tests__/hero-theme.test.ts` covers
those. The same line says when the document itself scrolls (`HSCROLL`,
`VSCROLL`, also in `axe.json`), which no screen should: regions scroll inside
themselves.

Captures run with reduced motion, so a sheet compares states rather than
frames of a transition.

## The tab system on video

`HUNDREDFOLD_CAPTURE_TOOL=tabs-video.mjs` records the tab system (spec 014, US2) as one
video of about half a minute: two chats side by side, every rail destination
visited in turn (Settings included) while the other pane stays as it was, a
reload that brings the same layout back, then Back and Forward. A caption names
each step. It checks the layout at every step and exits non-zero when a check
fails, and writes `tabs-us2.webm` to the out-dir. Run it with
`HUNDREDFOLD_CAPTURE_BROWSER=chromium` (Playwright's Firefox reload makes a new
history entry, which a real reload does not) and
`HUNDREDFOLD_CAPTURE_SEED_PAGES=1` (which puts Notes on the rail).

## Blur budget and scroll frame times

Two more tools run in the same sandbox, through `HUNDREDFOLD_CAPTURE_TOOL`:

- `blur-count.mjs` opens the chat in each theme and width, with the thread at
  rest and scrolled up, and lists every element whose computed
  `backdrop-filter` is not `none`: all of them in the DOM and the ones visible
  at once. On desktop it also opens the nav rail's label and the Todo mention's
  glance, one at a time, and counts again: an open overlay is one more surface
  within the same budget, and none may blur under Reduced. It exits non-zero over 3 visible blurred surfaces, over a 32px
  radius, or any blur at all under Reduced or a coarse pointer (Chromium).
- `perf.mjs` (Chromium only) scrolls a long transcript up and down with real
  wheel gestures at 4× CPU throttle and records the gap between animation
  frames, printing the median and 95th percentile per run. Set
  `HUNDREDFOLD_CAPTURE_MESSAGES=400`. It writes `perf.json` with every frame gap, so
  runs from several launches can be pooled; run the two builds alternately
  (before, after, before, after) so host load drifts across both. With
  `/dev/dri` hidden this is software raster, where a blur costs more than on a
  GPU: compare the builds with each other, not with a target. `HUNDREDFOLD_PERF_RUNS`,
  `HUNDREDFOLD_PERF_THROTTLE` and `HUNDREDFOLD_PERF_VARIANTS` (for example
  `dark-desktop,dark-narrow`) tune it.

Headless Firefox does not render `backdrop-filter` at all, so a Firefox sheet
shows the glass tint without its blur; judge the blur in a Chromium sheet.

## The phone board

`HUNDREDFOLD_CAPTURE_TOOL=phone-board.mjs` drives the Todos board at 390px with touch
and checks it: the board is the default view, one column fills the screen with
the next peeking in, a swipe settles on a column (snap) and the dots follow it,
"Move to…" moves a card by taps and the gateway agrees, a long press does not
lift a card (Chromium only, it needs raw touch input), Board | List is one tap
and remembered across a reload, and no card, column, header or rail blurs, on a
phone or a desktop. It exits non-zero when a check fails and records the same
walk-through to `phone-board.webm` in the out-dir. The screens `board-phone`,
`board-phone-swiped`, `board-phone-list`, `board-phone-move`, `board-closed` and
`board-sticky-header` photograph the board's states for before and after.

`HUNDREDFOLD_CAPTURE_TOOL=board-move-frames.mjs` samples, on every animation frame,
which board column holds one card across a status move: the card's "Move to…"
menu at phone width, in the browser `HUNDREDFOLD_CAPTURE_BROWSER` names, ten moves by
default and the count after the arguments. Every frame must hold the card in
exactly one column: it fails on a frame that finds it in none — the blink when
the column it left refetches first — or in two, and prints the per-move frame
counts so a green run shows the probe watched.

