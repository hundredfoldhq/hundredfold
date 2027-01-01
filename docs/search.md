# Search and the command palette

One box finds everything and runs commands. Press Ctrl+K (⌘K on a Mac), or the magnifying glass at the top of the sidebar. In
the desktop app, press Ctrl+P (⌘P).

It searches Todos, chats, notes, agents, cron jobs, skills and pages. [Custom apps](apps.md) can add their own results.

## Find something

Type a few words. Results are grouped by kind. Use the up and down arrows to move and Enter to open. The panel beside the list
shows why the result matched.

[Notes](notes.md) are found by any word in them, on the page or on the canvas: your own, those shared with you, and the
agents'. A note with a word in its title comes first, then the one changed last. The list of recent items never keeps the
title of a person's note.

For a Todo, the panel also lets you change its status or owner and leave a comment without opening it.

If you know a Todo's ID, such as `CON-1`, type it to go straight there.

## Narrow a search

![A search for survey, narrowed to blocked Todos owned by the writer](../assets/docs/search-filters.png)

Add filters to your words:

| Type | To find |
|---|---|
| `is:blocked` | Todos with a status: `backlog`, `executing`, `in_review`, `blocked`, `done` or `cancelled` |
| `@writer` | Todos and chats that belong to an agent |
| `in:research` | Todos in a department |
| `#urgent` | Todos with a label |

`survey is:blocked @writer` finds blocked Todos about the survey that the writer owns. You can use one filter of each kind.

Chats only follow the `@` filter. The other filters narrow Todos and leave the chats in the list as they are.

You can also leave the symbols out. `blocked writer` is read the same way, because both words are names the search knows. The
line under the box shows how your words were understood. Press a filter there to remove it.

If the search takes an ordinary word for a filter, press Ctrl+Enter (⌘Enter on a Mac) to search for the exact words instead.

## Run a command

Type the start of a command's name and it appears above the results. For example, `split` finds **Split Right**.

To see every command, press F1. In the desktop app, Ctrl+Shift+P (⌘⇧P) does the same. The commands you used last are at the top,
and each one shows its shortcut.

Some commands have no shortcut and are only here:

| Command | What it does |
|---|---|
| **Todo: New…** | Creates a Todo |
| **Todo: Assign…** | Gives a Todo to an agent |
| **Todo: Move…** | Changes a Todo's status |
| **Todo: Archive Done Sessions…** | Archives the chats of finished Todos. Shown while the board is open |
| **Cron: Run Now…** | Runs a [cron job](cron.md) straight away |
| **Close Other Tabs** | Closes every tab except the one in front and pinned ones |
| **Switch Gateway** | Opens the list of gateways to change to. Desktop app only |

## Limits

- For chats, search looks at the title, the first message and the ID, not at every message.
- Notes are included only when [Notes](notes.md) is turned on.

## Related

- [Keyboard shortcuts](keyboard-shortcuts.md)
- [Board filters](todo-board-filters.md)
- [Chats](chats.md)
