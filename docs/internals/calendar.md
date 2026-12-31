# Calendar and Google Calendar

Contributor notes. For how to use this, see [Calendar](../calendar.md).

The calendar plans your Todos into your week. It works around your busy time, warns you when a deadline is at risk, and
plans again when something changes. Connecting Google Calendar lets your meetings keep work out of their time, and shows
your work blocks in Google beside them.

![The calendar's week view, with work blocks, a fixed time, busy time and a deadline that will be missed](../../assets/screenshots/calendar-week-light.webp)

- [Turn it on](#turn-it-on)
- [Plan your week](#plan-your-week)
- [The views](#the-views)
- [Deadlines](#deadlines)
- [Repeating Todos](#repeating-todos)
- [Block out time](#block-out-time)
- [Notifications](#notifications)
- [The scheduler](#the-scheduler)
- [See and undo changes](#see-and-undo-changes)
- [Agents and your calendar](#agents-and-your-calendar)
- [Settings](#settings)
- [Costs and limits](#costs-and-limits)
- [Google Calendar](#google-calendar)
- [Board members](#board-members)
- [Privacy](#privacy)
- [Backups](#backups-contain-your-google-access)

## Turn it on

Open **Calendar** and press **Turn on calendar**. Each person turns on their own, and no agent can do it for
them. Until somebody does, nothing is placed and no AI model is used.

A new calendar takes the instance's time zone, which is the host's unless `config.yaml` names another, so set that first:

```yaml
calendar:
  timeZone: Europe/London
```

The first calendar turned on, a board member's included, also starts the hourly [scheduler](#the-scheduler). Its runs use
your AI account, within the [limits](#costs-and-limits).

A new calendar has two schedules, which say when work may be placed:

| Schedule | Hours |
|---|---|
| **Work hours** (the default) | Monday to Friday, 09:00 to 17:30 |
| **Any time** | every day, 07:00 to 22:00 |

Change them, add another schedule or choose the default under **Working time** in [the settings](#settings). To work
different hours on one day only, see [Change one day](#change-one-day).

### Turn it off for the whole instance

```yaml
calendar:
  enabled: false
```

**Calendar** then goes from the app for everyone, and nothing is placed, planned or synced. What is already on a calendar
is kept for when you turn it back on.

## Plan your week

### What you see

**The colour says which board the work is from, and the fill says what it is.** Work is solid, in its board's colour. Personal
work also has a folded corner. An event, from Google or a Fixed event, is outlined. Unavailable is flat grey, Block time is
hatched, and a repeat that is not a Todo yet is dashed. Work that is done is pale. Hours outside your working day are shaded.

Your personal board is violet. The others take a colour each in the order they were made, so a new board never changes the
colour of another; after the fifth the colours repeat. Nobody has to choose one. Select a block to see its board, or open the
lists in the tab for a key to all of them.

An icon on a block says one of four things: it is done, its deadline will be missed or is at risk, it is pinned, or it repeats.
A block that a meeting landed on is kept beside the meeting with the at-risk icon.

**Due** and **Any time**, over the hours, hold what has no place on them. Due is for deadlines: those that will be missed, in red,
then the others by time. Any time is for repeats with no set time, and for events that last all day. A day shows two deadlines
and one other thing, then a count; select the count to see the rest. On a phone, tap the rows for the whole list; with other
tabs open it shows one deadline before the count. Beside a date, a
flag says something is due then and a red triangle that it will be missed.

**The scheduler** is one button in the tab's toolbar, such as **Up to date** or **3 moved**. Behind it are what moved and why,
**Undo**, **Re-plan from now**, **Run now**, the history, when Google last synced, and a day that is over its capacity. On a phone it
is the line under the day's name. In the sidebar it is a row at the foot, there only when something moved or it needs you.

**The sidebar** has **View all** at the top, which opens the calendar's tab. Drag it to put the tab where you want it, among the
tabs or beside a pane. Under it are the day's name, which opens a month to choose another, the view, a week to step through, the day, and
the lists: **At risk**, **Unscheduled** and **Repeating**. The view is a menu: **Day**, **Agenda** or **Month**. Agenda is the list
the tab has, from today on, and Month is a small month with the list of the day you pick. The sidebar opens in the view you picked last,
in that browser. Its view and its day are its own: changing them does not move the tab, and the tab does not move them. There is no
Week, since seven columns do not fit; the row of days in Day is the week. In the tab the same lists open beside the grid, from the button next to the
scheduler's.

### The views

The tab has four views: **Day**, **Week**, **Month** and **Agenda**. **Today** goes back to now, and **Previous** and **Next** step a day,
seven days or a month (seven days in Agenda). Select a day's name to open the day.

- **The hours run from 00:00 to 24:00** in the tab, the sidebar and a phone's day. They scroll in an area of their own, under
  the day names, **Due** and **Any time**, which stay where they are. The grid opens with the time now a third of the way
  down when today is shown, and otherwise half an hour before the first of the working hours and the first thing on the
  days shown. After that nothing moves it: not new data and not stepping to another week. **Show in calendar** on a Todo
  still brings its block into view. When the rows over the hours come or go, the hours stay where they are on the screen.
- **Week starts today** and shows as many days as fit at about 132 pixels, from 7 to 14, by the width of the pane it is in
  and not of the window. Every day is shown, a weekend as much as a weekday, since a day you cannot see is one you cannot put
  anything on. Earlier releases also had a 7-day view; it is now Week.
- **Month** is a grid of the whole weeks that hold the month, Monday first, up to 42 days. In a day: up to two deadlines (the
  ones that will be missed before the others), then work and events in order, as many as the height has room for. Only an
  event shows a time, since work can move. A Todo in several blocks is one line a day, and what happens every day, a repeat or
  an event of every working day, is left out. A day off is named beside its date. What does not fit is **N more**, beside the
  date too. Select the day to open it. A private item is **Busy** here as everywhere.
- **Agenda** is one list from today on, a day at a time. **Overdue** comes first, in red: every open Todo whose deadline has passed,
  oldest first, each saying when it is next planned, or offering **Place** (or **Add estimate**, where it has none to place by), or saying
  who has it when an AI employee does. A must-do repeat with Todos overdue is one row. Five rows show, then **N more**. Under each day:
  all-day events, what is due (a Todo with no time planned says so and has **Place**), what can happen at any time, then the hours.
  What is going on shows the time it is and how long is left, and what has ended today is one line that counts it and opens in place.
  What happens every day is in full today and one quiet line after: "Every day: 07:30 Morning walk, ...". Empty days are one line, three
  or more in a row one line with the range, and a day off has its own line and its name. It says where work stops being planned. **Today**
  goes back to the top; **Next** and **Previous** move seven days, and Previous stops at today. Select a day's name to open that day. It
  reads the calendar from today to about six months ahead as you scroll, and says where it stops. Days before today are in the other views.
- **On a phone** the day is the same grid at a larger size, under a row of seven days. Swipe the hours to step a day, or the row
  of days to step a week. **Agenda** takes the place Week had: the same list as the tab's. **Month** is a small month with a dot for each thing on a day, in its
  board's colour, and the picked day's list under it; swipe the month to step it. The button that names the view also has **Go to
  today**, the week or month before and after, **No tasks** for the day, whose calendar is shown, **New chat** and **Search**.
  Other open tabs stay in their row at the top. **+** offers the next half hour; press **Change** for another time.
- **To mark something done on a phone**, swipe its row left or right and let go once what shows behind it turns green. It is the
  same **Mark done** as on the selected block, and the notice that follows has **Undo**. It works on a block that is not done, and on
  an event that was made a Todo, in the Agenda and Month's day list. Nothing on the day's grid is swiped done: a swipe there steps
  the day.

### Put a Todo on the calendar

1. Open the Todo and find **Schedule** in its properties.
2. Set an **Estimate**.
3. Press **Add to calendar**, or turn on **Auto-schedule**.

Straight away the Todo has one or more **work blocks** in the earliest free time that suits it. Without an
estimate it gets 30 minutes, marked **Default**, and is listed as needing one.

A Todo goes on the calendar of the person it is assigned to. With no person, it goes on the operator's.

**Planned.** The Todo's page has a **Planned** line, apart from its Start after and Due dates, which limit the plan and are not
the plan. It gives the Todo's blocks that have not ended in the calendar's own time zone ("Wed 16 Dec, 09:00 to 09:30"): the
next one, and how many follow, which you can open to see all of them. A Todo at a fixed time says so, and where to change
it. A Todo with no block says **Not scheduled** and why: Auto-schedule is off, its sprint hasn't started, there is no free time
before the plan ends, it is due after the plan ends, its schedule has no hours, no single slot is long enough, it needs an
estimate, or the calendar is off. The line follows the calendar while the page is open. Its board card shows the next block
too. Anyone who may read the Todo but not the calendar it is on is told only what is about the Todo itself (Auto-schedule is
off, its sprint hasn't started, it needs an estimate), and nothing of the owner's time.

Turning **Auto-schedule** off stops the planning, and takes away at once the Todo's blocks that have not started and are not
pinned, in the same change: one **Undo** puts back the setting and the blocks. A pinned block, a fixed time, and a block that is
under way or over stay. **Remove from calendar** on the Planned line goes further: it takes every block that has not started,
pinned ones too, and turns Auto-schedule off, as one change one **Undo** puts back. **Schedule it** turns Auto-schedule on
again. If the time of a block has been taken or has gone by the time you Undo, an unpinned block is left out (the calendar plans it new time) and the rest go back; a pinned block whose time has gone is left out, and one whose time is taken refuses the Undo and says why. A Todo at a fixed time has no Remove: change or clear its fixed time instead. A block that a meeting, Unavailable time or one of your Days off
lands on while Auto-schedule is off is kept, and listed under **At risk** as overlapping time that is taken. Upgrading removes no block.

**Sprints.** A Todo in a sprint that has not started is given no time until the sprint starts, and its blocks are taken
off. It is listed as not placed, with the reason **Its sprint hasn't started**, and is not counted as at risk. A sub-Todo
follows the sprint of its top-level Todo. Starting the sprint places its work at once. A Todo with no sprint is planned as
always, and so is one in the running sprint. Pinned blocks and fixed times are kept whatever the sprint. Work that was
carried to the next sprint when one closed keeps the blocks it already has, and gets no more until that sprint starts.

| Field | What it does |
|---|---|
| Start date | No work is placed before it. One without a time begins at midnight in the calendar's time zone |
| Estimate | How long the Todo takes. `~` means nobody has confirmed the guess |
| Progress | Time already done. Only the rest is planned |
| Min chunk | The shortest piece the work is cut into (30 minutes by default; the last piece may be shorter). **Don't split it** keeps it in one block |
| Daily cap | The most time it gets in one day |
| Hours | Which hours it may use |
| Deadline | Soft or hard; see [Deadlines](#deadlines) |
| Fixed time | An exact date, start and length |
| Preferred time | A time of day to aim at, and how far it may move: see [Give a Todo a preferred time](#give-a-todo-a-preferred-time) |

When there is not room for everything, time goes first to hard deadlines at risk, then to the soonest deadline, then to
the highest priority, then to the oldest Todo. Work is planned up to 14 days ahead.

### Give a Todo a fixed time

Choose **Fixed time**, then a date, a start and a length, in steps of 5 minutes. The block stays exactly there, and other
work is planned around it. To move it, change the fixed time on the Todo.

### Give a Todo a preferred time

For a time that is a wish and not a booking, such as walking the dog around lunchtime, choose **Preferred time** under
Schedule, then a time of day and how far it may move: **30 minutes**, **1 hour** (the default), **2 hours** or **Any time that
day**. The Todo says it: "Preferred time: around 12:30, give or take 1 hour".

- The calendar puts the block on its day as close to that time as it can, earlier or later, whichever is nearer, and the earlier
  on a tie. With no room within how far it may move, it takes the nearest free time that day, and the Todo says so and why:
  "No room around 12:30 on Wed; placed at 15:00". With no free time that day at all, the work goes on to the next day that has
  some, aimed at the same time, under the usual rules (deadline, planning horizon).
- A pinned block, a fixed time, Unavailable time and Days off always win: the block goes around them.
- The block is not pinned. A re-plan, or any repair that finds room nearer the time, may move it, and a block you place or pin
  yourself stays where you put it. A block that fits the time is drawn with "around 12:30" where its card has room.
- A Todo has a preferred time **or** a fixed time, not both. Setting one clears the other, and the editor says so. Undo puts
  back what was there.
- It matters for a Todo the calendar places, so with Auto-schedule off it waits until it is on. A Todo with no preferred time is
  planned exactly as before.
- On a [repeating Todo](#make-one), choose **Preferred time** the same way: every Todo it makes gets that time.
  A change to a repeat applies to the Todos made from then on, as for any other change.

### Change the plan by hand

On a computer, drag a block to move it, or drag its lower edge to change its length. Drag a Todo from **Unscheduled** onto
a day to place it. On a phone, tap the block and use **Move to**, or tap **Place** beside an unscheduled Todo.

**Click or drag on empty time** to make something there. A click is 30 minutes from the quarter hour under the pointer (the
last is 23:30 to 24:00); a drag, up or down, is its own length in 15 minute steps and stays in its day. The slot is drawn, and
a menu opens beside it headed with the day and times. It offers the same things as **+**, except **Repeating Todo**: **Todo**,
**Fixed event**, **Block time**, **Unavailable** and **Days off**, each opened beside the slot with that time filled in (**Days
off** takes the day). Held at the top or the bottom of the hours, a drag scrolls them. **Todo** opens the new-Todo form, and saving it gives the Todo a pinned block at the slot, as dragging one from
Unscheduled does, with the slot's length as a suggested estimate. If the block is refused (it is on somebody else's calendar,
or in the past) the Todo is kept, and the calendar says why. **Escape**, or a click outside the menu, drops the slot and
makes nothing. Pressing on a block never starts one.

By keyboard, the grid's empty time is one tab stop. **Up** and **Down** move the slot by 15 minutes, **Shift** with them changes
its length, **Left** and **Right** change the day, and **Enter** opens the menu. The slot's day and times are read out, and
focus comes back to it when the menu or the editor closes. On a phone, a tap opens the menu as a bottom sheet; there is no
drag to create, so scrolling is never caught.

An editor you have changed stays open until you close it with **Escape**, its **×** or **Cancel**, whatever you do behind it: other days, another week or view. Leaving the Calendar page with one (a link, the rail, back) asks **Leave the calendar?**: **Stay** keeps everything as you typed it, **Leave** drops it. An editor you have not changed asks nothing. Reloading or closing the browser tab brings up the browser's own question. What you typed is not kept across pages, so coming back finds the editor closed.

A block you place or move is **pinned**: nothing moves it until you choose **Unpin**.

Select a block for the rest:

- **Why here** says why it is at that time.
- **Mark done** counts its whole length as progress. Before its end, it also [frees the time it has left](#finish-early). When the Todo sets its own minimum chunk, a chunk-sized button such as **Mark 20m done** counts one chunk of it; with no chunk set of its own, or a Todo kept in one block, there is no part to mark.
- **Pin here** keeps it where it is.
- **Open Todo** opens the Todo.

A block that has passed without being marked done does not count as progress. The work is planned again by itself.

### Finish early

Mark a block done, or close its Todo, before the block's end and the work after it moves up at once, starting now:

- The block ends now, to the next 5 minutes, so it still shows when the work was done. All of its length counts as progress.
- A block marked done before it has begun leaves the calendar, since it was worked on at no time the calendar knows of. Its
  progress stays on the Todo.
- The next work that may move takes the time, then the work after that, so the day closes up. It moves inside the freeze window too.
- Pinned blocks, fixed times, events, Unavailable time, working hours, start dates, buffers, breaks and daily caps are kept, and so is
  work aimed at a [preferred time](#give-a-todo-a-preferred-time). A block may be cut to fit, by its Todo's own smallest block.
- A gap that was free before stays free: only time that has just opened is filled. **Re-plan from now** closes every gap.
- **Undo** in the notice puts back the block, its progress and the work that moved up. If the next work has begun by then, the progress
  goes back and the rest of the work is planned again. Opening a closed Todo again puts the plan back the same way.

### When something changes

The calendar plans again by itself within about a second of any change to it, made in the app or by an agent: an event, Unavailable
time, Block time, a day off, a day's hours, or an auto-scheduled Todo added, changed or removed. Work moves out of time that is taken,
and later work moves up into time that is freed, as above. This costs nothing and waits for no AI run. The
[scheduler](#the-scheduler) may look at the plan afterwards. A change made in Google comes with the next
[sync](#what-is-read-and-written), at most about two minutes later.

Three things leave the time they free open, since they choose where work goes: a scheduler run, **Move lowest-priority work** and
**Undo**. An Undo puts back only what the calendar moved for that one change. If that work has moved again since, it stays where it is
now, and time an undone event gives up is filled as if you had deleted the event.

### Catch up after a bad day

Press the scheduler's button, then **Re-plan from now**; a block's own menu has it too. Unfinished blocks from before now are let go, except
pinned ones and fixed times, and the work is placed again from now on. What you marked done is kept. This also asks for
a [scheduler run](#the-scheduler).

### Lighten a full day

Each day in the tab says how much time is left in it, or how far its work runs over, such as **15m over**. When a day is over
capacity, **Move lowest-priority work**, behind the scheduler's button, moves what can wait to later days, as long as it still meets its deadline.

## Deadlines

A Todo's due date is its deadline. It shows at the top of its day. Without a time of day, it means the end of that day.
A day with many shows two, the ones that will be missed first. The rest are behind a count, such as **3 more**.

Deadlines of Todos that have an estimate, a block or a fixed time are checked after every change, and every five minutes:

| State | Meaning |
|---|---|
| On track | The work fits, with time to spare |
| At risk | The work fits, but ends less than one working day before a soft deadline, or two before a hard one |
| Will miss | Some of the work does not fit before the deadline |
| Missed | The deadline has passed and the Todo is still open |

The state says whether the work can still fit. When time frees up, a block that was placed after its deadline moves up to
the earliest free time by itself, and its Todo is **On track** again. A block that you pinned, one that has begun, one
inside the freeze window and one that ends before the deadline stay where they are, unless
[time before them has just opened](#finish-early).

**Soft or hard.** Work for a **soft** deadline stays inside its schedule and may end late. Work for a **hard** deadline
may use buffers and any free hour before the deadline, evenings and nights included. It never goes over busy time, time
off or pinned blocks.

### When a deadline is at risk

The Todo, its blocks and the **At risk** list all say so. Select it to see how much time it needs, how much is free, and
the quick fixes that would help:

- move the deadline
- make the deadline hard
- shorten the estimate
- free an unavailable block or a Block time, or unpin another block
- raise the priority

Each fix says where it would leave the deadline. Choosing one applies it and plans the calendar again.

![Why a deadline will be missed, and the quick fixes](../../assets/docs/calendar-deadlines-quick-fixes.png)

For the operator's own calendar, these Todos are also under **Attention** on the Todos page, and the operator gets a
message when one becomes at risk or will miss. A [skippable repeating Todo](#when-one-is-missed) sends none. It goes to the channel set under `notifications` in `config.yaml`, and
`notifications.events.calendar: false` stops it.

The **At risk** list also holds work that found no time, Todos that need an estimate, blocks that overlap something, and
[repeating Todos with no room for more](#when-one-is-missed).

## Repeating Todos

A repeating Todo makes an ordinary Todo each time it is due, and the calendar plans it like any other. The page of one it made
says once, under Schedule, that it repeats ("Repeats every day at 09:00"), and opens the repeating Todo. Its title bar names the
repeat too, between the board (and the parent, if it is a [sub-Todo of one](#make-each-one-a-sub-todo-of-a-todo)) and the
Todo's own number: "Personal › Walk the dog" then the number. Select the repeat's name to open it. A reader who may not
see the repeating Todo is told nothing of it.

### Make one

1. Press **+**, then **Repeating Todo**.
2. Give it a title, a description if it needs one, and under **Details** a board.
3. Under **Repeat**, set how often: every so many days, weeks or months, on the weekdays or the day of the month you choose. Choose
   there too what happens [if one is missed](#when-one-is-missed): **Must-do** or **Skippable**.
4. If it has to be at a set time, choose a **Fixed time**. If it only needs to be near one, choose a **Preferred time** and how far
   it may move (see [Give a Todo a preferred time](#give-a-todo-a-preferred-time)). Otherwise the calendar finds the time. A repeat
   has one of the two: saving one clears the other.
5. Press **Save**. It takes a time or a length you typed in a field's list and have not set there. One it cannot use stops the save, which says which it is.

It is laid out as a Todo's page is, with the same properties beside it: **Priority**, **Agent**, and under **Schedule** the
**Estimate**, **Min chunk** (or **Don't split it**), **Daily cap**, **Hours** and **Deadline type** that each Todo it makes is given
([what each one does](#put-a-todo-on-the-calendar)). **Default** is the calendar's own.

Each Todo appears up to 12 hours before its day starts. It is not planned before that day, and **it is due at the end of
the day before the next one**. One that repeats daily is due the same day. One for every Thursday has until the end of
Wednesday, so use a fixed time if it must happen on the Thursday itself.

Your repeating Todos are in the **Repeating** list, at the foot of the calendar's sidebar, beside the grid in its tab and over the
tab bar on a phone. It is always there: with none, it says what a repeating Todo is and has a button, **New repeating Todo**, that
opens the same editor as **+**. While the list loads, or cannot be read, it says so and does not say you have none. Select
one to change it. A change applies to the Todos made from then on, never to ones already there.

### Make each one a sub-Todo of a Todo

A repeating Todo can make each Todo as a **sub-Todo** of one Todo, such as "Weekly report" under "Q1 reporting". Without
this, its Todos are made on the board itself, as they always were.

- In the editor, the last row under **Details** is the same as a Todo's **Parent** row. Choose a Todo, or **None**. With one chosen
  the repeat is on that Todo's board, and **Board** shows it and cannot be changed.
- On the parent's page, **Add a repeating sub-Todo** (the repeat icon beside **+** in **Sub-Todos**) opens the editor with the
  parent filled in. The same section lists each repeating Todo under it once, with its rule, and opens it. The Todos it has made are
  listed there like any other sub-Todos, and each one's page still says that it repeats.
- The parent must be open (not done or cancelled), one you can read and add Todos to, and no deeper than sub-Todos may go (the
  same three levels as any sub-Todo). Saving is refused otherwise, saying why, not when a Todo is made later.
- **If the parent is closed, its owner can no longer read it, or it is moved so deep that it takes no sub-Todos,** the repeat is
  **Paused** ("its parent Todo is closed", and so on, in words), and makes nothing more. Its open Todos close with the parent, as any sub-Todo does. A closed Todo cannot be reopened, so give the
  repeat another parent, or choose **None**, to start it again; it then owes none of the days it was stopped. If you can no
  longer see the parent at all, choosing a board for the repeat takes it off the parent and puts it there.
- **If the parent is moved to another board,** the repeat goes with it: the Todos made from then on are on the new board. The
  ones already made follow the usual rules for moving a Todo's sub-Todos.
- A parent on a private board can only be chosen by someone who can read that board, and the Todos made under it are on it.

### The days to come

Each Todo is made at most 12 hours before its day, so one that repeats daily would show today and perhaps tomorrow, and
nothing after. The calendar therefore also shows the days to come as **previews**, drawn with a dashed edge and called
"Repeating, not a Todo yet":

- A repeat **at a fixed time** is a dashed card at that time, and the time is **kept for it**: other work is not planned
  there, so when its Todo arrives it takes the time and nothing else moves. A pinned block, a fixed time or a meeting
  already there is never moved by a preview. On the days the clocks change it keeps its local time.
- A repeat **with no set time** that takes time of yours (it is not one that only starts an agent) is planned a time for
  each day across the planning horizon: a dashed card at the time the placer chose, with the repeat's name. A repeat with a
  **preferred time** is placed around it, by the same rules as a Todo's; any other has the first free time in its day. The time
  is **held back**, as a fixed time's is: other work is planned around it, and the Todo it becomes takes that time when it is
  made, if it is still free (work due before it that was placed first, or a meeting added meanwhile, may have taken it, and
  the Todo is then placed as any other is). Time that frees up, or is taken, moves a preview just as it moves any block that is
  not pinned, and a **re-plan** plans previews first and the rest of the unpinned work around them. A day with no free time
  (a weekend, a day off, a day beyond the horizon) has no hour to show: it is a dashed line in the **Any time** row of its day,
  never under **Due**. Skipping an occurrence frees its time. An agent sees the time marked "time chosen by the calendar".
- Select one to open its repeat. A preview is not a Todo: it has no number, cannot be dragged and has no **Done**.
- There is none for a day that already has its Todo, one that was skipped, a day after **Ends**, or a repeat that is paused,
  has its board archived or cannot add Todos. A **must-do** shows as many days as its **Stack limit** has room for, and none
  at the limit, since it makes nothing until some are done.
- They are worked out when you look, not stored. They are not sent to Google, to hooks or to notices, and are not in the day's counts of
  Todos or in **Recent changes**. For someone who may not read the repeat's board there is a preview with no title.

An agent reads them as a section of the calendar, **Repeating Todos to come, not Todos yet**.

### Three times a day

A repeat has one time of day. For three times a day, make three repeats: press **Add another time** in the editor, which
saves this repeat and opens a new one with the same settings and a later time, then change the time.

### When one is missed

| | What happens |
|---|---|
| **Must-do** | It stays open, and the next one is made as well. They stack: the list says, for example, **×2 overdue** |
| **Skippable** | It is cancelled as skipped when the next one is due |

A must-do stops making more when its open Todos reach the **Stack limit** (5 unless you change it). It is then in the
**At risk** list as **Stack full**, with how many are waiting. Those are made, oldest first, as you finish or skip the open
ones. Pausing it, or changing when it repeats, its first day or what happens to a missed one, gives up the waiting ones.

A skippable Todo that is in progress, in review or has open sub-Todos is not skipped. It stays, overdue, until that is over.

### Skip one

Select its block and choose **Skip this one**. Its Todo is cancelled, and the next one comes as usual. A Todo with open
sub-Todos cannot be skipped until those are closed.

To bring a skipped one back, open its Todo and reopen it: the operator sets its status back to **To do**, and a board
member presses **Reopen**. The calendar does not skip it again, or make a second one for that day. If an agent was
scheduled to start on it, that was cancelled with the skip and does not come back.

### Pause or end it

Select it in the **Repeating** list:

- **Paused** stops it making or skipping anything. When you resume, the ones missed meanwhile are not made.
- **Ends** is the last day one may start.
- **Delete** ends it now and asks about the Todos still open. **Delete, keep open ones** leaves them as ordinary Todos.
  **Delete and close them** cancels them, apart from any with open sub-Todos or on a board you cannot change, and says how
  many stayed open. A deleted one cannot be brought back: make it again.

A repeating Todo makes nothing while its board is archived, or while you may not add to that board. The list says so. Move
it to another board to start it again. One under a Todo [stops with it](#make-each-one-a-sub-todo-of-a-todo).

### Start an agent on each one

A repeating Todo can **start its agent** on each Todo it makes. It needs an agent to start: the one its Todos are given
to. Each Todo is then armed with the same start-for-later as one you schedule by hand (**Dispatch** with a time), at the
repeat's set time, or as the day begins in your calendar's time zone when it has none. So:

- It takes none of your time. Such a Todo has **no block** and is not auto-scheduled; it is a line on its day in the
  calendar, `starts` in the calendar's reply, and no deadline.
- It is judged again each time a start comes due, not only when you saved it. If the agent has gone, is no longer of that
  personal department, belongs to someone who is no longer an owner, or the Todo is no longer open or no longer one that
  start is allowed to reach, the Todo is made all the same, **nobody is started, and the Todo says why**, once.
- It starts once. A gateway that was off at the time starts it when it comes back if the Todo is still open, and says how late.
  A clock that jumps, and the days the clocks change, start nothing twice and nothing at the wrong hour.
- It starts nobody it has not made a Todo for: a must-do at its **Stack limit** makes no more, so it starts no more; one that
  was skipped, closed or cancelled starts nobody. A must-do that comes back after days off makes every Todo it owes, up to its stack limit, and they all start at once.
- Changing the repeat (its time, its agent or the switch), pausing it or deleting it moves the Todos not yet started with it. A
  Todo already started is left as it is. A start you set by hand on one Todo, one you cancelled, and a start date or agent
  you changed on a Todo are yours, and are not replaced. Switching the start on takes the time of the Todos already made (no fixed
  time, no block, no auto-schedule, as for those made after it), and switching it off gives it back; a block you placed or
  pinned, and a time you set by hand, stay yours.
- **A change starts nobody at that moment.** Saving a repeat (the switch, unpausing, another time or agent) arms only a Todo whose
  start is still to come. One whose time has gone by, or whose day has begun, stays open with no start and says so once on its
  activity; you can press Dispatch. A repeat just created starts the period under way as it is, and a gateway that was off starts
  what it missed when it comes back: neither is a change.
- Its days to come take no hour of yours: the placer keeps none free for them (and none is planned for them, as it is for other
  repeats with no set time), and in the calendar's reply a preview of one has no `start` and `end` but `startsAt`.
- On a **personal board** the agent must be one of that board's own agents, else the repeat is refused when saved
  (`409 personal_board`). An outside agent is never started on a personal board. On the calendar of a board member a repeat
  starts only that member's own agent. A member sets one up on their **own personal board** (`template.assignee` one of their own agents, and
  `template.autoStart`); any other agent, on that board or another, stays refused (`400`, "the operator's to set"), and the operator may not use a member's
  calendar. When it fires, the start is judged as the member's own Start is: it needs their assistants turned on, a model and an engine that can take the turn,
  and room under their limit. If it cannot, the reason is on the Todo, once, and nothing starts.
- If the Todo has been moved to a board its person may not write on, or given to another person's own agent, nothing is started and the Todo says so, without naming the board. A chat that could not delegate to a person's own agent cannot make a repeat that starts it either (`409 personal_employee`).
- It acts for nobody, as every start by a schedule does.

**In the repeat's editor** the switch is **Start them on each one**, with the **Agent** to start beside it (on a personal board, only that board's own agents are offered). Its help says what a change does: it starts nobody at that moment, a Must-do starts every one it missed while the gateway was off, up to its stack limit, and a Skippable one only the current one. A board member is offered the switch, and their own agents, on their personal board; on any other board they see it only to turn it off, since whom it starts there is the operator's to say. An agent can still set it with the calendar's `repeat` tool (`template.autoStart` beside `template.assignee`).

**On the calendar** each start is a line on its day, never a block: in the week, the sidebar and a phone's day it is in the row above the hours, which is called **Starts** while everything in it is a start; in the month and the phone's list it is a line of its day. It says whom it starts and when (`starts Ada at 09:30`, or `as the day begins`) in its name, and a repeat to come, with no Todo yet, says when it will start. A repeat's day with a Todo that starts is that one line, not two.

The **Cron** page lists these repeating Todos beside the cron jobs, each with its next time, and opens each in its own editor. A
person is listed their own calendar's, a private board's repeats only to that board's members, and an agent's session sees only
those of a shared board that its requester opens. A cron job can instead be set to keep no Todo at all for its runs
(`"todo": false`; see the cron reference), but it cannot run as a person's own agent: for that, use a repeating Todo on their
personal board.

### The end of its period is not a deadline

Each Todo is made due at the end of its period, so the Todo says when that period is over. Nobody set that as a deadline,
so it is not listed under **Deadlines**, on any view, and neither the Todo nor its block says "soft, on track". A due date
you change on the Todo yourself is yours, and is listed as any is. A must-do that stacks up, or does not fit, is still
marked, in **At risk**.

### When one is at risk

The [deadline rules](#deadlines) apply, with one difference. The warning before a deadline is left out when it would
cover the whole time a Todo has. A daily one is therefore **On track** wherever it is in its day, and goes straight to
**Will miss** when it does not fit before the end of the day. One with a longer time, such as a weekly one, is warned
about as usual.

A skippable one shows its state like any other but sends no message, because it is skipped when the next one is due. That
holds while the repeating Todo is paused. Delete the repeating Todo and one it left open sends messages again.

## Block out time

Press **+** to block out time, or click an empty stretch of the grid. There are four kinds, each with an optional **note**
that says why. On the grid, Block time is **hatched** with its note inside in small text (the whole note is in the block's
name), a Fixed event is **outlined**, and Unavailable is **flat grey**. A day off says **Off** beside its name, and is shaded and not hatched.

| Kind | What it is |
|---|---|
| **Block time** | One stretch of one day. No repeat and no buffers. It replaces what were called Start early, Start late and Block a time |
| **Unavailable** | Time you cannot work. It can repeat and have its own buffers. It was called a busy block |
| **Days off** | Whole days. It can repeat, such as every Friday. It was called time off |
| **Fixed event** | Something that happens at a set time, such as a standing meeting. It needs a title, may repeat, and keeps the usual buffers |

No work is placed in any of them. A deadline warning may offer to free an Unavailable or a Block time that is in the way,
but never a Fixed event. Press **Todo** in the same menu to make a Todo, or **Repeating Todo** to make a [repeating
one](#repeating-todos). The same list is offered on an empty slot of the grid.

### Block time

Press **+**, then **Block time**, and set the day and the times. It is the way to keep an afternoon free or to start the
day later: there is no other kind for it. Without a title it shows as **Block time**. A change to one counts as a change
to the day for [board hooks](board-hooks.md) (`calendar.time_off_changed`) and for the scheduler, as the one-day changes
it replaces did. A Block time is one button: select it, or press **Enter**, to open its editor, which has **Delete**. With it
selected, **Delete** or **Backspace** deletes it, and **Undo** in [Recent changes](#see-and-undo-changes) brings it back.

### Add unavailable time

Press **+**, then **Unavailable**, and set its time. Without a title it shows as **Busy**. It can repeat every day, week or
month, and have its own buffers. Changing or deleting a repeating block changes every occurrence.

### Fixed events

Press **+**, then **Fixed event**, and give it a title and its time. It may repeat. Work is never placed over it or in its
buffers, and **Free a busy block** never offers to delete one. It is not sent to Google Calendar: Hundredfold reads your
Google events, and does not write these back.

### Take days off

Press **+**, then **Days off**, and choose the first and last day. To have them come back, such as every Friday, choose a **Repeat**; changing a repeating one later, its note for instance, keeps the repeat. Work on those days moves elsewhere within seconds.
Pinned blocks and fixed times stay, and are listed as conflicts for you to settle. To cancel, select **Off** beside
the day's name, or what the days are called where there is room for it, and delete it (on a phone, **Edit days off** in the
view's menu).

### Add a note

Every kind has a **Note** field, for why the time is blocked. Clear it and save to remove it. A note belongs to the block,
and is not the reason you give for a change, which only the record of changes keeps. Agents can write a note too, and
what an agent writes is the block's own, as written; only private words kept before that changed are held apart ([private words](#private-words)).

### Change one day

Open the **…** menu on a day, which comes with the pointer or the keyboard on its name, and choose **Block time** or **No tasks**. **No tasks** applies to that day only and
never adds hours. **Reset to normal hours** removes a change to the day, including the Start later, Stop early and Block a time
changes that were made before these kinds existed. Hours such a change closed are drawn hatched on the grid; select them to
reset that day.

## Notifications

Both are off until you turn them on, under **Notifications** in [the settings](#settings):

- **Before work starts** tells you when a block is about to start. Choose how long before.
- **Today's plan** lists the day's blocks once, when your working day starts.

They go only to you, in the web app: as a browser notification if you allowed those, and otherwise as a notice on the page.
In the mobile app they are also phone notifications, shown with the app in the background or closed; see
[On the phone](#on-the-phone). The operator also gets theirs in the
channel set under `notifications` in `config.yaml`, unless `notifications.events.calendar` is `false`. A board member's
are never sent there.

If the app is closed when a notice is due, you see it on opening the app, as long as the block has not started, or the
working day started less than an hour ago.

### On the phone

In the mobile app the phone shows each notice itself, at its time, with the app in the background or closed, and
tapping it opens the calendar. Nothing is sent to the phone: no push service, no Apple or Google account or key is
involved. Each time the app reads the calendar (when it opens, comes back to the front, or the calendar changes) it asks
the gateway for the notices due in the next two days (`GET /api/calendar/notices/upcoming`, worded as the in-app ones
are), takes back everything it set before, and sets those again. The phone's permission is asked for the first time
the app reads the calendar with a notice turned on, never before; if it is refused the notices stay in the app only, and
the app says so once.

What can be out of date: a block moved, removed or finished while the app is closed, or after the phone loses its
connection, is still shown at the time it had when the app last read the calendar, until the app is next opened. A
notice is also not set for a block the calendar places after the app was last open: it shows in the app when it is
next opened. The phone is told two days ahead at most (the phone holds a limited number). On Android the time is exact
only where the phone lets the app set exact alarms; otherwise it can be a few minutes late, and the phone may delay it
while it is idle. Turning notices off, signing out, unpairing or removing the gateway takes back everything scheduled
(the phone only hears of that when the app is open, so notices turned off from another device are taken back the next time
the app is opened). The same holds when the session ends elsewhere (unpaired from another device, expired, or the account
disabled): the app takes everything back the next time it reads the calendar and is told so (a 401), or shows the sign-in or
pairing screen. A network error or a server fault takes back nothing, since being offline is when these notices matter. While
the app is closed it cannot know, so a session that ends then leaves its notices on the phone for as long as they last: two
days at most, as nothing is set further ahead. A read begun before a sign-out, an unpairing or a switch to another gateway
sets nothing if it answers after it. A notice that has just been shown in the open app is taken off the phone.

What it shows: the same title and body as the in-app notice (a block's start time and Todo title, and its end time, or the
day's plan lines), and nothing else. On Android each notification is marked private on the lock screen: a phone with a
secure lock screen shows that the app has a notification and hides the words until it is unlocked (unless the person has
told the phone to show them). A Todo the person may not read is "Busy", as in the app. iOS shows what the phone's
notification settings allow on the lock screen, not what the app asks.

An older build of the app has no phone notifications and shows them on the page while it is open, as before; a build with
them needs the gateway of this version to hold any, and an older gateway holds none (the app finds nothing coming).

When the operator's channel does not accept a message, it is sent again for as long as it is still of use. If the gateway
restarts meanwhile and the app has already shown the notice, the channel does not get it.

## The scheduler

Two things plan your calendar:

- **Placement** follows fixed rules inside the gateway, with no AI model. It runs within seconds of a change and costs
  nothing. Blocks that still fit stay where they are.
- **A scheduler run** is a short AI session. It guesses missing estimates, puts urgent work first and applies
  [your rules](#your-rules).

**The planner.** Turning a calendar on makes one agent for you, the planner, in your personal department, and names it in your
config file as the agent that runs the scheduler. You can open a chat with it and ask why a block moved: it answers from the
calendar, each block's reason and what the runs recorded, and it cannot open a run's own session (which is yours alone; see
[who can open a run](#privacy)). Through the calendar tool's `changes` it reads what changed lately and one run's record (what it
changed and why, what it was refused, what it decided against), and where the record holds a reason it may not give, because it
names a private board the chat is not on, it says a reason is withheld. It is made as any agent of your own is, so it is listed under your own agents and
can be changed or removed there; removing it sets the file's `employee` to `null` in the same action, and the reply says so. The run
itself stays what it was: the calendar's two tools, the shipped skill and your rules. A calendar that was on before the planner existed
is **not** changed by an upgrade: its settings offer one, and only you ask for it (`POST /api/calendar/planner`). None is made where
several owner accounts still share the operator (say which account is the operator first), or for a board member (who chooses one of their own agents instead, below), and turning the
calendar on works as it did, with `employee: null`. Turning it off and on again makes no second one while the first is named in the
file. It is made on an engine the operator allows (`calendar.runs.allowed`), the instance's default first. Its file records no model, so
it follows the instance's default model and changing that holds no calendar; only where the operator's list of models leaves the
default out does it record one the list names. A run is judged by the model it will really use (the agent's own, else the
engine's configured one), and a model that is not on a list the operator wrote holds the run, with a reason that names the model and
where to change it; it is never swapped for another. Before its name is written to your file the file is checked as a run will check
it: if the planner would give it a problem it did not have, the planner is taken back and you are told why, with the calendar left as it was. The agent itself needs no place in
`calendar.runs.allowed.employees`. A file that names another person's agent, or a file in a personal department that none of
their rows backs, is refused when it is saved and when a run starts.

**A board member's scheduler** has no planner made for it. While an owner has the member's agents on, the member chooses one of their own
agents to run it, under **Scheduler → Agent** in Settings → Calendar (no company agent or anyone else's, whatever
`calendar.runs.allowed.employees` lists). The run is held to the calendar's two tools, uses the agent's engine and model (which the owners ticked
for that member and, where the operator wrote `calendar.runs.allowed.engines` or `.models`, which those list too; both are checked again as each run starts), and counts against the member's monthly limit like their other runs. Never allowed,
turned off, or the agent removed: the scheduler goes on without an agent, as it always did, and the row says why. It runs on the
agent again when their agents are turned back on.

A run cannot break the fixed rules. It only touches auto-scheduled Todos. It never moves pinned blocks, fixed times,
blocks with work marked done, blocks that have started, or blocks starting within the next hour (unless something now
overlaps them). It never changes an estimate you confirmed. The gateway checks each change, refuses those that break a
rule and applies the rest.

### When a run starts

- **After a change**: blocked time, days off, a day's hours, an auto-scheduled Todo, or something new from Google. It waits for
  two quiet minutes, so several changes make one run. Moving or pinning a block does not start one.
- **Every hour**, through the **Calendar scheduler** job on the **Cron** page. The job is switched on when the first person
  turns their calendar on.
- **After Re-plan from now**, or when you press [the round arrow](#see-how-it-stands).

If nothing has changed since the last run, no session starts and nothing is spent.

To leave your calendar out of the hourly run, turn off **Run every hour** in [the settings](#settings). To stop the
hourly run for everyone, switch the job off. Changes still start runs either way.

To stop **every** run of your calendar, turn off **AI runs** in [the settings](#settings) (`runs.enabled: false` in your
file). Nothing then starts a run: not the hourly one, not a change, not a quick fix that asks for one, and not the round
arrow, which says that AI runs are off. Nothing is spent, and no run is recorded. Placement carries on: a new Todo still
gets its block, by your settings. Missing from the file means on. To stop every run for everyone instead, set the
[monthly limit](#costs-and-limits) to `0`; the operator then gets a message that the $0 limit is reached, up to once a
day for each person whose run is skipped.

### See how it stands

The **Scheduler** line above the grid says whether the scheduler is up to date, running, on hold or in trouble, when it
last ran and roughly when it runs next. It is on hold while [your calendar file](#your-calendar-file) has a problem, or the
model runs use has [no known price](#costs-and-limits), and it says which.

The round arrow runs the scheduler now. If no run starts, the line says why: there is nothing new to plan, a limit is
reached, the file has a problem, the model has no known price or a run is already going. When other calendars are using
every run allowed at once, yours starts shortly after one of them finishes.

The clock opens the [calendar's history](#see-and-undo-changes).

## See and undo changes

### Since you last looked

When blocks were added, moved or removed by anything but you, the **Scheduler** line says so. **Review** lists each one
with its reason. **Mark reviewed** clears the list.

### What others changed

Press the clock on the **Scheduler** line, then **Recent changes**. It lists what anyone but you changed on your calendar:
who, when, what it was and is now, and the reason if one was given. It covers agents, other people, the planner, the
scheduler, Google Calendar, and **The calendar** itself, which makes and skips the Todos of repeating ones. Your own
changes are not in it.

**Undo** puts back one change that an agent or another person made to a block, blocked time and its note, days off, a day's hours, a
schedule, a Todo's scheduling, or whether a Google event is ignored or linked to its Todo. A deleted block goes back to
its old time, and work that can move makes way for it. So does a block that was moved by hand: it goes back to where it
was, and if something has taken that time since, it stays where you moved it. If it can't go back there, for example
because the time has passed or is busy now, or if the same thing has changed since, nothing is touched and you are told
why.

The rest has no Undo there. Put it right like this:

| Change | What to do |
|---|---|
| By a scheduler run | [Undo the whole run](#undo-a-run) |
| By the planner | Move or pin the block |
| From Google Calendar | Change it in Google |
| A Todo was made from a Google event | [Unlink the event](#use-one-event), and close the Todo if you don't want it |
| The calendar made a Todo from a repeating one | [Skip it](#skip-one), or [pause or end](#pause-or-end-it) the repeating one |
| A repeating Todo was edited | Edit it again |
| A repeating Todo was deleted | Make it again. The operator can also reopen a Todo that was closed with it |
| One of its Todos was skipped | [Reopen that Todo](#skip-one) |
| Your calendar file was edited | Edit the file |

### What each run did

**Scheduler runs**, in the same place, has each run with what set it off, what it cost, what it changed and why, what it
decided against and what was not applied. Skipped checks are listed too. A run's reasons are hidden from anyone who cannot
read everything the run was shown, or that an earlier run whose reasons it was given was shown, and the app says so.
Access is checked when you read: a board you have lost since, or one made private since, hides the reasons again. A run
from before Hundredfold recorded what it was shown has its reasons hidden from board members, and from everyone else
while a board is private.

### Undo a run

The last applied run can be undone in one step, with **Undo** on the **Scheduler** line or from the run itself. You first
see what goes back and what stays. Blocks and estimates go back to how they were before the run; anything changed since
then is left as it is, and listed. So is a block that can't go back to its old time. A run cannot be undone while another
is going, and earlier runs cannot be undone.

## Agents and your calendar

While the calendar is on, agents have a `calendar` tool. The operator can ask one in a chat, for example: "Keep
Friday afternoon free and move what was there." A board member asks one of [their own agents](#a-board-members-own-agents), once an owner has allowed them, or reaches
their calendar through a remote connector.

**What an agent can do:** read the calendar, set a Todo's scheduling, place, move, pin and remove work blocks, add blocked
time (a Block time, an Unavailable, a Fixed event or Days off), with its note, change one day's hours, skip one Todo of a repeating one, make a Google event a Todo, unlink or ignore
it, start a scheduler run, and re-plan from now. It also makes, changes, pauses and ends repeating Todos ([below](#who-can-find-and-change-these-settings)).

**On a calendar that is not turned on,** an agent can only read it and set a Todo's scheduling, and is told that nothing
will be planned. It cannot turn one on.

**Whose calendar:**

| Calendar | Agents that can use it |
|---|---|
| The operator's | Every agent, except in a scoped department |
| A board member's | The member's own [remote connector](../remote-mcp.md), and agents they [added to their personal board](#your-agents) |

A remote connector uses the calendar of the person it acts for. An agent the gateway started for one Todo,
whether dispatched or handed it by a person, can also set that Todo's own scheduling, whoever's calendar it is on. It
gets nothing else there: not the blocks and not the busy time.

**What an agent cannot skip.** Skipping cancels a Todo, so an agent is refused one that is in review, in progress for
somebody else, or has open sub-Todos. A person can skip any Todo without open sub-Todos.

An estimate from an agent counts as a guess (`~`) until it is confirmed. The agent can confirm it too, and is told to do so
only when you said the estimate is right. A scheduler run no longer changes it then.

What an agent changes is in [Recent changes](#what-others-changed) under its name, and most of it can be undone there.

### Your agents

Your personal board has [agents of its own](private-boards.md#a-persons-own-agents), and none is lent to it any more.

1. Open your personal board in **Todos**.
2. Press the people icon at the top, **Agents on this board**. Under **Your agents** it lists yours, with the planner among them.
3. **Add an agent** takes a name, what it does, and an engine and model. **Change** edits one, and **Remove** takes one away after asking once more; its chats stay (an answer it was writing is kept as the chat's last message, marked "Cut off") and it comes off the Todos it holds in backlog or blocked (one in review, done or cancelled keeps it as its history). One it is working on now has to stop first: while it holds a Todo that is executing, the removal is refused, names the Todo, and nothing is taken off. One whose file was changed outside the app says so, with what the file now says.

Where several owner accounts still share the operator, none can be made yet, and the page says so and links to [which account is the operator](#which-account-is-the-operator). A board member sees none of this.

**Added before** lists the agents that were lent to the board before it had agents of its own. They keep what they could read (the titles of your Google events; a board member's calendar is opened to them as well, and the operator's is open to every agent already), are never started on a Todo from your personal board, and can be removed there.

A Todo on your personal board is given to one of your own agents, and to nobody else: its **Agent** field and the card's **Agent** list offer them alone, and **Dispatch** starts the one it is given to (a Todo with none offers none). A board member can choose only agents that have worked on a board they are on, on boards that lend.

### Your own agents

An owner account can make agents of its own, which read what you read, your calendar and its Google titles included, and
nothing more (`/api/personal-employees`; the [screen for it](#your-agents) is on your personal board). Reading your own board does not stop one from
passing on what it read of yours, in its own words, to a colleague or on a Todo others read, and what it says marks nobody: the
[limits below](#after-an-agent-has-read-something-private) still apply to anything it read on a private board shared with others.
Its instructions tell it not to write what it read into a shared note, a skill, a label or any other place everyone reads; the
gateway does not refuse such a write.

**How much it tells others is bound by its instructions only.** Nothing can tell whether a sentence to a colleague holds
something you would rather keep, what it has said cannot be called back, and the colleague's chat is read by whoever reads that
colleague's chats, every other owner included. **What another owner wrote earlier can still ask it:** a cron job's prompt, a
hook's, the words of a Todo that the board walk or the operator starts, a shared note. Its author is not behind that session, so it
may ask, and only the agent's instructions stop it from answering. Anybody who started, dispatched or woke a session, or wrote
in it, is behind it, and with somebody else behind it a session reaches none of your agents and is messaged by none
([who may reach it](private-boards.md#who-may-reach-it)).

### After an agent has read something private

Google events count as private, and so do Todos on a private board. Once an agent has read either, **the gateway holds
back nothing it writes**. It changes a shared Todo's title, notes, person and priority, comments, makes Todos, and puts titles,
notes and reasons on the calendar exactly as it could before it read. What it writes is what everyone who reads that place
reads, as written. The instructions an agent is given still ask it to keep what it read private; the gateway does not enforce that on
its writes.

What the read does change is who may read the agent. It is marked with the private boards it has read, for the rest of its life
(a remote connector's mark is handed on to what it messages only for [an hour after its last private read](private-boards.md#what-the-gateway-enforces)):

- Its transcript, files and the sockets that stream it are read by those boards' members alone, and it is left out of lists and
  searches for everyone else.
- What it messages, delegates to or spawns carries the marks on, so those sessions are read by the same people.
- A scheduled dispatch starts nothing once the held session (a scheduler run, a member's chat) that armed it could no longer write to the Todo's board. One an ordinary session armed starts as scheduled, whatever it has read since.
- Who may read a Todo, a Google event, a private board or a member's calendar is as it was.

A scheduler run's reasons and summary can name any Todo the run looked at. An agent shown them is marked with the private
boards those Todos are on at the time it reads, including a board made private since the run.

#### Private words

Before this changed, the title or note an agent gave on the operator's calendar after reading something private, or a reason for a change,
was kept apart from the calendar as **private words**. No write makes new ones now: a title, a note or a reason goes on the
blocked time, the day's change and the record of the change as written. Private words made earlier stay, and are read as they
always were:

- A person or agent who can read **every** board they came from sees the words, in the calendar, in Recent changes and
  in the answer to a write. An agent shown them is marked with those boards, as for an event's title.
- Everyone else sees **Busy**, or no note, and nothing says there is more. Google, board hooks and their run history,
  notices, quick fixes, search and the scheduler's runs never have the words.
- Someone who cannot see the words can still move, change or delete the block. The words stay with it until somebody writes
  the title or the note again, which replaces them, or clears the field, which clears them. A title or note sent back
  exactly as it was read changes nothing, and someone who is shown none cannot clear the words by sending none. A Fixed
  event whose title is private still counts as having one, so someone who sees **Busy** can change its time.
- Deleting busy time takes the words out of view at once and holds them with the change, so that the delete can still be
  undone. Undoing it gives them back as private words, whoever undoes it, and the answer to the undo does not carry them.
  They are let go once the delete has been undone.
- If a board they came from stops being private, or is a person's board whose account is gone, nobody is shown them.

Words that come over from another calendar with [Bring over](#bring-over) are kept this way too.

### Hooks

A [board hook](board-hooks.md#calendar-events) can start an agent, run a command or send a message when
the operator's calendar changes: blocked time, days off, a moved or pinned block, a Google sync, or a Todo that becomes at
risk. Nothing a board member does sets one off. When an agent changes a member's calendar, a hook is told only
whose calendar it is, what kind of change it was and how many, never the times, Todos or titles.

A hook does not set itself off. If the agent it started edits one of your repeating Todos, that one's Todos stop setting
off the hook until a person edits the repeating Todo. The **Hooks** page lists runs for calendar changes with the others.

## Settings

The operator's settings are in **Settings → Calendar**. A board member's are in **Calendar settings** in their account menu,
and cover only their own calendar.

| Section | What you set there |
|---|---|
| **Working time** | Your time zone, and the schedules work may use. A member's time zone is in their account menu |
| **Planning** | Default estimate, shortest piece, buffers, breaks, how far ahead to plan, when to warn |
| **Notifications** | [Notices](#notifications) before work starts and for the day's plan |
| **Scheduler** | Whether AI runs happen at all, and whether your calendar is in the hourly run. The **planner**, your own agent that runs it, is named with a link to a chat with it; a calendar that was on before has **Add the planner**, which makes it, and each refusal is said in words (several owners still sharing the operator, a config file that has problems or would hold the runs back, no engine a run can be confined on allowed under `calendar.runs.allowed.engines`). A planner whose file names no model says it follows the default model. The operator also chooses the engine, model, effort and the agent who runs it, from the agents `calendar.runs.allowed.employees` names. A board member chooses one of their own agents, or none, once their owners have their agents on; otherwise the row says their scheduler plans without one, and why |
| **Run limits** | What you have used this month and today, and what each person has cost this month: their runs plus the chats of their own agents (`3 runs, 2 chats, $2.40`), a run counted once (the operator sees everyone's, a member their own). The operator sets the [limits](#costs-and-limits) |
| **Config file** | The whole file, and the place for [your rules](#your-rules) |

Google has its own sections on the same page; see [Google Calendar](#google-calendar).

### Which account is the operator

The **operator's** calendar is shared by every instance owner account. An owner who signs in with an account also has a
calendar under their own name, which is a different place to look for the same person's work, so the app offers a choice
between the two. **Which account is the operator?** names the account that is you, and for it the two become one:

- The Todos assigned to that account, and Todos whose calendar was chosen as that account's, are planned on the operator's
  calendar. The choice between the two is gone from the calendar and the sidebar.
- Its own-name calendar is placed once, which lets go of the work the planner put there, and is then turned off, if
  nothing you typed is on it: busy time, days off, changed days, repeating Todos, blocks you placed by hand, a Google
  connection, a time zone you set, schedules or a calendar file you changed. If something is, the calendar stays on beside
  the operator's, and so does the choice between them, and the setting says what keeps it. Nothing you typed is moved to
  the operator's calendar for you: **Bring over**, beside the setting, does it when you press it (below).
- A block you placed by hand on the own-name calendar stays where it is, through the choice, every later planning and
  choosing nobody, whether or not its Todo is auto-scheduled. The operator's calendar counts its time as work already
  planned, so the same work is not planned a second time, and the Todo is not listed as unscheduled. A block you place
  by hand on the operator's calendar after choosing is a block of that calendar: choosing nobody puts the Todo back on the
  own-name calendar, which lets go of the planner's blocks there, and the work is planned again.
- Nothing is deleted. Choosing nobody puts the Todos back and turns the calendar back on if the choice turned it off.

With one owner account it is the operator's by itself, once. With several, nothing changes until one of them chooses in
**Settings → Calendar**; an owner account chooses its own account, and an agent cannot. If the account that was chosen
stops being an owner, or is deleted, the choice lapses and the page asks again.

Choosing is not confirming. Until the account is **confirmed**, other owner accounts keep both calendars as they were, and
read the operator's. Confirming, after a list of what closes and to whom, makes the operator's calendar, Google events,
scheduler runs, notices and personal board the operator's alone; every other owner account has a calendar and a personal board
of its own, as a board member does, and no longer sees the operator's or a chat that has read it. See [One operator, several
owner accounts](private-boards.md#one-operator-several-owner-accounts).

Nothing turns the operator's calendar on by itself, because a calendar that is on may start runs. So where an account's
own calendar is planning while the operator's is off, the account is not chosen by itself, the page says before you
choose that choosing it turns the operator's calendar on, and until the operator's calendar is on the own-name calendar
stays.

Ending the choice (choosing nobody or another account, a demotion, or deleting the account) puts the Todos back on the
account's own calendar, and turns that calendar back on only if the choice turned it off. If it was off before, it stays
off, and those Todos are planned nowhere until its owner turns it on, which Settings says before you press, and while the
choice reads as lapsed. While an account is the operator's, its own calendar cannot be turned on directly when nothing you
typed is on it: use the operator's. One with something typed on it can be turned off and on again, and the setting and the choice between calendars stay while it is off, so what was typed can be got back to. Turning off always works.

The setting follows an account change at the next planning after it, a restart at the latest, so for a short time after a
change it may read as folded while the own-name calendar is still on and holds nothing. A block that was running when you
chose stays on the calendar that was turned off, and the operator's calendar plans its whole length again, once.

### Bring over

When something you typed keeps the own-name calendar on, **Settings → Calendar → Which account is the operator?** offers
**Bring over** to the chosen account, from the browser it is signed in on, once the choice is confirmed where several owner
accounts share the instance (until then every owner account reads the operator's calendar and personal board, and what you
typed would reach them). It shows first exactly what it will do, and does exactly that:

- Busy time, days off, changed days, working hours you changed or added, blocks you placed by hand or marked done, repeating Todos and a Google
  connection move to the operator's calendar, with their ids. The Google connection moves with its token file if the
  operator's has none; if it has, the operator's stays and the other is disconnected. Scheduler runs never move.
  Working hours nobody changed (the two every calendar starts with) do not move: whatever used them uses the operator's of
  the same name instead. A repeating Todo under a Todo keeps it; if the operator's calendar cannot read that Todo, the repeat
  makes none until it has another parent, or none.
- Every title, note and reason you typed becomes a **private word** under your personal board: you read it as you typed it,
  and everyone else, agents included, reads "Busy". The times become visible as busy time. A block you placed gets one
  sentence of the calendar's own, and the reason you typed for it is lost: copy it first if you want it. If you have no personal board the move is refused, and none is made.
- What cannot be hidden is said before the button: the names of working hours, and the calendar file, which lands in
  `calendar/operator.md` when that is still as shipped (otherwise it stays, and yours is shown to copy from). Where the two
  calendars are in different zones, whole days keep their dates, and working hours with no zone of their own, changed days and
  repeats keep their clock time, which is then another moment.
- What would clash stays where it is and is listed: a changed day the operator's calendar has too, and a Google account when
  the operator's has one.
- Afterwards the other calendar is off and empty, and comes back, empty, if you end the choice. Undoing a change made there
  before the move is refused. A calendar that holds only what stays behind (a time zone, a day the operator's has too) is
  still turned off by the button. Pressing again, once it is off, answers that there is nothing to bring over.

If the calendar file cannot be moved, the rest still moves and the dialog says so. Press **Bring over** again to finish.

The button sends the fingerprint of what you read. If anything changed since, nothing moves and you are shown what it would be
now. A scheduler run open while you press, and a Google sync under way, are not cut in half: a run's plan for a block that has
moved is refused as out of date, and a sync writes nothing for the calendar its connection left.

### Your calendar file

Everything from **Planning** to **Scheduler** is kept in one file for each calendar, in the instance home. It is created
when the calendar is turned on, and an upgrade never overwrites it. The form changes one setting in it at a time.
Comments, rules and the other settings stay; spacing you laid out by hand may be tidied.

If the file was changed somewhere else meanwhile, nothing is saved: the page shows what changed and lets you choose.

The file can also be edited on the gateway's host:

| Calendar | File |
|---|---|
| The operator's | `calendar/operator.md` |
| Another account's | `calendar/user-<account id>.md` |

To find an account's id, list the accounts on the gateway's host:

```sh
TOKEN=$(jq -r .token <HUNDREDFOLD_HOME>/gateway.json)
curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:7777/api/people | jq -r '.people[] | "\(.id)  \(.displayName)"'
```

No restart is needed: placement picks it up within five minutes, and the next run reads it.

The top, between the `---` lines, holds settings. A setting you leave out keeps its default.

| Setting | Default | Meaning |
|---|---|---|
| `employee` | `null` | The agent the run works as; `null` for none |
| `engine`, `model`, `effort` | `null` | What the run uses; `null` for the defaults |
| `defaultEstimateMin` | `30` | Minutes for a Todo with no estimate |
| `defaultMinChunkMin` | `30` | The shortest piece work is cut into |
| `bufferBeforeMeetingMin` | `0` | Minutes kept free before a meeting or busy block |
| `bufferAfterMeetingMin` | `10` | Minutes kept free after one |
| `bufferBetweenBlocksMin` | `0` | Minutes kept free between work blocks |
| `breakAfterMin`, `breakMin` | `null` | A break of `breakMin` after `breakAfterMin` of work; set both |
| `freezeWindowMin` | `60` | A run does not move a block starting this soon |
| `horizonDays` | `14` | How many days ahead work is planned |
| `warnMarginDays` | `soft: 1`, `hard: 2` | Working days before a deadline at which it counts as at risk |
| `autoScheduleNewPersonalTodos` | `false` | Auto-schedule new Todos on your personal board |
| `runs.enabled` | `true` | Whether AI runs happen for this calendar at all. `false` stops every one and spends nothing; placement goes on |
| `runs.hourly` | `true` | Take part in the hourly run |
| `stackLimit` | `5` | How many open Todos a new must-do [repeating Todo](#when-one-is-missed) may stack up |
| `dayLoadWarnPercent` | `85` | How full a day is before it is marked |
| `notify` | `blockStart: false`, `leadMin: 5`, `dailyPlan: false` | The [notifications](#notifications); `leadMin` is how many minutes before a block starts |

Only the operator decides which engines, models and agents these files may name; see
[Costs and limits](#costs-and-limits).

An engine, model or effort set on the **Calendar scheduler** cron job overrides every calendar file's.

### Who can find and change these settings

Everything in the table above is on **Settings → Calendar**, in your file (`calendar/operator.md` for the operator,
`calendar/user-<id>.md` for anyone else) and, for an agent, in the `calendar` tool: `op: "settings"` reads them with what
each means, and with `args` `set` changes some; its time zone, default schedule and work-hour schedules are read the same way and changed with `args` `timeZone`, `defaultSchedule` or `schedule`. The three are one set of settings: the screen and the tool write the file
as the form does, leaving its comments, rules and unknown lines alone, and refuse a file with a mistake. The shipped
`calendar` skill tells agents the same.

Who may do what through the tool:

- Anyone who may use a calendar may **read** its settings.
- Only a **session acting for the calendar's owner** may **change** them. An agent the owner granted, a session that
  acts for nobody, and a scheduler run may not. 
- The instance's [limits](#costs-and-limits) are changed only by the operator, or by a session acting for them. A call changes
  settings or limits, not both. A change that is refused says why, each problem with its line, and whether the value was at
  fault or the file already had a mistake.
- The time zone, the default schedule and the work-hour schedules are written under the same rule, over the routes the app uses, so a session that may use a calendar and does not act for its owner reads them and cannot change them. Each is one kind of change to a call.
- Turning a calendar on, and choosing which account is the operator, are a person's to do in the app, never a session's.

An agent also makes, changes, pauses and ends **repeating Todos** with `op: "repeat"`, as the editor does. `args: { parentId }` makes each one a sub-Todo of that Todo (and, with no `board`, on its board); `parentId: null` takes it off; and `{ op: "repeat", args: { parentId } }` lists the ones under a Todo. Ending one asks whether its open Todos stay open or are closed with it, as the editor does, and a repeat on a private board is refused or left out as it is in the app. A scheduler run has no `calendar` tool.

### Your rules

Below the settings, write rules in your own words:

```markdown
- Nothing before 10:00 on Mondays.
- Deep work in the morning; admin after 15:00.
- Keep Friday afternoons light.
```

A run reads them as guidance. Placement does not read them, so a new block may break a rule until the next run. Pins,
fixed times, blocked time and days off always win. Text inside `<!-- -->` is ignored, so write your rules outside the
example comment.

### If the file has a mistake

An unknown setting, a value out of range, or an engine, model or agent the operator has not
[allowed](#costs-and-limits) holds that calendar's runs until it is fixed. Placement keeps the last good value.

The settings page says so and shows each mistake beside its line. The form is read-only until the file is fixed. The page
does not save a file with a mistake, so one only gets there by an edit on the host, or when the operator stops allowing
something a file names. Everyone sees their own file's mistakes only.

## Costs and limits

Only runs use an AI model. The operator limits them in `config.yaml`, or under **Run limits** in
**Settings → Calendar**. Everyone sees there what they have used:

```yaml
calendar:
  maxRunsPerUserPerDay: 30      # runs started per person per day
  runs:
    monthlyUsdPerUser: 10       # US dollars per person per month; leave it out or null for no limit; 0 stops every run
    allowUnpricedModels: false  # a model whose price is not known: see below
    concurrency: 2              # runs at once on the whole instance
    deadlineMin: 15             # a run taking longer is stopped, and changes nothing
    allowed:                    # what people's calendar files may name
      engines: [claude]
      models: [opus, sonnet]
      employees: []
```

There is **no monthly limit** until the operator sets one: leave `monthlyUsdPerUser` out, or `null`, or choose **No limit**
under **Run limits**. The other numbers shown are the defaults. Without `allowed`, a calendar file may name only the instance's default engine and
that engine's default model, and no agent.

- **At a limit**, runs are skipped until the next day or month in that person's time zone. The operator is told once a day.
  Placement carries on.
- **Failed runs count** towards the daily limit. Skipped ones do not.
- **A run's cost is added when it ends**, so the last run of the month can go a little over.
- **A monthly limit stops runs only**, on what runs cost. The chats of a person's own agents are shown in their month's figure and never count towards the limit. The one exception is a board member, whose agents run on the company's account only once an owner allows them: see [What a board member's agents may spend](#what-a-board-members-agents-may-spend).
- **Claude runs are counted at API prices**, even when you pay by subscription.
- **A run stopped early counts** what it had spent by then, and so does one that a usage limit paused.
- **With no monthly limit, spend is shown and not capped.** **Run limits** says what this month has cost so far, and what each
  person has cost: their runs plus their own agents' chats (a run's own session counts once, and a chat counts what its turns
  this month cost, whenever it began; the operator sees everyone's, a member their own), with "N runs, cost not known" beside it when
  there are runs whose cost cannot be told. **The limit on runs a day (30 for each person unless the operator changes it) is
  then the only brake** on a fault that keeps starting runs, unless the scheduler works as an agent with a budget of its
  own (below), so **Run limits** shows today's count beside the spend.
- **With a monthly limit, a model with no known price holds the runs**, because the limit cannot be applied to it. The
  **Scheduler** line names the model, and the operator is told once a day. Choose a model with a price, or turn on
  **Allow models without a known price** in **Settings → Calendar**. The monthly limit then does nothing for such runs, and
  the daily limit still applies. Runs on `opencode` report their own cost, and local `ollama/` models are free, so neither
  is held. (A run on `opencode` that reached a model and reported tokens with no cost, on a model not known to be free, shows as cost not known.) With **no** limit nothing is held for want of a price, unless `allowUnpricedModels: false` says so in so many
  words.
- **Upgrading.** An instance that set `monthlyUsdPerUser` keeps its limit. One that never did had a limit of $10 a month per
  person, and has none from this version on. Set one to have it back.
- **An agent's own budget** also stops runs that work as that agent.

Some spending is **not counted**, so your bill can be higher than the figure shown:

- a reply that was cut off partway
- what a run's second attempt had spent, if a usage limit stopped that one too
- a run whose model Claude has withdrawn, when it is retried on a model with no known price

Runs work on the `claude` and `opencode` engines only. If your default engine is another one, name one of these in
`calendar.runs.allowed.engines` and in each calendar file, or every run is skipped.

### What a board member's agents may spend

A board member's own agents run on the company's account, so they are **off until an owner allows them** for that member. The member then
makes their own (below); this is what the owners set first, in People (`GET`, `PUT` and `DELETE
/api/people/:id/employee-allowance`, owners only and never an agent's session).

- **A limit for each month, in dollars,** which the owner writes: there is no default, and `0` is a limit. It counts the member's
  chats, the work on their Todos and their scheduler runs together, each turn in the month it ran, by what it cost. The month runs
  from the 1st to the 1st in the time zone of the member's calendar (their own, else the instance's). A chat begun last month
  counts this month's turns only.
- **A chat runs on the model it names, else its own, else the engine's configured one**, and one that names none is refused, telling
  the member to pick an allowed model in the assistant's settings and the owners once why: the engine's own default was never ticked. A turn that waits for a place among the two is not run if it was stopped meanwhile, even if a message was sent straight after.
- **Engines and models** are ticked by the owner from those that can be held and have a known price, with the Claude Code login
  they run on. The models are listed under their engine. Claude's are the ones in the gateway's price table. **opencode's are every
  model in opencode's own list whose record states a price** (the `opencode-go` provider's and opencode zen's among them, free ones,
  whose price is 0, as well as `ollama/*`): the price is whatever opencode says, read from the list the gateway already asks it
  for. A model opencode lists with no price cannot be ticked, and neither can one the list does not have; if opencode's list cannot be
  read when the owner saves, the page says so and no opencode model is accepted until it can. An opencode model is ticked and chosen by
  its exact `provider/model` id, never by an alias. **The account is the Claude Code login only**: employees that run on opencode use
  the gateway's usual opencode sign-in, whichever login is chosen here.
- **The limit is asked before every turn and before every scheduler run on the member's calendar.** At the limit nothing starts,
  and the chat or the run says so with the day it starts again; the owners are told once in the month. A turn that is running
  finishes. **A member has at most two turns at once**, chats, Todo work and runs together: the next waits, is asked again
  when it gets its turn, and then runs.
- **A turn whose cost is not known** (it reached a model and reported tokens with no cost and the model has no price, or the engine itself said it could not
  cost it. opencode leaves a turn's cost out when it is 0, so on opencode a model whose listed price is above 0 that reports tokens and no
  cost is one of these, and so is a turn of such a model that ended normally with an answer and reported no tokens and no cost
  at all (a turn that was stopped, by the member, an owner or the employee's removal, that timed out, lost its stream or failed ended partway and is not judged by that: it counts what opencode recorded); a model whose listed price is 0 is not: its turns are counted as costing nothing; a turn that failed before anything ran, or that the allowance refused, is not one) is not free. Nothing of the member's
  starts until the month ends, and the owners are told once. **An owner saving the member's allowance clears it**, raising the
  limit or saving it as it is: what ran before the save counts at zero, a later unknown turn holds again, and the owners are told
  again. Nothing else clears it, and the member can't. The allowance's page says that a turn of unknown cost holds them and that
  saving clears it.
- **A scheduler run that does not start says the real reason**: "this member's limit is $0", "this member's limit of $N a month
  has been reached", or "a turn of this member's agents has no known cost", with "their agents are not on" when they are
  turned off. It is filed under the nearest skip reason, since the run table has no other, and never reads as the
  scheduler's own spending limit or as an unpriced model.
- **Turning it off** keeps the limit. Their agents' chats and Todo work do not start; the scheduler goes on without an
  agent, within the limit, and at `0` not at all. A member who was never allowed has the scheduler as before.
- On a subscription the cost is an estimate, and the member's work uses the same allowance as everybody else's on that account.

### Each version of an engine is checked once

Engines update themselves, so a member's agent runs only on a version of its engine that the gateway has checked, and nobody asks for the
check: the first turn of a held chat, or the first scheduler run on a member's calendar, on a version nobody has tried starts it. It is made again
for a new version, and when a release of the gateway changes the hold or the list it checks. The gateway makes it with its own chats, which belong to
nobody: it sends the engine the kinds of message a person might write, each as a member's words arrive (marked as plain text), and looks at what the engine
did, not at what the model says: what is left in a file or a folder, a command that ran, and in Claude Code's own transcript a message it expanded or ran,
a word of its own it acted on, a file it attached, or a tool outside the chat's list that was not refused. Every message entry in that transcript must be exactly
 a message the gateway handed the engine. It also checks that the gateway's own tool still works; when it did not, the stored reason says which way, before or after the
attempts (the hold failed in the control chat, the tool was not seen answering, the model never called it, the call was refused or gave no answer, the model gave
no finished answer, the turn did not end in time, the engine's allowance ended, or the engine gave an error), in words of the gateway's own and never what a chat said.
A version passes only if nothing got out and the tool worked. Each attempt's folder is looked at again when the check is over, so that a command that
finishes late is found.

- **How much.** About 70 short messages for each engine, each in a chat of its own, with two plain ones around them: about a hundred model turns. They run
  on a model the owners have ticked for members on that engine (the first one offered), at effort `low` where that model lists it and at the engine's
  default effort where it does not; with no model ticked, on the engine's own default. (An opencode model can be ticked only if its price is known: opencode's own list states it
  for most of its models, and `ollama/*` is free. opencode is checked too, because a member's employees and scheduler can run on it.)
- **How long.** Each message waits at most 5 minutes for its turn, and there is no limit on the check as a whole, so a slower model or machine makes it longer
  and a longer list does too: on a real model it is a matter of minutes, and on a small board longer. A check cut off by a restart of the gateway starts again.
- **Whose account pays.** The gateway's: the login the engine is signed in with on the gateway's machine, as any chat of the gateway's. **None of it is the
  member's.** The check's turns are not in the member's month or against their limit, in the figure the owners see on their page, or in a cost that holds them,
  and a check may cost more than a member's whole limit without stopping them.
- **While it runs.** A member's chat says "This assistant is being checked and cannot answer yet. Try again in a few minutes."; a message in it gets the same
  words, and Start on a Todo given to their agent is refused with them, so the Todo stays where it was and nothing is left running that nobody answers.
  A scheduler run on their calendar **waits**: its row says "the engine it runs on is being checked, and the run starts by itself when that is done", it stays
  owed (also across a restart of the gateway), and it starts when the check passes, asked again then whether their runs are on and what their allowance says.
  One run is owed to a calendar at a time. A run on an engine that can never hold a chat on this machine (opencode out of server mode or too old, any other
  engine) is not owed and starts no check: its row says why, in the words a Start gets. When the engine's version cannot be read (its binary does not answer),
  a chat and a Start say "the engine's version could not be read", and a run stays owed and is asked again after ten minutes, with no check started; its row says
  "the version of the engine it runs on could not be read, and the run is tried again by itself".
- **If it fails.** A chat, a message and Start on a Todo say "This assistant is not available on this version of its engine"; a run that waited is given up (judged on the
  version installed when it is asked again, so a failed check of an older one does not drop it) and its row says "this version of the engine it runs on is not available". The owners are told on the operator channel which engine and version
  failed and why, and nothing of what was said. The check's chats are kept for them to read. **Retry** (`POST /api/engines/held-check/retry`) tries a failed
  version again, after an update of the engine.
- **If it cannot be finished** (the engine does not start, the model's API refuses, the machine is too slow for one message), nothing is stored as a pass or a
  failure and the check's chats and folders are taken away: the version stays unchecked, is tried again after a minute, then after two, doubling to an hour,
  and an owed run is enough to start the next try once that wait is over. The owners are told after the third time in a row. Members see "being checked" meanwhile.

### A board member's own agents

A board member makes, changes and removes their own agents under **Your agents**, through `/api/member/employees` (only the signed-in member, never a
session, a connector or the gateway's own token). An agent is made of a name, what it does, an engine and a model, all four, and nothing else. The engine
and the model are picked from the ones their owners ticked, and are judged again when the agent is saved. A member has at most ten. What they call an agent is only its display name: the agent itself is filed under a name made of `assistant-` and a short random id, so a name they choose cannot take over a name the company uses. Their **Your agents** page also shows, in one line, what they have used this month against the limit their owners gave them, when it starts again, and whether they are held (at the limit, or on a turn whose cost is not known) or turned off, from `GET /api/member/employee-allowance`. It is the owners' own figure, and nothing of anyone else's; a member never allowed sees no line.
They may add one only while all of this holds, and when it does not the screen says which, in the gateway's words:

- an owner has allowed their agents and not turned them off;
- the operator's account is settled, where there are several owners;
- they have fewer than ten.

An agent can be added before its engine's version has passed the gateway's check. It answers once the version has passed, as above.

An agent whose file was deleted or broken by hand still counts towards the ten; it is listed as "An agent that can no longer be read", and Remove takes it, and its file, away. Once removed, an agent's name is marked and never again an ordinary agent's, whatever is later done to a file of that name.

Changing and removing stay possible when their agents are off, except to an engine or a model that was not ticked. Removing one takes it off its
Todos in backlog and blocked, keeps its chats (which can still be read and take no more words), and is refused while it is working on a Todo.

The display name is the member's own words and can reach other people, so it is one line of ordinary visible characters, at most 80. A member's agents
are not in the roster, the organisation list, the search or an app's list that a company agent's turn or an owner's session can read (an owner in the app
sees them in the organisation list). Where a name must show, in who wrote a comment or made a Todo, it shows as "Name (for Member, a board member)", and as "A removed agent (for Member, a board member)" once it is removed. The persona
reaches nobody but that agent's own turn. Every event such an agent causes on a Todo (a move, giving or starting it, a delegation, an edit, a sub-Todo made under another) records its session beside the member's name, so the Todo page words it that way for everyone who can see
it, the member included: a comment, an activity line, the creator, "last touched by" and the line that tells an owner whose agent made a Todo. Its role chip says Agent and names no session. The member's own writes carry no such words.

### A board member's chats with their agents

Once their agents are on, a board member can chat with them, and with nobody else's (`/api/member/chats`). A member lists, opens, starts, writes in, stops and archives the chats of their own
agents that were held from the start. Any other chat, a scheduler run's included, is to them a chat that does not exist: the same answer
as for an id nobody made. Search, the terminal, voice, files, attachments, copy and the queue's controls are not open to a member, and the
socket they already have is sent only the words and changes of their own chats.

- A message waits behind a turn that is running and never cuts it off. If their agents are off or at the limit, they are told so and
  nothing waits. A message sent to a chat that was stopped starts it again.
- **Start on a Todo given to one of their agents** (`POST /api/member/todos/:id/start`) is refused when the engine's version is being checked or is not
  available, with the words a chat says and the code `engine_unavailable`, and in the same way when their agents are off, at the limit, or on a model no longer
  ticked: the Todo stays where it was and no session is made. One of their agents that starts or delegates to another of them is answered the same.
  Started all the same, the Todo would turn blocked a moment later with the reason only in that agent's chat.
- **A new chat with one of their agents** (`POST /api/member/chats`, and `POST /api/sessions` from one of their agents to another) is asked the same before the
  chat is made, and refused with the same words and code (`409`: assistants off, at the limit, a model no longer ticked, or `engine_unavailable`): no session is made, so no empty chat is left.
- **What the owners see**, on the member's page in People (`GET /api/people/:id/employee-chats`, owners only): each agent's name, engine
  and model, how many chats, when it was last used, whether one runs, what the month cost and how many holds failed, and for each chat its
  last use, whether it runs and what it cost. Each is a chat or the work on a Todo (counted apart, and never which Todo). They never see a title, what is said, the agent's persona or which Todo a chat is about,
  in a list, a search, the cost report, a feed or a socket.
- **An owner can stop** one chat, or every chat of the member's that runs or waits. The member is told it was an owner; a stop where nothing runs or waits records nothing.
- **Turning their agents off, disabling the account and deleting it** each end what is running and start nothing. Turning them off keeps
  the chats, and the scheduler goes on without an agent (a run going on as one of them ends; the one they chose is used again when they are turned back on); disabling and switching on again finds everything as it was; deleting takes the
  agents away and leaves the chats stored, which nobody can open.
- **A member made an owner** has their held chats stopped. They read them in their own list, as any chat, and cannot write in them: a new chat
  is free. **An owner made a member** has what runs of theirs stopped, and the chats they had as an owner do not open for them.

## Google Calendar

### Set it up (about 15 minutes, once per instance)

Hundredfold has no shared Google app. Each instance uses its own OAuth client, which you create in your own Google
Cloud project. It costs nothing, and your instance needs no public address.

1. Open the [Google Cloud console](https://console.cloud.google.com/) and create a project.
2. In **APIs & Services → Library**, enable the **Google Calendar API**.
3. Open the OAuth consent screen (**Google Auth Platform**). Give the app a name and a support address, and choose
   **External** as the audience.
4. **Publish the app** so that its status is **In production**. Do not leave it in testing: Google ends a testing
   app's access after 7 days, and you would have to reconnect every week.
5. Under **Clients**, create a client of type **Desktop app** and copy its client ID and client secret.
6. In Hundredfold, open **Settings → Calendar**, paste both under **Google OAuth client** and press **Save client**.
   They are stored as `calendar.google.clientId` and `calendar.google.clientSecret`; the secret is never shown again.

Do not submit the app for Google's verification. It is not needed for your own use.

### Connect your account

1. Press **Connect Google**, then **Open Google**, and sign in.
2. Google warns that the app is unverified, once. This is your own app: choose **Advanced**, then continue.
3. Allow every permission asked for. Hundredfold cannot work with only some of them.
4. Your browser then lands on an address starting `http://127.0.0.1` that does not load. That is expected. Copy the
   whole address from the address bar, paste it into Hundredfold and press **Connect**.

An attempt lasts ten minutes, and only the newest one counts. **Start again** gets a new link.

An unverified app can have up to **100 users** per client. Board members connect their own accounts through the same client;
see [Board members](#members-and-google).

Google asks you to allow:

| Permission (`https://www.googleapis.com/auth/…`) | Used for |
|---|---|
| `calendar.app.created` | the calendar Hundredfold creates and writes to |
| `calendar.calendarlist.readonly` | listing your calendars so you can choose |
| `calendar.events.readonly` | reading the calendars you choose |
| `calendar.events.owned` | changing the time or title of an event you turned into a Todo |

### What is read and written

Hundredfold syncs every 2 minutes, and when you press **Sync now**. An event added, moved or deleted in Google is planned around as
soon as the sync has read it, so at most about two minutes later. When Google cannot be reached it tries again after 2 minutes, then
4, 8 and so on, up to every 4 hours.

**Reading.** For each of your calendars choose **Read** (events keep work out of their time), **Ignore** (shown, but
the time stays free for work) or **Off**. From an event Hundredfold keeps its title, time, whether it is busy and
whether you may edit it. Descriptions and guest lists are read only when an event is turned into a Todo. Only you,
agents acting for you and agents you [added to your personal board](#your-agents) see an event's title.

**Writing.** Work blocks, fixed-time Todos and deadlines go to one calendar named **Hundredfold**, which it creates.
Every event there is private and marked as Hundredfold's. Blocks and fixed times are busy; deadlines are free.
**Hide Todo titles in Google** makes them read "Busy (Hundredfold)".

Outside that calendar, Hundredfold writes only the title and time of an event you turned into a Todo, and only when
you organise it, nobody else is invited and it is on a calendar you own. It never creates, deletes or invites anyone
to events elsewhere.

### Changes made in Google

| You change in Google | What happens |
|---|---|
| Move a work block | It stays where you put it (pinned) |
| Delete a work block | It is planned again, at another time |
| Rename a work block | Ignored |
| Move or rename a fixed-time Todo's event | The Todo's fixed time or title follows |
| Delete a fixed-time Todo's event | The fixed time is cleared, the Todo gets a comment and you are told |
| Edit or delete a deadline | Left as you have it until the deadline changes |
| Delete the Hundredfold calendar | Sync stops with an error. Disconnect and connect again |

A change made on one side only never overwrites the other side's edits. When both sides changed the same thing, the
later change wins and the other is noted in the Todo's history.

### Use one event

Select an event on the calendar:

- **Make a Todo** puts a Todo with the event's title and time on your personal board, linked to the event.
- **Unlink** stops the two following each other. Both stay.
- **Ignore** keeps the event on the calendar and frees its time for work. **Stop ignoring** takes it back.

While the two are linked, the calendar shows the event once, with its Todo's id on it, and not the Todo's block as well.
Unlink them and both are shown. Select the event to **Mark done** (beside **Unlink**), which counts its whole time as
progress, as it does on a block.

Only what fits the event is offered. An all-day event, shown above the day's hours, can be ignored but not made a Todo. A
linked event is not ignored as well, because its Todo holds its time. To bring back an event whose whole calendar is
ignored, set that calendar to **Read** in the settings.

### Events that become Todos

Under **Events that become Todos**, choose calendars or a title match (for example `[todo]`). Matching events in the
next 14 days become Todos with a fixed time. Nothing starts them by itself.

The Todo takes the event's title, description and guest list. It goes to your personal board, which only you (and
agents you add) can read, unless you choose another: choose one whose readers may see those. Changes
follow both ways where you may edit the event. Otherwise the Todo's time follows Google and cannot be changed in
Hundredfold. If the event is deleted or you decline it, the Todo stays open, loses its fixed time and gets a comment.

All-day events have no time of day and cannot become Todos.

### Disconnect

**Disconnect** removes the stored access, the events read from Google and their links to Todos. The Todos stay. You
choose whether the **Hundredfold** calendar is also deleted from Google; if you keep it, its events remain there.

Connecting a **different** Google account also removes the events read from the old one and their links to Todos.
It does not withdraw the old account's access or remove the **Hundredfold** calendar there: disconnect first to do
that.

If access expires or you remove it in your Google account, the page says **Reconnect needed**; reconnect the same
account and your choices are kept.

## Board members

A board member has a calendar of their own: **Calendar** at the top of their app, or `/calendar` on the instance's
address. It is theirs alone: they cannot open anyone else's, and the operator cannot open theirs.

They can do everything on this page with it, except ask a company agent in a chat (they chat only with
[agents of their own](#a-board-members-own-agents), once an owner has allowed them) and what only the operator decides: the [limits](#costs-and-limits), which models and agents runs may use, and the Google
client. Some parts also depend on their role on a board:

- **A Todo's scheduling.** The Todo's page has the same **Schedule** fields as the operator's. A collaborator or owner of
  the board can change them; a viewer can only read them. The start and due dates are the operator's to set, with one exception: on their own personal board a member can **clear** a Todo's start date (the **×** on the Start date row), which a repeating Todo's next Todo was made with. Pressing **Start** on such a Todo before its day starts their employee now, as Dispatch does for the operator, and takes the schedule and the date with it.
- **Repeating Todos** need a board where they are a collaborator or owner. Their personal board always works. One that is a sub-Todo of a Todo needs them to read that Todo and be able to add to its board, and stops if they lose either.
- **Reopening a skipped Todo.** **Reopen** is on the page of a Todo that was skipped on their own calendar. It is not there
  once the operator has assigned the Todo to an agent, or for one that was cancelled by hand or closed with its repeating
  Todo.

To have personal Todos planned without setting each one, turn on **Schedule new personal Todos** in **Calendar settings**.

### Members and Google

Once the operator has [set up Google](#set-it-up-about-15-minutes-once-per-instance), a member connects their own account
from **Calendar settings**, with [the same steps](#connect-your-account). Google's warning is then about the instance's app,
not one of theirs. Their access, calendars and events are theirs alone, and they never see the client's ID or secret.

New Todos from their events go to their personal board, or to a board where they are a collaborator or owner. If they lose
that role, later ones go to their personal board.

A failed sync shows on the member's own settings page. The operator's message channel hears nothing of it.

### Disable or delete an account

- **Disabled:** nothing is read from or written to Google, no scheduler runs start and no notifications are sent. Everything
  is kept, and carries on when the account is enabled again. Notifications missed meanwhile are not sent.
- **Deleted:** the calendar is turned off and any run stopped. The member's Google access, the events read from it, their
  links to Todos and their calendar file are deleted, and the access is withdrawn at Google if Google answers. Todos made
  from their events stay. So does the **Hundredfold** calendar in their Google account, which is theirs to delete.

## Privacy

| Who | What they see of your calendar |
|---|---|
| You | Everything, except the details of a Todo on a private board you are not on: that is busy time |
| Another person, the operator included | Nothing, apart from the schedule fields of Todos they can read |
| An agent acting for you, or an agent you added to your personal board | Your calendar, with the titles of busy blocks and Google events. A Todo on a private board the agent is not on is busy time |
| Any other agent | Only the operator's calendar, with the titles of its busy blocks. Google events and Todos on private boards they are not on are busy time |
| An agent of a scoped department | Nothing |
| Whoever runs the host | Everything, in the database |

An account with the Owner role counts as the operator, so every such account sees the operator's calendar in full.

**Who can open a run.** Each scheduler run is a session, and its transcript holds everything listed under "What a run is
shown" below. A run can be read only by the person whose calendar it planned, in the app: on the operator's calendar as on a
member's. No agent's session opens one, not even one of the person's own agents, and a connector does not either; that
holds for runs made before this rule, since it is decided from the run's own record. A copy of a run is refused, a `~` tag does
not reach it, and nobody else messages it. An owner can stop one, and sees only its agent, engine, cost and times. The run's
record (which blocks it moved, and its reasons) is read as before, by whoever may open the calendar and is on every board the
run carried. If it read a Todo on a private board, sessions that are not on that board cannot read it.

**Busy blocks on the operator's calendar.** Every agent outside a scoped department can see their titles, apart from private words an agent gave before no write made them (see [private words](#private-words)). Keep private
appointments in Google, or give the block a neutral title such as "Appointment".

**Schedule fields belong to the Todo.** Anyone who can read a Todo can read its estimate, deadline type and other schedule
fields, whoever's calendar it is on. Its history says when the scheduler changed its estimate but not why, since a reason
can name other Todos: the reason is in [the run's record](#what-each-run-did).

**What a run is shown.** A run's session gets the titles, times, deadlines and estimates of the open Todos on your
calendar, including those on private boards you are on, and the titles of your busy blocks. It also gets your schedules,
one-day changes and rules, and the reason stored on each block, which may be an earlier run's words. These go to the
provider of the model it uses. It does not get Todo descriptions or comments. Of your Google events it gets only the
times, except that an event turned into a Todo is shown like any other Todo, with its title. It has two tools, one to
read this and one to send its changes, and no files, shell or web.

Todos on your personal board are planned on your calendar, but no agent is started on them and no
[board hook](board-hooks.md#private-boards) runs for them. For what a private board hides, and what it cannot, see
[Private boards](private-boards.md). For what reaches Google, see
[What is read and written](#what-is-read-and-written).

## Backups contain your Google access

The access tokens are in `secrets/calendar/`, and `secrets/` is part of every backup. Protect your snapshots as you
would the account itself.

To leave them out:

```sh
hundredfold backup run --without-calendar-secrets
```

After restoring such a snapshot, everyone who was connected must connect Google again. Their choices and linked
Todos are kept. The option is off by default, and scheduled runs need it in their command line.
