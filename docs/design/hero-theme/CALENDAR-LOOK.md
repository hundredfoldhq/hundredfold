# The calendar's look: two directions

**Boards was chosen, and is built.** Daylight stays here as the one that was not.

The shipped calendar works and looks generic. These mock-ups redraw it twice, over the same invented
fortnight, so that the only thing to compare is the design. They are pictures, not product code.

To see them: `python3 -m http.server 8828 -d mockups/site`, then
`http://127.0.0.1:8828/?c=compare&s=cal-week&t=both`. Every screen is drawn light and dark.

## Why the shipped one looks dull

It is not the palette. HeroUI's greys are fine on every other screen. The calendar stacks them: a grey
canvas, a white page, a grey well on the page, grey events in the well, and grey hatching behind them.
The only strong colours left are the status bands, so the eye goes to the scheduler and to warnings
instead of to the day. At 1440 by 900 the first hour line is about 620px down the window.

What I would add to the palette is small: six board hues (Boards), or three ground tokens and a meeting
tone (Daylight). Nothing that exists changes.

## The two directions

| | **Boards** (recommended) | **Daylight** |
|---|---|---|
| Idea | Colour says which board the work is from | The ground is the hour: night, morning, day, night |
| Days | Equal columns | Today is twice as wide, the rest are equal |
| Work | Solid, in its board's colour. Personal work has a folded corner too | A plain card; only the one you are in is in the accent |
| Meetings | Outlined | Dark |
| Sidebar | A week to step through, then the day | The day, from top to bottom |
| Month | Coloured lines | A strip of the day's shape in each cell, then plain lines |
| At 1440 wide, with the sidebar | 7 days | 7 days, the later ones narrower |
| Costs | A colour for each board | A wider first column, and new ground tokens |

**Take Boards.** A person has one calendar that holds shared and personal work together, and colour is
what tells them apart at a glance in all four places: week, month, sidebar and phone. Personal work also
has a folded corner, so that nobody has to see the colour to know it.
Daylight is the calmer screen for the day you are in, but it makes next week and the month harder to
read, and it says nothing about whose work a block is.

Daylight's night ground can be laid under Boards later without changing anything else. Its wide first
column cannot: it would have to be chosen now.

## Rules

A calendar change that breaks one of these goes back. Each can be checked on a screenshot or in the page.

| # | Rule | How to check | Shipped |
|---|---|---|---|
| 1 | The calendar comes first. The hours start within 200px of the top of the window at 1440 by 900, in the tab and in the sidebar. On a phone, the same 200px, with other tabs open or not. That is with two rows of Due and one of Any time, the most there are before someone asks for more. A phone with other tabs open has one row of Due | Measure the top of the scrolling hours | About 620px |
| 2 | One ground. The grid sits on `--surface` and runs to the edges of the pane | No background or radius on anything that holds the grid | Grey well, 16px radius |
| 3 | No bands. Nothing full-width and tinted stands above the grid. Scheduler status is one 32px text button that opens the rest | Look for a tinted row | Two |
| 4 | Say it once. A deadline that will be missed is red on the deadline. Its work carries the icon and no red | Count the red things for one deadline | One for the deadline and one for every block |
| 5 | Red means late. Delete aside, nothing else is red. The time now is drawn in ink | Search for `--danger` | Now line is red |
| 6 | Fill says what a thing is. In Boards: solid is work, outline is an event, flat grey is Unavailable, hatching is blocked time, dashes are a repeat that is not a Todo yet. Hours outside the working day are shaded, never hatched | One look for each kind | Hatching is also days off |
| 7 | A coloured block has no border. Daylight's plain card has a hairline, because it is white on white | Computed style | Every block has one |
| 8 | The title wins. It wraps before it is cut, and takes the line the time would have had. Two things at once share the column and wrap | An hour-tall block at 120px or wider shows all of a four-word title | "Writ…", "Chas…" |
| 9 | An icon on a block says done, will miss, pinned or repeats. Nothing has an icon for its type | Count icons | One on every block |
| 10 | Nothing to say, nothing drawn. No "No deadlines today", no empty load bar. Spare time shows on a column narrower than about 135px only when it is under an hour, or over | An empty day is empty | A card that says there are none |
| 11 | One filled button on a screen, and it is Add. An open form has one more, Save. Two things that are not actions may have the accent: the day or time picked in an open picker, and in Daylight the block you are in | Count accent fills, then take those two away | Add is grey, like everything beside it |
| 12 | The line for now never crosses a title | A block that began ten minutes ago | It crosses |
| 13 | The frame is drawn at once: date, hours and the line for now need no data. Counts and blocks appear in their places, and nothing moves. When the Due rows arrive above the hours, the hours scroll by the height of the rows, so each stays where it was | No "Loading". 12:00 is at the same height in `cal-load` and `cal-side` | "Loading calendar" |
| 14 | No text is under 11px, and a time is never larger or heavier than its title | Computed style | 10px in the date picker |
| 15 | Colour is never the only sign. Personal work has a folded corner and a square dot, a deadline that will be missed has a triangle and says so, and a block's spoken name says its board. Any two board colours are 9 or more apart (OKLab distance x100) in normal sight and in both kinds of red-green colour blindness, and 12 or more from the accent | `node build/hues.mjs` in `mockups/`, and read a block's accessible name | Colour does not say the board |
| 16 | What is selected has an ink ring with a gap, never the accent, which is too close to a block's own colour | Select a block of each board | Accent ring |

The rest is as everywhere: AA contrast, 44px touch targets on a phone, no blur.

## What each screen settles

| Screen | Shows |
|---|---|
| `cal-week` | One Week view. It opens just before the first thing of the day, and all 24 hours scroll |
| `cal-late` | The same week in the evening, to midnight |
| `cal-wide` | More days on a wide screen: as many as fit at about 132px, from 7 to 14. Daylight fits the same number by making later days narrower |
| `cal-month` | Month. A thing that happens every day is left out, a Todo in several blocks is one line, and only events show a time, because work can move |
| `cal-create` | A drag on empty hours, and the menu beside it. One list feeds this menu and Add; Add has Repeating Todo as well |
| `cal-open` | A block selected and opened: whose it is, when, and what can be done with it |
| `cal-form` | A fixed event, made next to its slot and not in a dialog over a dark page, with the app's date picker |
| `cal-block` | Blocked time selected, with its note, Delete, and the time list |
| `cal-status` | What the scheduler did, Undo, Re-plan from now, and Google's state, behind one quiet button |
| `cal-lists` | At risk, Unscheduled and Repeating opened from the tab, with nothing repeating yet. In Boards, the key to the colours |
| `cal-side` | The sidebar. View all is at the top, in the style of the other sidebars' buttons. What is due that day, and what can happen at any time, is above its hours. The three lists are quiet rows at the foot. The day's name opens the app's date picker, and beside it is the view: Day, Agenda or Month |
| `side-agenda`, `side-month` | The sidebar's Agenda and Month (`look-side-agenda`, `look-side-month`; shipped, not mocked up). Agenda is the tab's list at the sidebar's sizes: under 340px how long a thing takes goes under its time, and under 220px its time goes over its title. Month is the phone's small month and the picked day's list |
| `cal-side-late`, `cal-side-none` | The same on a day with a deadline that will be missed, and on a day with nothing due |
| `cal-load` | The sidebar the moment it opens |
| `cal-drag` | View all dragged to a place in the tabs |
| `cal-planned`, `cal-unplanned` | Planned on a Todo and on its card, kept apart from Start after and Due, and the reason when it is not scheduled |
| `m-day`, `m-month`, `m-create` | The phone. The same grid as the desktop, the lists in one row above the tab bar, and Add |
| `m-due`, `m-due-late`, `m-day-late`, `m-day-none` | The list that a tap on those rows opens, the same with a deadline that will be missed, a day with a deadline that will be missed, and a day with nothing due |

## What is due that day, and what can happen whenever

The tab, the sidebar and the phone show them the same way, in two labelled rows between the date and the hours.

- **Due** holds deadlines and nothing else: those that will be missed, then the others by time. Two at most,
  then "1 more" ("+1" in a narrow column of the week).
- **Any time** holds repeats with no hour. They are not deadlines, so they never sit under Due. One at most,
  then a count. A real Todo is drawn as work; a repeat that is not a Todo yet is dashed, as on the hours.
- **Opening the rest.** In the tab and the sidebar the count opens them in place. On a phone both rows are one
  target, at least 44px tall, and a tap opens the whole list, under the same two headings (`m-due`).
- **Quiet.** A deadline is plain text and a flag. Only one that will be missed is red, and it says so in
  words wherever there is room for its time.
- **Nothing there, nothing drawn.** The hours move up into the space.
- **The count has its own space.** When the second title is long, the title shortens. Its time and the count do not.
- **Other days.** Beside a date, a flag says something is due then, and a red triangle that it will be missed, in
  the row of days and in the phone's month. The date's spoken name says the same. A dot is never a deadline: dots
  are in the phone's month only, one for each thing on the calendar, in its board's colour.

## Which colour is which board

Open a block and its board is the first line under the title (`cal-open`). The lists panel ends with a key to
all of them (`cal-lists`). On a phone the same details open in a sheet, and the month's list names the board.

## For whoever builds it

- **Board colours.** Boards store no colour. The personal board is violet and the others take a hue
  each in the order they were made, so that adding a board never recolours another. After the last one
  they repeat. The gateway works it out (`calendar/board-hues.ts`) and the app draws `--board-0` to `--board-5`
  (`globals.css`). Choosing a colour by hand can come later. There is no red, orange or yellow among them, because
  those mean late and at risk. A Todo on no board is grey.

  | Token | Light | Dark |
  |---|---|---|
  | Indigo | `oklch(38% .17 270)` | `oklch(43% .17 270)` |
  | Green | `oklch(52% .095 178)` | `oklch(52% .095 178)` |
  | Plum | `oklch(41% .17 340)` | `oklch(42% .17 338)` |
  | Violet, personal | `oklch(55% .2 302)` | `oklch(56% .2 302)` |
  | Moss | `oklch(55% .14 128)` | `oklch(55% .14 128)` |
  | Forest | `oklch(41% .11 148)` | `oklch(44% .12 150)` |

  These six pass `node build/hues.mjs`, which is rule 15. They differ in lightness as well as hue, because
  hue alone does not survive colour blindness: an earlier blue and violet were one colour to some people. There
  is no plain blue, because the accent is one. A slate was tried and is too near plum for colour-blind eyes, and a
  brown is too near the ink of "at risk".
- **Board colours as dots.** The values above are made to sit behind white text, so a small dot of one is
  under 3:1 on a dark surface. There, mix 30% white into it (3.8:1 or better). The picked day in a phone's
  month is the other way round: dark in the light theme, white in the dark one.
- **Dates and times are the app's own.** `time-field.tsx` is the field `cal-block` draws: typed into, or opened on a
  list of quarter hours, with the length beside each end time, and 24:00 as an end. `date-field.tsx` opens the app's month.
  No calendar screen uses the browser's (`look-rules.test.ts`).
- **Short blocks on a phone.** A 15 minute block is 22px tall at 88px an hour. Its touch area reaches 44px up and 44px
  down, but only over empty time: it lies under every block, so a tap on any part of a block that can be seen opens that
  block. One with others right above and right below it has only its own 22px; the phone's Agenda lists it in a full row.

## What the mock-ups do not draw

Settled while it was built, on real days.

- **The phone's top.** The app's own 48px bar stands down while the calendar is in front, and for no other tab. The strip of
  tabs stays when other tabs are open, as it is the way to them. To keep rule 1 under it, the day's name is smaller and Due has
  one row, then its count: the hours start at 198px with the strip and at 196px without. What the bar offered is still there.
  Back to the chats is Chat in the bar at the foot, and New chat and Search are at the end of the view's menu. The bar's
  Chat or CLI switch and Open beside say nothing about a calendar, and are with the chats. The phone's own back is as it was.
- **All-day events** share the Any time row, outlined, under the same limit of one. When the row holds nothing else it is
  called All day.
- **A day off's name** takes the place of the word Off in the day's head where all of it fits, and is always in its spoken name
  and its tooltip. It is also said by the date in the row of days and in both months, and on a phone under the day while it
  fits, over the lists of Agenda and Month, and in the view's menu. Off opens the Days off it is from.
- **The sidebar and the scheduler.** Nothing while all is well. A row at the foot when it has moved something, is at work, or
  needs somebody: a run that failed, Google access that has expired or a sync that fails, a problem in the calendar's config
  file, or a price that is not known.
- **What does not fit whole is left out.** A time in a narrow card is there or it is not, and never "11:30–1…": the part goes
  first, then the time. Spare time in a day's head goes the same way. A phone's hours have a wider margin than the desktop's, so
  that "Any time" stays clear of the edge of the screen.
- **Two at once in a narrow column** (under about 124px, as with the lists open beside a week) are laid a step over one another
  like four or more, as half of it would break every word.
- **Editors.** One that somebody has changed, by typing or by choosing, stays open whatever happens behind it: a press
  elsewhere, a scroll, other days, another view. Only Escape, its ×, Cancel, or answering Leave close it. Leaving the Calendar
  page (a link, the rail, back) with one that has been changed asks "Leave the calendar?", and Stay, the first answer, leaves
  everything as it was; an unchanged one asks nothing, and closing or reloading the tab is the browser's own question. One nobody
  has changed goes with what it was opened from. There is never a second, in the tab or in the sidebar: one that has been changed
  keeps the focus and nothing opens over it, and one that has not gives way. Its buttons stay in view however short the window is.
- **Four or more at once** are dealt at shorter steps, as far as they fit, and the one under the pointer or the focus comes to
  the front. The keyboard goes through a day in the order of its times, with blocked time among the rest.
- **Forest on a dark surface** was looked at as well as measured: as a block it stands clear of the ground (2.4:1,
  where indigo is 2.1:1), and as a dot it is lifted like the others, to 4.8:1. Its dot and the green's are the nearest of any two
  (6.9 apart), so the list under a phone's month names each board.

- **The Agenda** (`agenda/`, option A of the three drawn for it; the operator chose it) is one list from today on, a day at a time, with
  what is overdue first, in red and only there. A row has its time (or Due, Any time, All day), its mark, its title (which wraps, rule 8),
  its board and how long it takes. A day's date is a number in a box on a wide pane, which stays in view as the day goes by, and a line
  over its rows on a phone; both are `position: sticky`, with nothing for a script to do. What is going on shows the time in ink (rule 5)
  and how long is left. Empty days, a day off and what happens every day are one quiet line each, and nothing is drawn for what is not
  there (rule 10). Place is the Unscheduled list's own button. Every row has a time column and a mark column of one width, the mark centred in
  its column, so the titles start at one x whatever the mark and whatever the time says, and the time it is is a pill that fits its column.
  Only Overdue widens its time column, for every row, when a date has a year. "Earlier today" and "Every day" start at the left edge of the
  time column. On a wide pane the board or the detail is on the title's line and wraps under it only when there is no room; on a phone and
  in a narrow pane it is always the second line.

## Checks

What shipped is held to the rules by `look-rules.test.ts` (2, 5, 6, 7, 14, 15, 16, from the sources) and by
`e2e/ui-capture/calendar-look/measure.mjs` (1 to 5 and 7 to 16, in the page). The `look-*` screens of `scripts/capture-ui.sh` draw
the app over the same fortnight as these mock-ups, so that the two can be laid side by side.

`node build/check.mjs calendar-boards` and `calendar-daylight` render all 24 screens in both themes:
no errors, no page scroll, no contrast failure. The checker used to skip text on a gradient. It now
measures the pixels under it, because Daylight's hours sit on one.
