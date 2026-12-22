# Board filters

Filters narrow the [Todos](todos.md) board to what you want to see: one agent's work, everything due this week, all but one label.

On a computer the filters are a row above the board. On a phone they are behind **Filter**.

## Filter the board

1. Click a filter, such as **Agent**.
2. Tick one or more values. The board changes as you tick.
3. Click outside to close it.

**Department**, **Person**, **Agent**, **Label**, **Sprint**, **Start** and **Due** are always in the row. **Priority**, **Source** and
**Updated** are behind the **⋯** button.

- Values in one filter add up: two agents ticked shows the work of both.
- Different filters narrow each other: an agent and a label shows that agent's Todos with that label.
- To leave something out, open the filter and switch it from **is** to **is not**.
- To find Todos with nothing set, use **No agent**, **No person**, **No label** or **Backlog (no sprint)**.

**Clear all** removes every filter. The line under the board's name says how many Todos are showing.

To find a Todo by its words, use **Search todos** at the end of the row.

## Filter by date

| Filter | Choices |
|---|---|
| **Start** | **Can start now**, **Starts later**, **Today**, **Next 7 days**, **Next 30 days**, **No date** |
| **Due** | **Overdue**, **Today**, **Next 7 days**, **Next 30 days**, **No date** |
| **Updated** | **Today**, **This week**, **This month** |

**Start** and **Due** also take a range of your own. Leave **From** or **To** empty for an open end.

**Can start now** hides only the Todos whose start date hasn't come yet.

## Useful combinations

| To see | Set |
|---|---|
| What is late | **Due**: **Overdue** |
| Work nobody has | **Agent**: **No agent** |
| What one agent is doing this sprint | **Agent**: the agent. **Sprint**: **Active sprint** |
| Everything except chores | **Label** is not `chore` |

## Your filters are remembered

Filters stay when you reload, open another tab or change board. They are also in the page's address, so you can bookmark a view.

On a department's board, **Department** is already set. Ticking a second one takes you to **Everything** with your other filters kept.

## Limits

- **Attention** has no filters.
- People you [share a board with](people.md) don't get the filter row.

## Related

- [Todos](todos.md)
- [Search and the command palette](search.md)
- For contributors: [how it works](internals/todo-board-filters.md)
