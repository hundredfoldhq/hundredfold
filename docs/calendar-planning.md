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

## Put one Todo after another

Some work only makes sense after other work: the report after the numbers, the afternoon walk after the morning one. Set an
order and the calendar plans the later one after the earlier one.

- **On a Todo:** open the **⋯** menu, choose **Add relation**, then **Comes after** or **Must come after**, and search for the
  earlier Todo.
- **On a repeating Todo:** select it in the **Repeating** list, and under **Order** press **Add order**. Choose the kind and what it
  comes after, another repeat or a Todo, then press **Save**.
- **Ask an agent:** "Plan the afternoon walk after the morning one."

You set it on the later one. The earlier one shows it as **Comes before**.

### Comes after or Must come after

| Setting | What it means | If the earlier one is skipped or cancelled |
|---|---|---|
| **Comes after** | Order only | The later one still goes ahead |
| **Must come after** | The later one depends on the earlier one being done | The later one is skipped, or waits for your choice |

An order is about the calendar. It doesn't start an agent, and you can still do the later one first or mark it done.

### Where the later one goes

The later one is planned after the earlier one's last planned block. This counts for more than a preferred time or a deadline. When
there isn't room for everything, the earlier one gets its turn as if it were as urgent as what waits for it.

When not all of the earlier one's work is on the calendar:

- **Must come after:** the later one goes after the earlier one's due date, and after whatever of it is planned. With no due date
  still to come, the later one gets no time.
- **Comes after:** only planned time counts. An earlier one that has never had any doesn't hold the later one back.

A Todo that gets no time because of an order says it is **waiting for** the earlier one, by name.

An earlier one that is done holds nothing back, however late you did it.

### When the earlier one is missed

If the earlier one's time passes and it isn't marked done, the later one waits for it: behind its new time, or after its due date
while it has none. Between two repeats it depends on the setting:

- **Comes after:** the later one keeps its time, as the earlier one has had its turn.
- **Must come after:** the later one waits for the new time, and has no time until there is one.

### When the earlier one is skipped or cancelled

With **Comes after**, the later one goes ahead.

With **Must come after** between two repeats, the later one for that day is skipped too, and says **Skipped because … was skipped**.
Other days don't change. A later one that somebody is working on, or that is in review, stays open. So does one with open
sub-Todos, while it has them, and a paused repeat's, until you resume it.

Reopen the earlier one and the later one comes back, at its old time if that is still free. It stays skipped if something else it
must come after is still cancelled, or if it is **Skippable** and its day is over. Removing the order or setting it aside doesn't
bring it back by itself, but you can open the skipped Todo yourself, and it then stays open.

An order skips nothing by itself when you set it, change it to **Must come after** or press **Count again**: it acts only on what
is skipped from then on. If today's earlier one is already skipped, today's later one goes ahead.

Anything else that must come after something cancelled stays open and waits for you. It loses its planned time, apart from blocks
you placed by hand, and is listed under **At risk**. Choose one:

- **Go ahead anyway:** the calendar stops following the order.
- **Wait for another Todo:** pick what it comes after instead.
- **Cancel this one too.** Only the operator can. For a repeating Todo, the choice is **End the repeat**.

Reopen the cancelled Todo before you choose and the question goes away.

### Which repeat goes with which

Each day of the later repeat is matched with the latest day of the earlier one since the later one's own previous day. A day with no
match is planned as if there were no order. So when the earlier one repeats on weekdays and the later one every day, the weekend's
later ones are planned as usual.

### When the order can't be kept

Fixed times and blocks you placed by hand stay where they are, and so does work that has started. When that leaves two the wrong way
round, both blocks say **Out of order** and **At risk** lists them once.

You can drag a block out of order. It stays where you put it, with **Undo** on the notice. The other one moves to put the order right
where it can.

To have the calendar stop following one order, press **Set aside** on it, on the Todo's page or the repeat's. **Count again** puts it
back.

### Blocked by links count too

A Todo's **Blocked by** link now counts on the calendar, as **Must come after** does. From the upgrade on, the calendar plans a
blocked Todo after what blocks it, so some blocks may move. If the blocker has no planned time and no due date still to come, the
calendar takes back the time it had chosen for the blocked Todo until the blocker has one or the other. Links to Todos that were
cancelled before the upgrade change nothing.

To have the calendar ignore a link, open the blocked Todo and press **Set aside** on its **Blocked by** row. The link stays.

### What you can't order

- A repeat that starts an agent, since it takes none of your time.
- A Todo after a whole repeat. It can come after one day's Todo from it.
- A Todo after one of its own parents or sub-Todos.
- A loop, such as two Todos that each come after the other. The message names what is in it.

Only your own calendar's times are used. A Todo on somebody else's calendar counts as having none. If you can't open the earlier
one, you see **a Todo you can't open**: **Comes after** then has no effect, and with **Must come after** or **Blocked by** the
calendar gives the later one no time.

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

A Todo that others [come after](#put-one-todo-after-another) takes its turn as if it were as urgent as the most urgent of them.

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
