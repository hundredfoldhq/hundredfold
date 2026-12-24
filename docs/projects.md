# Projects

A project is a named group of [Todos](todos.md) inside one department: "Website" in Platform, say, or "House move" on your own
board. A top-level Todo is in one project of its department, or in none, and its sub-Todos are wherever it is.

Departments are unchanged. A project adds a board of its own, a filter and a name on each card.

## What a project is not

- **It is not private.** Whoever can see the department can see its projects, with their names and descriptions. On a
  [private board](private-boards.md) that is the board's people and agents, and nobody else. To keep one piece of work from the
  rest of a department, put it on a private board. A chat whose brief named such a project stays with that board, even
  after its Todo has moved to another.
- **It has no members or roles.** A role on a department covers all its projects, and an agent cannot be limited to one.
- **It has no memory or notes of its own.** Agents working on its Todos use the department's, as before.
- **It does not change ids.** `PLA-12` is still `PLA-12` in a project, out of it and after a move between projects.
- **It has no sprint, budget or status of its own.** [Sprints](todos.md) cover the whole company, inside a project or not.

## Make one

On the Todos board, open the board's name and choose **New project**. You can also pick **Project** on the New Todo form or on a
Todo's page and make one from there. Give it a name of up to 80 characters that no other project of the department has, pick the
department, and add a description if you like. An agent started on one of its Todos is told the name and the description.

You can make and change projects on a department, and so can a person you have [shared it with](people.md) as an owner. Agents
cannot: ask an agent to file work in a project you made.

To rename or describe one, open its board and use the `⋯` button, then **Rename and describe…**. Old links keep working.

## Put Todos in one

- **New Todo:** choose **Project** beside **Department**. On a project's board the form starts in that project.
- **A Todo's page:** choose **Project**.
- **A card:** right-click it and choose **Move to project**. On a phone, use the card's menu.
- **An agent:** ask it to file or move work by name. See [refs](#refs).

A sub-Todo is always in its top-level Todo's project, so set it on the top one. Moving a Todo to another department takes it out of
its project, and you can choose one of the new department's as you move it. Giving a Todo in a project to an agent of another
department leaves it where it is.

The Todo's history records each change of project and who made it.

## See a project

Open the board's name: each department lists its projects beneath it. Type there to find one. A project's board has its Todos and
nothing else; a department's board has all its projects and the Todos in none, with the project on each card.

To see several projects together, tick them in the **Project** filter. They can be from different departments. See
[board filters](todo-board-filters.md#filter-by-project), which also covers opening a board in its own tab.

The [calendar](calendar.md) names a Todo's project beside its department, a [repeating Todo](calendar-repeating.md) can make its
Todos in one, and the rules you write for your calendar can name it.

## Archive one

Open its board, then `⋯` and **Archive project…**. An archived project leaves the pickers and takes no new Todos. Everything in it
stays and keeps working, and you can un-archive it at any time. If it still has open Todos you are asked first. Projects cannot be
deleted, and an archived one keeps its name.

## Refs

A ref is the written form of a place:

| Ref | Means |
|---|---|
| `platform` | the Platform department |
| `platform:website` | the Website project in it |
| `platform:-` | the Todos in Platform that are in no project |

The part after the colon is the project's **slug**, a short form of the first name it was given: "Website redesign" becomes
`website-redesign`. Renaming a project keeps its slug. Agents give a ref wherever they would give a department, and the HTTP API takes
one in the same places.

A new department's name cannot hold a colon.

## Links

A board's address holds what it shows:

- `/todos/b/platform:website` is one project.
- `/todos/b/platform?project=platform:website&project=platform:billing` is two of one department.
- `/todos/b/everything?project=platform:website&project=growth:launch` is two departments' projects.

**Copy link** gives that address. Whoever opens it sees only what they may read; for the rest the board says that part is not
available, whether it was removed or is not theirs to see.

**A link shows its slugs.** Anyone you send it to can read the department's and the project's slugs in the address, even if they
cannot open the board. A slug comes from the project's first name, so do not name a project with words you would not send.

## Related

- [Todos](todos.md)
- [Board filters](todo-board-filters.md)
- [Private boards](private-boards.md)
- [Departments](departments.md)
