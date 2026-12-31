# Agents and your calendar

Ask an agent to change your calendar the way you would ask an assistant. You see every change it makes, and you can undo most of them.

> Keep Friday afternoon free and move what was there.

> Put four hours on the budget review before Thursday.

## What an agent can do

While the calendar is on, an agent can:

- read your calendar and the reasons blocks are where they are
- set a Todo's estimate, fixed time and other schedule fields
- place, move, pin and remove work blocks
- add Block time, Unavailable, fixed events and days off
- make, change, pause and end [repeating Todos](calendar-repeating.md), and skip one
- read, set and remove [what a Todo or a repeat comes after](calendar-planning.md#put-one-todo-after-another)
- turn a Google event into a Todo, unlink it or ignore it
- start a scheduler run, or plan again from now

An agent cannot turn a calendar on. It can change your [settings](calendar-settings.md) only when it is working for you, for example in
a chat you started.

An estimate from an agent is a guess, shown with a `~`, until it is confirmed.

## See and undo what it did

Press the scheduler's button, then **History** and **Recent changes**. Each change has the agent's name, the reason it gave and, for most
changes, **Undo**.

## Which agents can use your calendar

| Calendar | Agents that can use it |
|---|---|
| The operator's | Every agent, except in a [scoped department](departments.md) |
| A board member's | That member's own agents and their own [remote connector](remote-mcp.md) |

Most agents see your Google events as **Busy**. Only [your own agents](#agents-of-your-own) see the titles. The titles of time you
block out on the operator's calendar are open to every agent that can use it, so give a private appointment a neutral title.

An agent that was started on a Todo can set that Todo's own schedule, whoever's calendar it is on.

## Ask your planner

Turning on the calendar makes an agent for you called **Planner**. It runs your scheduler, and you can chat with it:

> Why did the budget review move to Thursday?

Open the chat from **Settings > Calendar**, under **Scheduler**, with **Chat with it**. It answers from the record of each change.

If your calendar was on before the planner existed, press **Add the planner** in the same place. To stop using it, remove it on your
personal board. The scheduler then runs without an agent.

A board member gets no planner. They can [choose one of their own agents](calendar-privacy.md#choose-an-agent-for-a-member-scheduler)
instead.

## Agents of your own

Your personal board has agents that belong to you. They can read what you can, including the titles of your Google events.

1. Open your personal board in **Todos**.
2. Press the people icon at the top. **Your agents** lists them, with the planner.
3. Press **Add an agent**, and give it a name, what it does, an engine and a model.

Only these agents can be given a Todo on your personal board. See [Private boards](private-boards.md).

## After an agent reads something private

Google events and Todos on a private board count as private. Once an agent has read one:

- **Its chat is closed to others.** Only people on that board can open the chat. The same goes for chats it starts from there.
- **What it writes is not hidden.** A title, note or comment it writes is shown as written to everyone who can read that place.

The agent is told to keep what it read to itself, but the gateway does not check its words. Don't ask an agent that has read something
private to write where others can read it, unless you are happy for them to see it.

## Start something when the calendar changes

A [board hook](board-hooks.md) can start an agent, run a command or send a message when the operator's calendar changes, for example when
a Todo becomes at risk.

## Related

- [Calendar privacy](calendar-privacy.md)
- [The scheduler](calendar-scheduler.md)
- [Private boards](private-boards.md)
