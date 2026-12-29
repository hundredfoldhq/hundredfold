# Calendar

The calendar fits your Todos into your week. It works around your meetings and days off, warns you when a deadline is at risk, and
plans again when something changes.

It is off until you turn it on, and you can use it without Google. Turning it on also makes an agent called Planner and starts an
hourly job that uses your AI account. See [what it costs](calendar-scheduler.md#what-it-costs).

![The week view: work blocks in their board's colour, meetings in outline, unavailable time in grey, and the deadlines above the hours](../assets/screenshots/calendar-week-light.webp)

## Turn it on

1. If the machine that runs Hundredfold is in another time zone, set yours in `config.yaml` first:

   ```yaml
   calendar:
     timeZone: Europe/London
   ```

2. Open **Calendar** and press **Turn on calendar**.
3. Check your working hours in **Settings > Calendar**, under **Working time**. Work is placed from Monday to Friday, 09:00 to
   17:30, until you change it.
4. [Put a Todo on the calendar](calendar-planning.md).

Each person turns on their own calendar. An agent cannot do it for you.

## Turn it off

To stop spending AI usage but keep the calendar, turn off **AI runs** in **Settings > Calendar**. Work is still placed by your
settings.

To take the calendar out of the app for everyone, set this in `config.yaml`:

```yaml
calendar:
  enabled: false
```

Nothing is then planned or synced. What is on each calendar is kept for when you turn it back on. To turn off your own calendar, press
**Turn calendar off** in **Settings > Calendar** (a board member: **Calendar settings**). Nothing is deleted.

## Choose a view

| View | What it shows |
|---|---|
| **Day** | One day, hour by hour |
| **Week** | Today and the days after it: seven, or up to 14 when the pane is wide |
| **Month** | Whole weeks, with deadlines first in each day. **N more** opens the day |
| **Agenda** | A list from today on, about six months ahead, with overdue Todos at the top |

**Today** goes back to now, and the arrows step to the next or previous stretch. Select a day's name to open that day.

On a phone you have Day, Agenda and Month. Swipe the hours to change the day. In Agenda, and in Month's
list for a day, swiping an item [marks it done](calendar-planning.md#change-the-plan-by-hand).

## Read a block

The colour says which board the work is from. The shape says what it is. Where the calendar names the board in words, in a
block's details, in Agenda, in the lists and to a screen reader, it names the project too. The colour stays the board's.

| Looks | Is |
|---|---|
| Solid colour | Work on a Todo. A folded corner means your personal board |
| Pale | Work that is done |
| Outlined | A meeting from Google, or a fixed event |
| Flat grey | Time you are unavailable |
| Hatched | Block time |
| Dashed | A [repeating Todo](calendar-repeating.md) that has not been made yet |

An icon says that a block is done, late or in conflict, pinned, or repeating. Shaded hours are outside your working day.

Two rows above the hours hold what has no time of its own. **Due** has the deadlines, with the ones you will miss in red. **Any
time** has all-day events and repeating Todos with no set time.

Select a block to see why it is there, move it, pin it, or mark it done.

## Find what needs attention

The button next to the scheduler's opens the lists beside the grid:

- **At risk**: deadlines that may be missed, overlaps, and Todos that need an estimate. See [Deadlines](calendar-deadlines.md).
- **Unscheduled**: work that found no time, and why. Drag one onto the grid, or press **Place**.
- **Repeating**: your repeating Todos.

The scheduler's button says **Up to date**, or what changed since you last looked, such as **3 moved**. See
[The scheduler](calendar-scheduler.md).

## Keep it in the sidebar

Select **Calendar** in the rail to show your day beside whatever you are working on. It has its own day and view, so changing them
leaves the calendar tab alone. **View all** opens the tab. Drag it to choose where the tab goes.

## Where to find the rest

| To | Read |
|---|---|
| Plan Todos, move blocks, catch up after a bad day | [Plan your week](calendar-planning.md) |
| Deal with a deadline at risk | [Deadlines](calendar-deadlines.md) |
| Do something every day, week or month | [Repeating Todos](calendar-repeating.md) |
| Keep time free, or take days off | [Block time and days off](calendar-time-off.md) |
| See or undo what the AI changed, and set a spending limit | [The scheduler](calendar-scheduler.md) |
| Let agents read and change your calendar | [Agents and your calendar](calendar-agents.md) |
| Connect Google, and protect backups that hold its access | [Google Calendar](calendar-google.md) |
| Be told before work starts | [Calendar notifications](calendar-notifications.md) |
| Change working hours and planning rules | [Calendar settings](calendar-settings.md) |
| Give board members calendars, and see who can read what | [Calendar privacy](calendar-privacy.md) |

## Limits

- Google Calendar is the only outside calendar it connects to. There is no Outlook, CalDAV or `.ics` support.
- Work is planned 14 days ahead by default, and 60 at most.

## Related

- [Todos](todos.md)
- [Cron jobs](cron.md)
- For contributors: [how it works](internals/calendar.md)
