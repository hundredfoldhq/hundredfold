# Hundredfold and Claude Code agent teams

[Agent teams](https://code.claude.com/docs/en/agent-teams) are a feature of Claude Code. One session leads, starts other Claude Code sessions as
teammates, and shares a task list with them. If you already use Claude Code, you have this without installing anything else.

So do you need Hundredfold? For one large job that you watch from start to finish, probably not. An agent team lasts as long as its session.
Hundredfold is for agents that stay: they keep their roles, their work and their history from one week to the next, and they don't all have to be
Claude.

*Checked on 22 December 2026 against the docs for Claude Code, at version 2.1.356. Its code isn't public. We did not run an agent team for this
page.*

## At a glance

| | Hundredfold | Claude Code agent teams |
|---|---|---|
| **Licence** | MIT | Part of Claude Code, which is [Anthropic's own product](https://code.claude.com/docs/en/legal-and-compliance) |
| **Runs on** | Your Mac or Linux machine, or Windows with WSL. Also [Docker](docker.md), with Claude Code and Codex only | [macOS, Linux and Windows](https://code.claude.com/docs/en/setup). Showing each teammate in its own pane needs [tmux or iTerm2](https://code.claude.com/docs/en/agent-teams#choose-a-display-mode) |
| **Install** | [Built from source](install.md) until the first release is on npm | Comes with Claude Code. It is [experimental and off by default](https://code.claude.com/docs/en/agent-teams#enable-agent-teams), and one setting turns it on |
| **Hosted version** | None | Not for agent teams. Claude Code's [projects](https://code.claude.com/docs/en/claude-projects), in public beta, run parallel sessions in Anthropic's cloud |
| **Agent tools** | [Eight](engines.md): Claude Code, Codex, Grok, Antigravity, Pi, opencode, Muse Code and Hermes | [Claude Code only](https://code.claude.com/docs/en/agents) |
| **Usage reports to the maker** | None | [On by default](https://code.claude.com/docs/en/data-usage#telemetry-services), without your code or prompts. You can turn them off |
| **Price** | Free. Your agent tools bill you as usual | Included with Claude Code, which needs [a paid plan or an API account](https://claude.com/pricing). Each teammate [uses tokens of its own](https://code.claude.com/docs/en/agent-teams#token-usage) |

## Who each one suits

**Hundredfold** suits one person with work that goes on for weeks, shared between agents that each have a job.

**Agent teams** suit a developer in a terminal who wants several Claudes on one problem now, such as a review from three angles or a bug with several
possible causes.

## What both do

- **A lead that splits the work** and gathers the results. [Hundredfold](delegation.md),
  [agent teams](https://code.claude.com/docs/en/agent-teams#start-your-first-agent-team)
- **Tasks that wait for other tasks.** [Hundredfold](todos.md),
  [agent teams](https://code.claude.com/docs/en/agent-teams#assign-and-claim-tasks)
- **Agents that write to each other**, and that you can write to directly. [Hundredfold](delegation.md#agents-messaging-each-other),
  [agent teams](https://code.claude.com/docs/en/agent-teams#talk-to-teammates-directly)
- **Roles you write once and use again.** [Hundredfold](agents.md),
  [agent teams](https://code.claude.com/docs/en/agent-teams#use-subagent-definitions-for-teammates)
- **A different model for each agent.** [Hundredfold](engines.md),
  [agent teams](https://code.claude.com/docs/en/agent-teams#specify-teammates-and-models), Claude models only

## What agent teams have that Hundredfold does not

- **Nothing to set up.** You describe the team in a sentence, in the terminal you already have open. Hundredfold is a separate program to
  [build and run](install.md).
- **Teammates that pick up work themselves.** A teammate that finishes takes
  [the next free task](https://code.claude.com/docs/en/agent-teams#assign-and-claim-tasks). In Hundredfold agents don't pick for themselves.
  You or another agent [start a Todo](todos.md#start-an-agent-on-it), or [Auto-Dispatch](auto-dispatch.md) does on its hourly check. If no
  agent is named, one is chosen for it.
- **Permission prompts.** Teammates' [questions about permission](https://code.claude.com/docs/en/agent-teams#permissions) come to the lead's session,
  where you answer them. Hundredfold's agents [run without prompts](security.md).
- **Checks that can refuse.** [A hook](https://code.claude.com/docs/en/agent-teams#enforce-quality-gates-with-hooks) can stop a task from
  being marked complete. Hundredfold's [board hooks](board-hooks.md) react to a change, and can't refuse it.
- **The rest of Claude Code, from the people who make Claude.** Outside agent teams, it has
  [a screen for background sessions](https://code.claude.com/docs/en/agent-view), [scheduled tasks](https://code.claude.com/docs/en/scheduled-tasks) and
  [messages from Telegram, Discord and iMessage](https://code.claude.com/docs/en/channels). Some of these are previews.

## What Hundredfold has that we did not find in agent teams

- **Agents that are still there tomorrow.** Each keeps [its role, manager and past chats](agents.md). A team belongs to
  [one session](https://code.claude.com/docs/en/agent-teams#limitations). When you leave and resume that session, teammates running inside
  it have stopped. For longer work, Claude Code has [projects](https://code.claude.com/docs/en/claude-projects), in public beta: one lasting
  conversation that starts sessions in the cloud.
- **More than one level.** A manager can hand work to agents who [hand it on again](delegation.md#work-goes-down-the-organisation). Teammates
  [can't start teammates of their own](https://code.claude.com/docs/en/agent-teams#limitations).
- **A board in the browser.** [Todos](todos.md) have a discussion, sub-tasks, deadlines and a review step. Only the same machine can open
  the board until you [set up access from elsewhere](behind-a-proxy.md), such as from your phone. A team's task list has
  [three states](https://code.claude.com/docs/en/agent-teams#assign-and-claim-tasks): pending, in progress and completed.
- **Other agent tools.** An agent can run on Codex, opencode or any other [engine](engines.md), beside agents on Claude.
- **Another account, model or agent tool at a usage limit.** Once you set a [fallback chain](fallback-chains.md), a chat moves to another
  account, model or agent tool, and goes back after the reset. Chats that it starts for other agents wait for the reset instead, unless you
  [change that](session-fallback-mode.md). You can add several [accounts](accounts.md) for Claude and opencode only. Claude Code
  [waits for the reset and then carries on by itself](https://code.claude.com/docs/en/interactive-mode#wait-for-a-usage-limit-to-reset), if
  you signed in with a Claude plan and leave the session open. It doesn't start that wait by itself in a teammate's session, or when the
  reset is over a day away. Its [fallback models](https://code.claude.com/docs/en/model-config#fallback-model-chains) are for a model that
  is overloaded or unavailable, not for a usage limit.
- **A monthly spending limit for each agent.** An agent [stops starting new work](spending-caps.md) at its cap. Work with no known cost doesn't
  count towards it. Claude Code's [spending limits](https://code.claude.com/docs/en/costs) are for your account or
  your organisation.
- **A calendar that plans the work.** Hundredfold [fits Todos into your week](calendar.md) around your meetings, and warns you when a
  deadline is at risk. It is off until you turn it on, and then runs an hourly job that uses your AI account. Claude Code can
  [read your calendar](https://code.claude.com/docs/en/desktop#connect-external-tools) once you connect it.

## Using both

Claude Code is one of Hundredfold's [engines](engines.md#claude-code), so your agents can already be Claude Code sessions.

Inside a Hundredfold chat, Claude's own helpers are [turned off by default](native-subagents.md), so that all the work shows up as chats
and Todos you can follow. Agent teams need the same tool, so they can't start there either. A setting turns it back on, but we haven't tried
agent teams with that setting changed.

You can still use agent teams in your own terminal for a single job, next to Hundredfold. The two don't know about each other, but they share your
Claude plan's limits.

## When to choose agent teams

Stay with Claude Code on its own if any of these is true:

- The job fits in one sitting, and you will be there while it runs.
- You want several opinions on one question, such as a review or a hard bug.
- You only use Claude, and like working in the terminal.
- You want to approve what agents do as they go.
- You don't want to run and look after another program.

## Sources

All checked on 22 December 2026. Claude Code's code isn't public, so this page rests on its docs.

- Claude Code: [website](https://claude.com/product/claude-code), [agent teams](https://code.claude.com/docs/en/agent-teams),
  [all the ways to run agents in parallel](https://code.claude.com/docs/en/agents),
  [release 2.1.356](https://github.com/anthropics/claude-code/releases/tag/v2.1.356)
- Hundredfold: the pages linked above, and [its code](https://github.com/hundredfoldhq/hundredfold)

## Related

- [How Hundredfold compares](compare.md)
- [Engine subagents](native-subagents.md)
- [What Hundredfold is](introduction.md)
- [Install and first run](install.md)
