# Plan your week

Give a Todo an estimate and put it on the calendar, and the calendar finds time for it. When something changes, the work that no
longer fits moves by itself.

You need to [turn the calendar on](calendar.md#turn-it-on) first.

## Put a Todo on the calendar

1. Open the Todo and find **Schedule** in its properties.
2. Set an **Estimate**.
3. Press **Add to calendar**, or turn on **Auto-schedule**. They do the same thing.

Straight away the Todo has one or more blocks in the earliest free time that suits it. Its **Planned** line says when, or
says **Not scheduled** and why.

The Todo goes on the calendar of the person it is assigned to. With nobody assigned, it goes on the operator's.

Without an estimate, a Todo gets 30 minutes and is listed under **At risk** as **Needs an estimate**. A `~` before a length means
it is a guess that nobody has confirmed.

To have every new Todo on your personal board planned for you, turn on **Schedule new personal Todos** in the
[settings](calendar-settings.md).

## Say how it should be planned

These fields are under **Schedule** on the Todo:

| Field | What it does |
|---|---|
| Start date | No work is placed before it |
| **Estimate** | How long the Todo takes |
| **Progress** | Time already done. Only the rest is planned |
| **Min chunk** | The shortest piece the work is cut into. **Don't split it** keeps it in one block |
| **Daily cap** | The most time it gets in one day |
| **Hours** | Which of your [schedules](calendar-settings.md#set-your-working-hours) it may use |
| **Deadline type** | **Soft** or **Hard**. See [Deadlines](calendar-deadlines.md) |
| **Fixed time** | An exact date, start and length |
| **Preferred time** | A time of day to aim for |

### Fixed time

Use it when the time is exact, such as a booking. The block stays there and other work goes around it. To move it, change the
fixed time on the Todo.

### Preferred time

Use it when the time is a wish, such as a walk around lunchtime. Choose a time of day and how far it may move: 30 minutes, 1 hour,
2 hours or any time that day.

The calendar goes as near that time as it can. If nothing is free nearby, it takes the closest free time that day and the Todo says
so. A Todo has a fixed time or a preferred time, never both.

## Change the plan by hand

- **Move or resize:** drag a block, or drag its lower edge. On a phone, tap the block and use **Move to**.
- **Place something:** drag a Todo from **Unscheduled** onto a day, or press **Place** beside it.
- **Add at a time:** click or drag on empty time, then choose what to make there. A Todo made this way gets a block at that time.
- **Mark work done:** select the block and press **Mark done**. Its whole length counts as progress. If
  you finish early, later work [moves up](#finish-early).
- **Mark work done on a phone:** in Agenda, or in Month's list for a day, swipe its row left or right, and let go once the space behind it
  turns green. The notice that follows has **Undo**. It works on events you turned into a Todo too. In Day, a swipe changes the day.

### Done on the calendar and done on the board

The two go together:

- **Close a Todo** and its blocks and events on the calendar read as done. They stay at the time they had, so
  the calendar shows what was done, and other work may be planned in that time. Reopen the Todo and they are open again, unless
  something else has taken their time: those go, and an auto-scheduled Todo is planned again. A repeating Todo's later days are not changed. Cancel a Todo, or skip a repeating one, and its
  coming blocks go.
- **Mark the last of a Todo's work done** and the Todo moves to done. The last means that no other block of it is still
  to come, and, for an auto-scheduled Todo, no estimated time is left to place. **Undo** opens the Todo again.
- The Todo stays where it is if it cannot be closed, for example while it has open sub-Todos, and the notice says why.
  A block marked done by an agent never closes a Todo.

A block you place or move is **pinned**: nothing moves it until you press **Unpin**. To pin a block where it is, press **Pin here**.

If a block passes and you did not mark it done, it does not count as progress. The work is planned again.

## Finish early

Mark a block done, or close its Todo, before the block ends, and the work after it moves up at once:

- The block ends now. **Mark done** still counts its whole length as progress; closing the Todo adds none.
- A block that has not started when its Todo is done stays where it was, shown as done, and no longer holds its time. The same goes
  for the last of a Todo's work, marked done early, when the Todo itself has to stay open.
- A block you mark done before it has started, while the Todo has more work to come, leaves the calendar. Its progress stays on the Todo.
- The next work that may move takes the free time, then the work after that. This includes blocks that start within the hour.
- Pinned blocks, fixed times, meetings, breaks, daily caps and work with a preferred time stay as they are.
- Time that was already free stays free. To close those gaps too, use **Re-plan from now**.

To put it all back, press **Undo** in the notice, or open the Todo again if you closed it. If the next work has started by the time you
press **Undo**, only your progress goes back, and the rest is planned again.

The same happens when a meeting, blocked time or a day off goes: later work moves up into the time it leaves.

## Take a Todo off the calendar

Press **Remove from calendar** on the Todo's **Planned** line. Every block that has not started goes, and **Auto-schedule** is turned
off. Press **Undo** to put it back, or **Schedule it** later.

Turning off **Auto-schedule** yourself is gentler: it keeps the blocks you pinned.

## Catch up after a bad day

Press the scheduler's button, then **Re-plan from now**. Unfinished blocks from before now are placed again. What you marked done is
kept, and so are pinned blocks and fixed times. This can also start a [scheduler run](calendar-scheduler.md).

## Lighten a full day

Each day's heading says how much working time is left, such as **2h free**, or how far the work runs over, such as **15m over**.

When a day is over, press the scheduler's button and then **Move lowest-priority work**. It moves what can wait to later days, as long
as that work still meets its deadline.

## Which work goes first

When there isn't room for everything, time goes in this order:

1. Hard deadlines at risk.
2. The soonest deadline.
3. The highest priority.
4. The oldest Todo.

A Todo in a [sprint](todos.md) that has not started gets no time until the sprint starts.

## Limits

- Auto-scheduled work is placed 14 days ahead unless you change **Plan ahead**.
- Placing work follows fixed rules and costs nothing. It does not judge how long a Todo should take. The
  [scheduler](calendar-scheduler.md) does that.
- Work can move more than once after a change. Todos take their time one by one, so a later one can open a better time for an earlier
  one, such as one nearer its preferred time or ahead of its deadline. The earlier one takes it the next time your work is placed.
  Now and then blocks keep shifting a few minutes at a time, for an hour or more, before they stay put.

## Related

- [Deadlines](calendar-deadlines.md)
- [Block time and days off](calendar-time-off.md)
- [Repeating Todos](calendar-repeating.md)
