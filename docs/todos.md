# Todos

A Todo is a piece of work with an owner: an agent, or you. The board shows what is waiting, what is being worked on, what is stuck
and what is ready for you to look at.

Use a Todo when the work should leave a record, needs a check at the end, or will outlast one chat. For a quick question, ask
an agent in a [chat](chats.md).

![The Todos board, with cards in the To do, Blocked, In progress and In review columns](../assets/docs/todos-board.png)

## Read the board

Open **Todos**. The board's name is a menu: choose **Everything**, one department, or **Attention**, which lists
work that [needs you](needs-you.md). Where departments have projects, the menu lists them beneath each department:
open one for a board of its own. A card names its project wherever the board shows more than that one.
See [Projects](projects.md) for what they are.

Make a project from the same menu, and rename or archive it from the `⋯` on its own board; that is for you and for
a department's owner. Put a Todo in one from **Project** on the New Todo form, on the Todo's page, or with **Move to
project** on its card. A sub-Todo is always in its top-level Todo's project.

| Column | What is in it |
|---|---|
| **To do** | Not started. It may already have an owner |
| **Blocked** | Stopped until somebody or something else moves |
| **In progress** | Being worked on |
| **In review** | Finished, and waiting to be checked |
| **Closed** | Done and cancelled Todos, folded into a strip at the side. Click it to open it |

Each card shows the Todo's id, the person and the agent on it, its priority, its sprint and what it has cost so far. `0/3` means
none of its three sub-Todos is done.

To move a card, drag it, or click the status circle beside its title and choose a status. You can also right-click the card and choose **Move to**. On a
phone, tap the circle or use the move button on the card. Moving a card
starts nothing, even into **In progress**. Use **Dispatch** for that.

## Create a Todo

1. Press **New Todo**.
2. Give it a title. In the description, say what the agent needs to know and what finished looks like.
3. Choose an **Agent**. Leave it empty if you want one picked for you when the work starts.
4. Set the department, priority, due date, labels or sprint if you use them, then press **Create todo**.

You can also ask any agent in a chat to write the Todo for you.

A last line such as "Done when: the page is live and proofread" is worth writing every time. The agent works towards it, and you
check against it.

A Todo has two places for a name. **Agent** is who does the work. **Person** is who is responsible for it: you, or somebody you
[share the board with](people.md). To change either one, click its circle on the card.

The letters in an id, such as `CON-12`, come from the department the Todo was created in. The id stays the same if the Todo moves.

## Start an agent on it

Giving a Todo to an agent doesn't start it. You choose when that happens.

### Now

Right-click the card and choose **Dispatch**, or open the Todo and press **Dispatch**.

A built-in agent, the Todo Dispatcher, reads the Todo and hands it to the agent you chose. If you chose nobody, it picks the agent
that fits best and says why in a comment. The Todo then moves to **In progress**.

### Later

- **At a time:** right-click the card and choose **Dispatch later**, then one of the suggested times or **Pick date & time…**.
- **When it is ready:** do nothing. [Auto-Dispatch](auto-dispatch.md) looks at the board every hour, and starts work that
  is ready when you have usage to spare.
- **Not before a date:** set a start date in the Todo's **Schedule** section. Until then **Dispatch** is refused and
  Auto-Dispatch leaves it alone.

### Never

Right-click the card and choose **Turn auto-dispatch off**. Auto-Dispatch then skips that Todo, and its card shows a pause
mark. **Dispatch** still works. Use this for work you will do yourself.

## Finish a Todo

An agent moves its finished work to **In review** and writes a comment saying what it did. You read it, then move the Todo to **Done** or
send it back. See [Review finished work](needs-you.md#review-finished-work).

If you are the operator and move a card to **Done** from its menu by mistake, press **Undo** on the message at the foot of the
board. It stays for a few seconds.

If a Todo still has open sub-Todos, the menu says how many moving it to **Done** will close with it. You can't cancel a Todo until its
sub-Todos are closed.

There is no delete. Move a Todo you no longer want to **Cancelled**. To bring a closed one back, move it to **To do** or
**In review**.

## Split a Todo into parts

Open the Todo and press **+** beside **Sub-Todos**. Each part is a Todo of its own, with its own agent and status. Parts can have
parts, up to three levels down. Agents split large Todos in the same way.

Make a part only when somebody could take it and finish it separately. Steps belong in the description.

The board lists top-level Todos. To see the parts:

- click the count on a card to unfold them;
- turn on **Show sub-Todos** to put every part on the board as a card. Press the parent's name on a card to move the part elsewhere;
- right-click a card and choose **View as board** to open its parts as a board. **Children** shows the first level and
  **All levels** shows everything below it.

## Say what comes first

With the [calendar](calendar.md) on, a Todo can come after another, and a **Blocked by** link counts when time is planned. See
[Put one Todo after another](calendar-planning.md#put-one-todo-after-another).

## Work in sprints

A sprint is a named group of Todos you plan to finish together. Sprints are optional, and one runs at a time.

1. Click the **Sprint** filter and choose **Manage sprints…**. Name the sprint and press **Create**. Dates and a goal are
   optional.
2. Press **Start**.
3. Add Todos to it from a card's right-click menu, under **Sprint**.
4. When it is over, press **Complete…** and choose where the unfinished Todos go: a planned sprint, a new one, or no sprint.

While a sprint is running, every new top-level Todo joins it unless you choose **No sprint**. Sub-Todos follow their parent.

## Labels and priorities

Priority is **High**, **Medium**, **Low** or **None**. Set it on the Todo or when you create it.

To label a Todo, open it and press **Add label** under **Labels**, or the **+** if it has labels already. Tick the ones you want.
To make a new one, type its name, pick a colour if you like, and choose **Create**. To take a label off, press its **×**.

Names are kept in small letters with dashes, so `Needs Design` becomes `needs-design`. You can't delete a label in the app.

To narrow the board by any of these, see [Board filters](todo-board-filters.md).

## Limits

- An agent can't close a top-level Todo unless you allow it to. It hands the work to you. See
  [agents](agents.md#every-setting-in-the-file).
- An agent can't close a Todo at all while its sub-Todos are open.
- Auto-Dispatch never starts work on [private boards](private-boards.md).

## Related

- [What needs you](needs-you.md)
- [The Todo page](todo-page.md)
- [Delegation](delegation.md)
- [Auto-Dispatch](auto-dispatch.md)
- [Calendar](calendar.md)
