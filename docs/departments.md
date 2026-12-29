# Departments

A department groups agents and their Todos. Each one has its own box on the organisation map and its own board. By default a
department is only a grouping: every agent can see and work on everything.

You can also close a department off, so that its agents see only their own work. That suits a side project, a client, or an
agent running on somebody else's account.

## Make a department

Create an agent in it. Ask your main assistant:

> Hire a designer in a new Design department.

Or make the folder yourself. A department is a folder in `~/.hundredfold/org/` with its agents' files inside. An optional
`department.yaml` beside them gives it a name:

```yaml
name: design              # must match the folder's name
displayName: Design
description: Shapes how the product looks.
```

The new Todos of a department get ids that start with its own letters, such as `DES-1`.

## Close a department off

There are three levels:

| Scope | Its agents | Everyone else |
|---|---|---|
| **Open** | See and work on everything | The same |
| **Scoped** | See only this department | Can read its Todos, comment on them and be assigned them |
| **Dedicated** | See only this department | Can read and comment, but not be assigned its Todos |

A bare engine with no agent is not one of a dedicated department's agents, so nothing puts it to work on that department's
Todos: not another agent's delegation, not yours, and not a [cron job](cron.md). Delegate to one of the department's agents
instead. **Dispatch** still works, because the Todo Dispatcher only hands the Todo to one of them. An `@mention` or a
[board hook](board-hooks.md) can still bring an outsider in to read and comment.

To change the level, open **Organization**, click the department's box, choose a **Scope** and press **Save scope**.

The change is refused, with a list, if it would leave a Todo with an agent that may no longer hold it. Assign those Todos to somebody else
first.

Agents in a scoped or dedicated department must run on Claude Code or opencode. opencode has [conditions](engines-opencode.md#limits):
version 2.0.32 or later, in server mode.

## What a closed department can't reach

Through Hundredfold's tools, its agents:

- see only their department's Todos, colleagues and chats. Anything else looks as if it doesn't exist;
- can hand work only to each other, though they can always answer a chat that asked them for something;
- read and write only the department's own [notes](notes.md);
- have a [memory](memory.md) store of their own, but **also recall the company's and can write to it**. Only a dedicated
  department's store is [closed to other departments' agents](memory.md#what-it-does-not-stop);
- get none of your [skills](skills.md) or [tool servers](mcp-servers.md) except those you list;
- don't get your company instructions, your configuration or the gateway's API keys.

**This is a guardrail and not a sandbox.** The agents still run as your user, with a command line. An agent that sets out to read other
files on the machine can. Don't put anything on that machine that you wouldn't trust the department's account with. To keep
work properly apart, use a separate [instance](instances.md) or machine.

## Set up a closed department

Open or create its `department.yaml`:

```yaml
name: side-project
displayName: Side project
scope: scoped
workdirs:
  - ~/Projects/side-project
skills: [review]
mcp: [search]
sharedNotes:
  - knowledge/shared/glossary.md
instructions: department
```

| Key | What it does | Default |
|---|---|---|
| `scope` | `open`, `scoped` or `dedicated` | `open` |
| `workdirs` | The folders its work is in. Each must be inside a git repository | None |
| `skills` | Skills its agents may use | None |
| `mcp` | Tool servers its agents may use | None |
| `sharedNotes` | Notes outside the department it may read | None |
| `instructions` | `department`, or `department+company` to add your company instructions | `department` |

Only `scope` and the names matter for an open department.

Write the department's own instructions in `~/.hundredfold/knowledge/departments/<name>/INSTRUCTIONS.md`. Every agent in it reads
them at the start of a chat.

The panel on the map shows what is in effect, and warns about a mistake in the file. If the file is broken or deleted, the department keeps
its last scope. To open one again, choose **Open** or write `scope: open`.

## Decide which departments Todos can use

An agent that files a Todo can name a new department, and a board for it appears. To allow only the ones you choose, list them in
`config.yaml`:

```yaml
gateway:
  todoDepartments:
    allowed: [client, platform, general]
    default: general
```

A Todo filed without a department then goes to `default`. Assigning a Todo to an agent no longer moves it to that agent's
department. Todos already in other departments stay where they are.

## Archive a department

Open its board, open the **⋯** menu and choose **Archive department…**. It leaves the menus and takes no new Todos. Its existing Todos stay
readable and keep their ids. To see it again, choose **Show archived** in the board menu, open it, and choose **Un-archive department…**.

## Limits

- [Cron jobs](cron.md) and chat apps can't use an agent in a closed department.
- To move an agent into or out of a closed department, move its file.
- Moving a Todo never changes its id.

## Related

- [Agents](agents.md)
- [Private boards](private-boards.md)
- [Memory](memory.md)
- [Run an agent on another machine](remote-execution.md)
- [Several instances](instances.md)
