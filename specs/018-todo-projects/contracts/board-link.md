# Contract: board links, filters and tabs

| What is shown | Link | Today |
|---|---|---|
| Everything | `/todos/b/everything` | same |
| Attention | `/todos/b/attention` | same |
| One department | `/todos/b/platform` | same |
| Several departments | `/todos/b/everything?department=growth&department=platform` | same |
| One project | `/todos/b/platform:website` | falls back to Everything |
| Several projects of one department | `/todos/b/platform?project=platform:billing&project=platform:website` | shows the department |
| Several projects, any department | `/todos/b/everything?project=growth:launch&project=platform:website` | shows Everything |
| Todos in no project | `/todos/b/platform?project=platform:-` | shows the department |

- `:` may stand in a path unencoded. A department slug may not hold one, so a board segment with a colon
  is a project. The one kind of department that breaks this, an old one with a colon in its name, is
  reached through Everything, as today.
- A ref is split at its last colon. After it comes `-` or a project slug (`[a-z0-9][a-z0-9-]*`, at most 40
  characters). Before it comes any non-empty department name, such as `Customer Success`, since a department
  of any name can hold projects. A department's own link accepts only letters, digits, `.`, `_` and `-`, and
  one with any other character falls back to Everything.
- An exact match is tried before the lower-cased one. Until the departments and projects have been read, a
  link with capitals is not acted on: the board waits, and neither the address nor the remembered filters are
  rewritten. If either cannot be read, the link is taken as written, unless the other names it lower-cased.
- A board segment that holds a colon and names no project the reader may read says that the board is not
  available, with a way to Everything. It never shows Everything itself, because that would look like
  the wrong Todos.
- `project` is a filter field like the others (`docs/todo-board-filters.md`): repeated for several,
  `not.project` for "is not", at most 50 values, remembered in the browser with the rest. Unusable
  values are dropped on read; a well-formed ref that names nothing is kept, shown as "Not available",
  and can be unticked.
- An empty link, `home`, `my`, and any other text without a colon behave as today.

**Which filters a board sends**

| Board | Department filter | Project filter |
|---|---|---|
| Everything | sent | sent |
| A department | not sent, as today | only the refs in that department; with none of them, not sent |
| A project | not sent | not sent |
| Attention, a Todo's sub-Todos | as today | not sent |

Setting the Department filter to "is" some departments drops the project refs outside them; to "is not"
some, the refs inside them.

The other way round holds on a board that does not send the Department filter. Choosing a project there, or
opening a link whose Project filter names one, drops a remembered Department filter that rules out any of those
projects. A "not" Project filter chooses none, so it drops nothing. On Everything both filters show, so
neither is dropped.

**A board member** has no filter row. A member's board neither reads nor writes the remembered filters: it
applies only what its link says, shows how many Todos that leaves and offers **Clear filters**.

**Leaving a board by a chip.** The board that opens has the other filters as they are, and these two:

| From | Choice | Opens | Project filter there |
|---|---|---|---|
| A project's board | Another choice of departments, or none | Everything, with that choice | Cleared |
| A project's board | Another choice of projects | Its department's board | Exactly that choice |
| A department's board | Another choice of departments, or none | Everything, with that choice | The refs that board was applying, less any the choice rules out. Remembered refs it was not applying are dropped |

A department whose name a link cannot hold has no board of its own. Where the table opens a department's
board for one, it opens Everything with the Department filter set to that department, and no tab id names
such a department.

So a filter the reader could not see never decides what the next board shows. The new filters replace the
remembered ones, as they do today (`packages/web/src/routes/todos/board/use-board-department.ts`).

**Tabs.** A board in a tab of its own has the tab id `board:<key>`. The key is the board's link segment,
percent-encoded as in the link,
then its `department` and `project` filters when it sends any, sorted, so two people who tick the same
things in another order get the same tab. One tab per key. The tab keeps all its filters in its own state,
as a sub-Todo board's does (`packages/web/src/routes/todos/board/sub-board-tab-state.ts`). Changing the
board or those two filters inside such a tab replaces the tab, or brings the other forward when it is
already open. An older build does not know the prefix and drops the tab when it restores a layout, which
is what it does with any unknown tab (`packages/web/src/routes/chat/layout/tab-kind.ts`).
