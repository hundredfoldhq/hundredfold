# The Todo page

Click any Todo to open its page. It holds everything about that piece of work: what was asked, what has been said, the files,
and every chat that worked on it.

![A Todo page with its description, a decision waiting in the Comments tab, and the properties at the side](../assets/docs/todo-page.png)

The description is at the top, with tabs below it. The properties are at the side, or behind **All properties** in a narrow
window.

## Change the description

Click the description and type. It is Markdown, and it saves when you click away. Agents read the description when they start, so
put anything they must know there and not only in a comment.

## Comment, and get an agent's attention

The **Comments** tab is the conversation about this Todo. Agents post their questions, results and handovers here.

Who a comment wakes depends on how you write it:

| You write | Who gets it |
|---|---|
| A comment on its own | Nobody. It is a record |
| A comment with `@writer` in it | That agent. It answers in the chat it already has on this Todo, or in a new one |
| A **Reply** to an agent's comment | The agent that wrote the comment |

Type `@` to pick an agent from a list. Mentioning an agent asks for its help. It doesn't give it the Todo. To do that, change the
**Agent**.

You can edit or delete your own comments with the links below them.

## Attach files

Drop a file anywhere on the page, or press **+** in the comment box to send it with a comment. The **Files** tab lists them all,
including files from comments, and a click opens one.

If you attach a newer file with the same name, the list shows the new one and keeps the older version behind it.

To take a file off, press **Remove** on it and confirm. If there was an older version, that one comes back. An agent can remove or
replace the files it attached itself.

A file can be up to 25 MB, and one Todo can hold 200 MB.

## Set its properties

| Section | What is there |
|---|---|
| **Properties** | Status, priority, agent and person |
| **Labels** | The Todo's labels |
| **Dispatch** | **Dispatch** starts an agent now. **Auto-dispatch** says whether [Auto-Dispatch](auto-dispatch.md) may start it |
| **Schedule** | Start date and due date, and the [calendar](calendar.md) settings |
| **Details** | Department, parent, sprint, who created it and what it has cost |

The start date is the day before which no agent is started on it. The due date is when it should be finished.

To make a Todo part of another one, set its **Parent** under **Details**. Its own sub-Todos move with it. Take a Todo out of its sprint
first.

## See its parts

The **Sub-Todos** tab lists the Todos below this one. Press **+** to add one. With the [calendar](calendar.md) on, the repeat
button adds one that comes back on a schedule. **View as board** opens them as a board. See [Split a Todo into parts](todos.md#split-a-todo-into-parts).

## Link it to other Todos

Open the **⋯** menu and choose **Add relation**. Choose **Blocks**, **Blocked by**, **Relates to** or **Duplicates**, then search for
the other Todo. The link shows on the page, where you can also remove it. A linked Todo is listed, but you can't click through to
it yet.

With the [calendar](calendar.md) on, the same list has **Comes after** and **Must come after**, which set the
[order the work is planned in](calendar-planning.md#put-one-todo-after-another).

You can also ask an agent: "This is blocked by the pricing Todo".

A blocking link is the useful one. When a Todo is blocked because it waits for others, its card lists them, and it returns to
**To do** by itself once they are all done.

## Follow the work

- **Sessions** lists the chats that worked on this Todo, and the chats those started, as a tree. (A session is a chat.) Each says
  whether it is working, finished or failed. Click one to open it.
- **Activity** lists what happened and when: status changes, assignments, comments and dispatches.

If a chat on the Todo has gone wrong or stale, press **Detach** beside it. See
[Take a chat off a Todo](session-detach.md#take-a-chat-off-a-todo).

## Related

- [Todos](todos.md)
- [What needs you](needs-you.md)
- [View files](files.md)
- [Repeating Todos](calendar-repeating.md)
- For contributors: [how attachments work](internals/todo-attachments.md)
