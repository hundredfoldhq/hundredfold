# Agents

An agent is a role you give work to: a writer, a reviewer, a developer. Each one has a name, a place in your organisation, an
AI model and instructions that say how it should behave. You can talk to it, assign it [Todos](todos.md) and let other agents hand
it work.

Your main assistant is always there and sits at the top. Everyone else is a file: one that came with Hundredfold or a
[software team](software-team.md), or one that you or an agent wrote.

## See the organisation

Open **Organization**. The map shows your main assistant at the top, a box for each department, and lines for who reports to whom.

![The organisation map: a main assistant above boxes for the Content, Engineering, Research, General and System departments](../assets/docs/agents-map.png)

- Click an agent to see its engine, instructions and recent chats.
- Click a department's box to see its members, its Todo count and what it has spent.
- An agent shows the `emoji` from its file. To use another, open it and click the emoji; **Use the default** goes back.

The **System** department holds the Todo Dispatcher, the built-in agent that hands out Todos. You can change its model but not its
instructions.

## Create an agent

To begin with a whole group instead, add the [software team](software-team.md).

Ask your main assistant in a chat. Say what the role is for and who it reports to:

> Hire a research lead. It looks into questions I send it and answers with sources. Use Opus. It reports to you.

The assistant writes the file, and the agent appears on the map a moment later. There is no form for creating one.

You can also write the file yourself, at `~/.hundredfold/org/<department>/<name>.yaml`:

```yaml
name: research-lead
displayName: Research Lead
department: research
rank: manager
engine: claude
model: opus
persona: |
  You run research for a small publishing company.

  Answer with what you found, then how sure you are, then your sources.
  Say so when the evidence is thin. Never guess a number.

  Hand interview notes and data cleaning to the analyst.
  Ask the operator before you contact anyone outside the company.
```

The gateway picks up a new or changed file by itself. If the agent doesn't appear, look for its file name in the
[logs](logs.md): an agent with a mistake in its file is skipped and the rest still load.

## Write good instructions

The `persona` is the part that makes an agent useful. Write it as you would brief a new colleague:

- what the role is for, and what it is not for;
- what a good result looks like, and how to report it;
- what it may decide alone, and what it must ask about;
- which agents it should hand work to.

Leave out general advice such as "be helpful". Put step-by-step procedures in a [skill](skills.md), so that more than one agent can use
them.

## Edit an agent

Open **Organization**, click the agent and press **Edit**. You can change its name, rank, department, manager, engine, model, effort,
[fallback chain](fallback-chains.md), instructions and flags. Press **Save**.

A new model or effort applies to new chats. Chats that are already open keep theirs.

For anything else, edit the file.

## Decide who reports to whom

`reportsTo` names the agent's manager:

```yaml
reportsTo: research-lead
```

If you leave it out, the agent reports to the highest-ranked agent in its department who ranks above it. When there is nobody
like that, it reports to your main assistant. Agents of the same rank never report to each other unless you say so.

There are four ranks: `executive`, `manager`, `senior` and `employee`. The app shows the last one as **Agent**.

Reporting lines shape how work is [handed down](delegation.md). They also let a manager change Todos that belong to the
agents below it. They don't decide who reviews finished work: see
[Who reviews what](needs-you.md#who-reviews-what).

## Remove an agent

Ask your main assistant to remove it, or delete its file. Move its open Todos to somebody else first, and give any agents that
reported to it a new manager. Its past chats stay.

## Every setting in the file

Only `name` and `persona` are required.

| Key | What it does | Default |
|---|---|---|
| `name` | Short id in lower case with hyphens. Used in mentions and other files | Required |
| `persona` | The agent's instructions | Required |
| `displayName` | The name shown in the app | `name` |
| `emoji` | Its picture in the app, unless you pick another there | One made from its name |
| `department` | Its department | The folder the file is in |
| `rank` | `executive`, `manager`, `senior` or `employee` | `employee` |
| `reportsTo` | Its manager's `name` | Worked out from rank |
| `engine` | The [engine](engines.md) it runs on, such as `claude`, `codex` or `opencode` | `claude` |
| `model` | The model to use | `sonnet` on Claude. The engine's configured model on others |
| `effortLevel` | How hard the model thinks, such as `low`, `medium` or `high` | The engine's setting |
| `fallback` | Where its chats go at a usage limit. See [Fallback chains](fallback-chains.md) | Inherited |
| `alwaysNotify` | `false` stops its replies waking the agent that asked | `true` |
| `closeTodos` | `true` lets it close reviewed Todos | `false` |
| `mcp` | Which [tool servers](mcp-servers.md) it gets: `true` for all, `false` for none, or a list of names | All |
| `hundredfoldMcp` | Turns the built-in [company tools](mcp.md) on or off for this agent | On |
| `cliFlags` | Extra flags for the engine's command, as a list | None |
| `claudeConfigDir` | Runs its Claude chats on another [account](accounts.md) | Your own sign-in |
| `remoteHost`, `remoteUser`, `remoteCwd`, `remoteClaudeConfigDir` | Runs it on [another machine](remote-execution.md) | This machine |

### Let an agent close Todos

An agent normally hands finished work to you. With `closeTodos: true`, it can close a Todo that is **In review**, giving a reason
that is posted as a comment. It can't close its own work. Its panel on the map shows **Can close Todos**.

A line in the agent's file grants this, and nothing in a chat or a Todo does. The Release Engineer in the [software team](software-team.md) comes with it, so adding that team grants it.
To take it away, remove the line.

## Limit what an agent spends

Set a monthly cap in US dollars in `config.yaml`:

```yaml
budgets:
  employees:
    research-lead: 25.00
```

See [Spending caps](spending-caps.md) for what counts towards it.

## Related

- [The software team](software-team.md)
- [Delegation](delegation.md)
- [Departments](departments.md)
- [Skills](skills.md)
- [Engines](engines.md)
