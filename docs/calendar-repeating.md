# Repeating Todos

A repeating Todo makes a new Todo every so many days, weeks or months, and the calendar finds time for each one. Use it for work that
belongs in your own week, such as a Friday report. It can also start an agent on each one.

For work that belongs to the company, such as a morning digest posted to Slack, use a [cron job](cron.md).

## Make one

1. In the calendar, press **Add**, then **Repeating Todo**.
2. Give it a title, a description if it needs one, and a board and, if the board has projects, a project under **Details**.
3. Under **Repeat**, set how often it **Repeats**, when it **Starts**, and when it **Ends** if it should.
4. Choose what happens [if one is missed](#when-you-miss-one): **Must-do** or **Skippable**.
5. Set an **Estimate**. If it has to happen at a set time, choose a **Fixed time**. If it only needs to be near one, choose a
   **Preferred time**. Otherwise the calendar finds the time.
6. Press **Save**.

A repeat has one time of day. For something you do three times a day, make three. **Add another time** saves this one and opens a
copy.

To put each Todo under a larger one, such as "Weekly report" under "Quarterly reporting", choose that Todo in the last row of
**Details**. If you close the larger Todo, the repeat pauses. Its Todos are then in the larger Todo's project, so the repeat has
none of its own.

## Put one after another

A repeat can come after another repeat or a Todo, so that each day's Todo is planned after its partner, the days still to come
included. Set it under **Order** in the editor. See [Put one Todo after another](calendar-planning.md#put-one-todo-after-another).

## When each Todo appears

Each Todo is made up to 12 hours before its day starts. Until then the calendar shows it with a dashed edge, and keeps its time free.

A Todo is due by the end of the day before the next one. A daily one is due the same day. One that repeats every Thursday has until the
end of Wednesday, so give it a fixed time if it must happen on the Thursday.

## When you miss one

| Setting | What happens |
|---|---|
| **Must-do** | It stays open and the next one is made too. The list shows, for example, **×2 overdue** |
| **Skippable** | It is skipped when the next one is due |

A must-do stops making more when it reaches its **Stack limit**, which is 5 unless you change it. It then shows as **Stack full** under
**At risk**. The waiting ones are made as you finish or skip the open ones.

A skippable Todo that is in progress or in review is left open.

## Skip one

Select its block and press **Skip this one**. The next one comes as usual.

To bring it back, open the skipped Todo and reopen it.

A repeat that **[must come after](calendar-planning.md#when-the-earlier-one-is-skipped-or-cancelled)** this one skips its Todo for
that day too.

## Change, pause or end it

Select it in the **Repeating** list, beside the grid.

- **Change it:** the change applies to Todos made from then on. Ones that already exist stay as they are. A change of **Order** is
  different: it applies at once, to open Todos too.
- **Paused:** nothing is made while this is on. When you turn it off, the days you missed are not made up.
- **Ends:** the last day one may start.
- **Delete:** ends it now, and asks whether to close the Todos that are still open. You can't bring a deleted repeat back.

## Start an agent on each one

1. In the editor, choose an **Agent**.
2. Under **Dispatch**, turn on **Start them on each one**.
3. Set a **Fixed time** if the work should start then. Without one, it starts as the day begins.

These Todos take none of your time, so they show as a line on their day and not as a block. The **Cron** page lists them too.

Things to know:

- On your personal board, only [your own agents](calendar-agents.md#agents-of-your-own) can be started.
- Saving a change never starts an agent at that moment.
- If the gateway was off when one was due, it starts when the gateway comes back. A must-do starts every one it missed, up to its stack
  limit. A skippable one starts only the current one.
- If the agent can't start, the Todo is made anyway and says why.

Each start is an ordinary agent turn and uses your AI account.

## Limits

- Changing one Todo does not change the repeat, and the other way round.
- A repeat makes nothing while its board is archived, or while you may not add Todos to that board. The list says so.
- If its project is archived, a repeat goes on making Todos, in no project, and says so.

## Related

- [Cron jobs](cron.md)
- [Plan your week](calendar-planning.md)
- [Todos](todos.md)
