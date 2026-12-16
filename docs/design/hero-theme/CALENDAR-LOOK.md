# The calendar's look: two directions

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
| Work | Solid, in its board's colour | A plain card; only the one you are in is in the accent |
| Meetings | Outlined | Dark |
| Sidebar | A week to step through, then the day | The day, from top to bottom |
| Month | Coloured lines | A strip of the day's shape in each cell, then plain lines |
| At 1440 wide, with the sidebar | 7 days | 7 days, the later ones narrower |
| Costs | A colour for each board | A wider first column, and new ground tokens |

**Take Boards.** A person has one calendar that holds shared and personal work together, and colour is
the only thing that tells them apart at a glance in all four places: week, month, sidebar and phone.
Daylight is the calmer screen for the day you are in, but it makes next week and the month harder to
read, and it says nothing about whose work a block is.

Daylight's night ground can be laid under Boards later without changing anything else. Its wide first
column cannot: it would have to be chosen now.

## Rules

A calendar change that breaks one of these goes back. Each can be checked on a screenshot or in the page.

| # | Rule | How to check | Shipped |
|---|---|---|---|
| 1 | The calendar comes first. The hours start within 200px of the top of the window at 1440 by 900, in the tab and in the sidebar. On a phone, the same 200px. That is with two rows of dated items, which is the most there ever are | Measure the top of the scrolling hours | About 620px |
| 2 | One ground. The grid sits on `--surface` and runs to the edges of the pane | No background or radius on anything that holds the grid | Grey well, 16px radius |
| 3 | No bands. Nothing full-width and tinted stands above the grid. Scheduler status is one 32px text button that opens the rest | Look for a tinted row | Two |
| 4 | Say it once. A deadline that will be missed is red on the deadline. Its work carries the icon and no red | Count the red things for one deadline | One for the deadline and one for every block |
| 5 | Red means late. Delete aside, nothing else is red. The time now is drawn in ink | Search for `--danger` | Now line is red |
| 6 | Fill says what a thing is. In Boards: solid is work, outline is an event, flat grey is Unavailable, hatching is blocked time, dashes are a repeat that is not a Todo yet. Hours outside the working day are shaded, never hatched | One look for each kind | Hatching is also days off |
| 7 | A coloured block has no border. Daylight's plain card has a hairline, because it is white on white | Computed style | Every block has one |
| 8 | The title wins. It wraps before it is cut, and takes the line the time would have had. Two things at once share the column and wrap | An hour-tall block at 120px or wider shows all of a four-word title | "Writ…", "Chas…" |
| 9 | An icon on a block says done, will miss, pinned or repeats. Nothing has an icon for its type | Count icons | One on every block |
| 10 | Nothing to say, nothing drawn. No "No deadlines today", no empty load bar. Spare time shows on a narrow day only when it is under an hour, or over | An empty day is empty | A card that says there are none |
| 11 | One filled button on a screen, and it is Add. An open form has one more, Save | Count accent fills that are buttons | Add is grey, like everything beside it |
| 12 | The line for now never crosses a title | A block that began ten minutes ago | It crosses |
| 13 | The frame is drawn at once: date, hours and the line for now need no data. Counts and blocks appear in their places, and nothing moves. When the Due rows arrive above the hours, the hours scroll by the height of the rows, so each stays where it was | No "Loading". 12:00 is at the same height in `cal-load` and `cal-side` | "Loading calendar" |
| 14 | No text is under 11px, and a time is never larger or heavier than its title | Computed style | 10px in the date picker |

The rest is as everywhere: AA contrast, 44px touch targets on a phone, no blur.

## What each screen settles

| Screen | Shows |
|---|---|
| `cal-week` | One Week view. It opens just before the first thing of the day, and all 24 hours scroll |
| `cal-late` | The same week in the evening, to midnight |
| `cal-wide` | More days on a wide screen: as many as fit at about 132px, from 7 to 14. Daylight fits the same number by making later days narrower |
| `cal-month` | Month. A thing that happens every day is left out, a Todo in several blocks is one line, and only events show a time, because work can move |
| `cal-create` | A drag on empty hours, and the menu beside it. One list feeds this menu and Add; Add has Repeating Todo as well |
| `cal-form` | A fixed event, made next to its slot and not in a dialog over a dark page, with the app's date picker |
| `cal-block` | Blocked time selected, with its note, Delete, and the time list |
| `cal-status` | What the scheduler did, Undo, Re-plan from now, and Google's state, behind one quiet button |
| `cal-lists` | At risk, Unscheduled and Repeating opened from the tab, with nothing repeating yet |
| `cal-side` | The sidebar. View all is at the top, in the style of the other sidebars' buttons. What is due that day is above its hours. The three lists are quiet rows at the foot. The day's name opens the app's date picker |
| `cal-side-late`, `cal-side-none` | The same on a day with a deadline that will be missed, and on a day with nothing due |
| `cal-load` | The sidebar the moment it opens |
| `cal-drag` | View all dragged to a place in the tabs |
| `cal-planned`, `cal-unplanned` | Planned on a Todo and on its card, kept apart from Start after and Due, and the reason when it is not scheduled |
| `m-day`, `m-month`, `m-create` | The phone. The same grid as the desktop, the lists in one row above the tab bar, and Add |
| `m-due`, `m-day-late`, `m-day-none` | The list that a tap on Due opens, a day with a deadline that will be missed, and a day with nothing due |

## What is due that day

The tab, the sidebar and the phone show it the same way: a row marked Due between the date and the hours.

- **Order.** Deadlines that will be missed, then the others by time, then what can happen at any time that day.
- **Two rows at most,** then "1 more" ("+1" in a narrow column of the week). In the tab and the sidebar the
  count opens the rest in place. On a phone the two rows are one target, at least 44px tall, and a tap
  opens the whole list (`m-due`).
- **Quiet.** Plain text and a flag. Only a deadline that will be missed is red, and it says so in words
  wherever there is room for its time.
- **Nothing due, nothing drawn.** The hours move up into the space.
- **Other days.** A dot under a date says something is due then, and a red dot that it will be missed.

## For whoever builds it

- **Board colours.** Boards store no colour today. Give the personal board violet and the others a hue
  each in the order they were made, so that adding a board never recolours another. After six they
  repeat. Choosing a colour by hand can come later. There is no red, orange or yellow among them, because
  those mean late and at risk.

  | Token | Light | Dark |
  |---|---|---|
  | Blue | `oklch(52% .17 255)` | `oklch(50% .155 255)` |
  | Teal | `oklch(50% .095 190)` | `oklch(47% .085 190)` |
  | Magenta | `oklch(52% .18 350)` | `oklch(50% .16 350)` |
  | Violet | `oklch(51% .19 293)` | `oklch(50% .17 293)` |

  Four are drawn and measured: white text on each clears 4.5:1. The last two (a green near 150 and an
  indigo near 275) still have to be picked and measured when it is built.
- **Board colours as dots.** The values above are made to sit behind white text, so a small dot of one is
  under 3:1 on a dark surface. There, mix 30% white into it (5.2:1 or better). The picked day in a phone's
  month is the other way round: dark in the light theme, white in the dark one.
- **The date picker needs a time field too.** `date-picker-content.tsx` draws its own month but still uses
  the browser's `<input type="time">`. `cal-block` draws the replacement: a field that opens a list of
  quarter hours, with the length beside each end time.
- **Short blocks on a phone.** A 15 minute block is 22px tall at 88px an hour. Its touch area reaches up
  to 44px. Where another block ends right above it, the two areas overlap and the later one wins.
- **`AGENTS.md` section 7 is out of date.** It describes glass stylesheets that have been removed. These
  mock-ups follow what ships: HeroUI's default theme with the changes in `globals.css`, and no blur.

## Checks

`node build/check.mjs calendar-boards` and `calendar-daylight` render all 22 screens in both themes:
no errors, no page scroll, no contrast failure. The checker used to skip text on a gradient. It now
measures the pixels under it, because Daylight's hours sit on one.
