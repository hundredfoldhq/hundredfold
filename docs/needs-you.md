# What needs you

Agents get on with their work and stop only when they need something from you: a choice, a missing detail, or a look at finished
work. This page covers where those land and how to answer.

| What | Where it waits |
|---|---|
| A question with options | **Attention** on the board, the Todo itself, and the chat it was asked in |
| Work that has stopped | The **Blocked** column, and in some cases **Attention** |
| Finished work | The **In review** column |

## Open the list

Open **Todos**, click the board's name and choose **Attention**. The number beside it is how many Todos are waiting. The longest
wait comes first in each group.

![The Attention list, with a decision about when to send a newsletter and its two options](../assets/docs/needs-you-list.png)

The list holds:

- Todos waiting for a decision from you;
- blocked Todos that are assigned to you or to nobody, and blocked Todos with an `@operator` tag that you have not answered with
  a comment or a move;
- **Manager attention:** an agent's attempt failed, or a Todo has been in progress for over four hours with nothing running;
- **Recovering automatically:** work held up by a usage limit or an outage at the AI provider;
- **Deadline at risk:** Todos that no longer fit before their due date, when you use the [calendar](calendar-deadlines.md).

Two things are not on it, so check their columns on the board as well:

- finished work, which waits in **In review**;
- a Todo that is assigned to an agent and blocked with no `@operator` tag for you to answer, which waits in **Blocked**.

## Answer a decision

When an agent needs you to choose, it asks a question with two to four options. It can mark one as **Recommended** and add a
line of explanation to each.

- Click an option to send it. There is no second step, and the first answer counts.
- To say something else, type it in **Other answer** and press **Send**. The box is missing if the agent allows only its own
  options.

You can answer on the Todo, in **Attention** or in the chat. The card shows the result everywhere.

The answer goes straight to the agent that asked, and it carries on. If the question was holding up a Todo, the Todo moves from
**Blocked** back to **In progress** by itself.

In [voice mode](voice.md), say the number or name of an option, or say "read the options". Your choice is read back to you, and
nothing is sent until you say yes. Say "cancel" to decide later.

If you move the Todo on or close it without answering, the question is withdrawn.

## Unblock a Todo

An agent that is stuck on something other than a choice writes a comment saying what it needs, and moves the Todo to **Blocked**.

1. Open the Todo and read the last comment.
2. Press **Reply** under that comment and give the agent what it asked for. Your reply wakes the agent in the chat it was already
   working in.

A reply goes to whoever wrote the comment you reply to. A new comment on its own wakes nobody, unless you mention an agent with
`@name`. Moving the Todo to another column wakes nobody either.

Some blocked Todos are waiting for other work rather than for you. The card names the Todos it is waiting for, and the Todo goes back
to **To do** when they are all done.

## Review finished work

When an agent finishes, it moves the Todo to **In review** and leaves a comment saying what it did. Open the Todo, read the comment, and look
at the **Files** tab for anything it attached.

- **Accept it:** move the Todo to **Done**.
- **Send it back:** press **Reply** under the agent's comment and say what to change. The agent picks it up in the same chat.
  Move the Todo to **In progress** so that the board shows it.

You can also tell your main assistant to close a Todo that you are happy with.

## Who reviews what

Every top-level Todo comes to you.

A sub-Todo goes to the agent assigned to the Todo directly above it, as long as that Todo is in progress or blocked. That agent
accepts the work or sends it back, and the card says whose review it is waiting for. In any other case, such as when the parent Todo is assigned to
you, the sub-Todo comes to you.

This follows the Todos and not the org chart. An agent's manager doesn't review its work unless the manager owns the parent
Todo.

Example: your editor owns "Publish the spring newsletter" and gives "Draft the lead article" to the writer. The editor reviews the
draft. You review the newsletter.

You can close any Todo yourself, including one that is waiting for an agent.

## Hear about it elsewhere

To have a message sent to Slack or another chat app when a Todo is blocked or ready for review, add a
[board hook](board-hooks.md).

## Related

- [Todos](todos.md)
- [The Todo page](todo-page.md)
- [Stalled work](stalled-work.md)
- [Agents](agents.md)
