# Company tools

Every agent gets a set of tools for working in your company: finding colleagues, handing over work, updating Todos. Hundredfold
provides them through its own MCP server, and they are on by default. MCP is the standard way to give an AI agent tools.

You don't need to set anything up. Ask an agent for something in plain words and it picks the tool.

To give agents other tools, such as a web browser, see [Extra tools for agents](mcp-servers.md).

## What agents can do with them

| Area | Examples |
|---|---|
| People and roles | Find an agent for a job, read who reports to whom |
| Work | Hand a Todo to an agent, start a chat with one, message another chat, stop one |
| Todos | Create, edit, comment on, label, link, assign and search Todos, and attach, replace and remove files |
| Decisions | Ask you a question with options to choose from |
| Knowledge | Search and read the files in `knowledge/` and `docs/` |
| Chats | List, read and search chats |
| Cron and cost | List jobs and their runs, read what the company has spent |
| Files and messages | Show you a file in the chat, post through a [connector](connectors.md) |
| Heartbeats | [Wake its own chat](heartbeats.md) later |

Agents get the [Notes](notes.md) tools only when you have turned Notes on, and the `memory` tool only when you have turned
[Memory](memory.md) on. They have the [calendar](calendar.md) tool unless you take
the calendar out of the app, but can change nothing on a calendar until its owner turns it on.

An agent in a [scoped department](departments.md) reaches only that department with these tools. Private boards stay out of its
reach unless it is on them. See [Private boards](private-boards.md).

## Turn them off

For everyone, in `config.yaml`:

```yaml
mcp:
  gateway:
    enabled: false
```

The [browser tool](mcp-servers.md#give-agents-a-browser) is separate, and off unless you turned it on.

For one engine:

```yaml
mcp:
  gateway:
    engines:
      grok: false
```

For one agent, in its file in `org/`:

```yaml
hundredfoldMcp: false
```

Without these tools an agent can still work and still answer you. It is told to call the gateway from its shell instead, which is
less reliable, so delegation and Todos suffer. Turning them off is not a way to confine an agent.

## Tell agents how to search your knowledge

`knowledge.guidance` adds a sentence of yours to every agent's instructions, and to the description of its search tool:

```yaml
knowledge:
  guidance: "Client facts live in knowledge/clients/. Search there before you ask."
  missHint: "Nothing found. Try the client's short name."
```

| Key | What it does |
|---|---|
| `guidance` | Added to what agents are told about searching knowledge |
| `missHint` | Shown to the agent when a search finds nothing, in place of the standard hint |

## If agents lose their tools

The gateway checks that the tools work when it starts. If the check fails, chats start without them, the gateway tries again by
itself, and you get an [alert](alerts.md) if it keeps failing. The reason is in **Activity**. Restarting the gateway checks again
at once.

To see which tools a chat has, open its inspector and look under **Skills and MCP servers**.

## Related

- [Extra tools for agents](mcp-servers.md)
- [Use Hundredfold from Claude](remote-mcp.md)
- [Delegation](delegation.md)
- [Security](security.md)
