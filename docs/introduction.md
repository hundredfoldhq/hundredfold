# What Hundredfold is

Hundredfold runs the AI agent tools you already use, such as Claude Code, Codex and opencode, as a company. You give agents names,
roles and managers. They work through a shared Todo board, hand work to each other, and come to you when something needs a
decision.

It adds no AI of its own. The agent tools do the thinking, on your accounts, and Hundredfold gives them structure, memory of who
owns what, and a place for you to see it all.

![The Todo board with work in each column](../assets/docs/todos-board.png)

## The parts

**The gateway** is a program that runs in the background on your machine. It starts the agent tools, stores everything, and
serves the dashboard at `http://localhost:7777`.

**Engines** are the agent tools themselves. Hundredfold supports eight. You install and sign in to at least one, and each agent can
use a different one. See [Engines](engines.md).

**Agents** are roles: a name, a job description, an engine and a manager. You start with a main assistant and add others as you
need them. See [Agents](agents.md).

**Chats** are where you talk to agents, and where you can watch them work. See [Chats](chats.md).

**Todos** hold the work. A Todo has an owner, a status, a discussion and a history, and it outlives any chat. A department can group
its Todos into [projects](projects.md). See [Todos](todos.md).

## What a day looks like

1. You tell your assistant what you want in a chat, or write it down as a Todo.
2. The assistant does it, or splits it up and hands the parts to other agents. See [Delegation](delegation.md).
3. If an agent needs a decision, it asks. The question waits in **Attention** until you answer.
4. When the work is finished, it moves to **In review**. You accept it or send it back with a comment.

While you are away, [Auto-Dispatch](auto-dispatch.md) can start work that is ready, [cron jobs](cron.md) run on schedule, and
[fallback chains](fallback-chains.md) move a chat to another account or engine when one runs out.

## Where things live

Everything is in one folder, `~/.hundredfold`, in formats you can read: YAML for agents and settings, Markdown for skills and
notes, and a local database for chats and Todos. You can edit the files yourself, ask an agent to, or use the dashboard.

| You want to change | It is in |
|---|---|
| Settings | `config.yaml`. See [Configuration](configuration.md) |
| Agents | `org/` |
| Skills, the instructions agents follow for a kind of job | `skills/`. See [Skills](skills.md) |
| Scheduled jobs | `cron/jobs.json`. See [Cron jobs](cron.md) |
| Your own apps | `apps/`. See [Custom apps](apps.md) |

## Before you start

- **It is in beta.** It changes quickly, so read [Upgrade](upgrading.md) before you move to a new version, and keep
  [backups](backups.md).
- **Agents act with your permissions.** They can run commands and change files on the machine without asking. Read
  [Security](security.md) before you connect anything important.
- **The agent tools cost what they cost.** Hundredfold is free, and each engine bills your own subscription or key.

## Next

- [Install and first run](install.md)
- [Todos](todos.md)
- [Agents](agents.md)
