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

## Filter by project

Once a department has a project, **Project** is in the row beside **Department**. It works like the other filters, and its values are grouped by department, each group ending in **No project**. On a department's board, or with departments ticked, it offers only theirs, and ticking a department drops the projects outside it.

To see one project, open its board from the board's name: each department lists its projects beneath it. Type in the box there to find a board or project by name.

On a project's board, **Department** and **Project** read what the board is. Ticking another project opens the department's board with your choice. A department whose name has a space has no board of its own, so **Everything** opens, filtered to it. Ticking another department opens **Everything** with it, and clears the Project filter.

A link can name a project that has been removed or that you may not see. The board then says part of it is not available, and you can untick **Not available** in the filter.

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

The address holds only the filters the board applies. A project you ticked on **Everything** stays out of the address of a department that doesn't have it, and is still ticked when you go back.

On a department's board, **Department** is already set. Ticking a second one takes you to **Everything** with your other filters kept.

If the **Department** filter you set on **Everything** leaves out a project you then choose on a department's board, or open from a link, the **Department** filter is dropped, so **Everything** doesn't come up empty.

## Keep a board in a tab, or send it

- **Open in its own tab** keeps the board as a tab beside your chats, named after what it shows. It keeps its own filters, which survive a reload. There is one tab for each board, department and project choice. Changing any of those inside the tab swaps it for the matching one.
- **Copy link** copies the board's address with the filters it applies. Whoever opens it sees only what they are allowed to read.

On a department's board both are in the **⋯** menu. On every other board they are buttons beside **New Todo**.

## Limits

- **Attention** has no filters.
- People you [share a board with](people.md) don't get the filter row. A link with filters still applies them: the board says how many Todos are showing and has **Clear filters**. Their filters aren't remembered.

## Related

- [Todos](todos.md)
- [Search and the command palette](search.md)
- For contributors: [how it works](internals/todo-board-filters.md)
