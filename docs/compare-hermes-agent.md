# Hundredfold and Hermes Agent

[Hermes Agent](https://hermesagent.com) is [an open-source agent from Nous Research](https://github.com/NousResearch/hermes-agent) that remembers
what it learns and writes its own skills. It runs on your computer or a server, answers in chat apps, and can run as several named agents that share a
task board.

You don't have to choose. Hermes is an agent, and Hundredfold runs agents: it is one of our eight [engines](engines-hermes.md). The
question is whether you want everything done by Hermes, or an organisation where Hermes works beside Claude Code, Codex and others.

*Checked on 22 December 2026 against Hermes Agent v1.0.8, from its docs, release notes and code. We also
tried its task board in a container, with no AI model connected.*

## At a glance

| | Hundredfold | Hermes Agent |
|---|---|---|
| **Licence** | MIT | [MIT](https://github.com/NousResearch/hermes-agent/blob/v1.0.8/LICENSE) |
| **Runs on** | Your Mac or Linux machine, or Windows with WSL. Also [Docker](docker.md), with Claude Code and Codex only | [macOS, Linux and Windows](https://github.com/NousResearch/hermes-agent/blob/v1.0.8/README.md#quick-install), and [Docker](https://hermesagent.com/docs/user-guide/docker) |
| **Install** | [Built from source](install.md) until the first release is on npm | [One command](https://github.com/NousResearch/hermes-agent/blob/v1.0.8/README.md#quick-install), or a [desktop app](https://hermesagent.com/desktop) |
| **Hosted version** | None | [Hermes Cloud](https://hermesagent.com/docs/user-guide/mobile), from Nous Research |
| **Agent tools** | [Eight](engines.md): Claude Code, Codex, Grok, Antigravity, Pi, opencode, Muse Code and Hermes | [Its own agent](https://hermesagent.com/docs/integrations/providers), with most model providers. You can choose to run OpenAI models [through Codex](https://hermesagent.com/docs/user-guide/features/codex-app-server-runtime) |
| **Usage reports to the maker** | None | [Off until you agree to them](https://github.com/NousResearch/hermes-agent/blob/v1.0.8/hermes_cli/config_defaults.py#L2268) |
| **Price** | Free. Your agent tools bill you as usual | Free to run yourself. [Your model provider bills you](https://hermesagent.com/docs/integrations/providers), or you can subscribe to Nous Research's own service |

## Who each one suits

**Hundredfold** suits one person who uses more than one agent tool, and wants them to share an organisation, a board and a calendar.

**Hermes Agent** suits one person who wants an assistant that learns how they work, on whichever model they like.

## What both do

- **Several lasting agents**, each with its own instructions. [Hundredfold](agents.md),
  [Hermes](https://hermesagent.com/docs/user-guide/bot-mode). (Hermes used to call these profiles.)
- **A board that agents work from.** A task has an owner, comments and other tasks that block it, and it can wait for a review.
  [Hundredfold](todos.md), [Hermes](https://hermesagent.com/docs/user-guide/features/kanban)
- **Agents that hand work to each other.** [Hundredfold](delegation.md),
  [Hermes](https://hermesagent.com/docs/user-guide/features/delegation)
- **Agents in Slack, Discord, Telegram and WhatsApp.** [Hundredfold](connectors.md), [Hermes](https://hermesagent.com/docs/user-guide/messaging)
- **Switching at a limit.** Hundredfold moves a chat to another account, model or agent tool, once you set
  [a fallback chain](fallback-chains.md), but chats that an agent starts for others wait for the reset, unless you
  [change that](session-fallback-mode.md). Hermes moves to
  [another key for the same provider](https://hermesagent.com/docs/user-guide/features/credential-pools), then to
  [another provider and model](https://hermesagent.com/docs/user-guide/features/fallback-providers).
- **Your ChatGPT or Claude plan.** Hundredfold uses either through [Codex or Claude Code](engines.md). Hermes can use a ChatGPT plan
  [by signing in](https://hermesagent.com/docs/integrations/providers) or
  [through Codex](https://hermesagent.com/docs/user-guide/features/codex-app-server-runtime), and a Claude plan with
  [a plugin its makers call experimental](https://github.com/NousResearch/hermes-agent/blob/v1.0.8/plugin-catalog/claude-subscription-directsdk.yaml).
  Without the plugin it [needs Claude Max and extra credits you have bought](https://hermesagent.com/docs/integrations/providers), and
  doesn't use the plan's allowance.
- **Work on a schedule.** [Hundredfold](cron.md), [Hermes](https://hermesagent.com/docs/user-guide/features/cron)
- **Hands-free voice**, with free speech models on your own machine if you like. [Hundredfold](voice.md), off by default and for the operator only.
  [Hermes](https://hermesagent.com/docs/user-guide/features/voice-mode)

## What Hermes Agent has that Hundredfold does not

- **An agent that learns.** Hermes keeps [a memory](https://hermesagent.com/docs/user-guide/features/memory) of you and your work, and
  [writes and improves its own skills](https://hermesagent.com/docs/user-guide/features/skills). Hundredfold adds no AI of its own: you
  write its [skills](skills.md), and can turn on [notes](notes.md) that you and your agents share. Each engine has whatever memory it comes
  with.
- **Many more chat apps.** Hermes also works with
  [Signal, email, SMS, Matrix, Microsoft Teams, iMessage and others](https://hermesagent.com/docs/user-guide/messaging). Hundredfold has
  four.
- **Group chats between agents.** Several can
  [talk something through together](https://hermesagent.com/docs/user-guide/bot-mode#groups-and-group-chats). In Hundredfold, agents write
  to each other one at a time.
- **Sandboxes.** Commands can run in [Docker, over SSH or in a cloud sandbox](https://hermesagent.com/docs/user-guide/configuration) instead
  of on your machine, and Hermes [checks risky ones first](https://hermesagent.com/docs/user-guide/security), refusing some and asking you
  about others. Hundredfold's agents [run without prompts](security.md), and it has no sandbox for each agent.
- **Rough ideas split into tasks for you.** Put a card in the first column and Hermes
  [breaks it down and gives out the parts](https://hermesagent.com/docs/user-guide/features/kanban#auto-vs-manual-orchestration). In
  Hundredfold you ask an agent to do that.
- **Apps to download.** There is [a desktop app](https://hermesagent.com/docs/user-guide/desktop) and
  [a phone app](https://hermesagent.com/docs/user-guide/mobile). Hundredfold's web app works on a phone, but you
  [build its apps from source](desktop-and-mobile.md).

## What Hundredfold has that we did not find in Hermes Agent

- **Different agent tools on one board.** Any agent can run on Claude Code, Codex or another [engine](engines.md), and still have a role and Todos.
  On Hermes's board every worker is a Hermes agent. Its docs say that adding Claude Code or another tool is
  [not yet a paved path](https://hermesagent.com/docs/user-guide/features/kanban-worker-lanes#adding-an-external-cli-worker-lane). A Hermes agent can
  [pass coding to Claude Code or Codex](https://hermesagent.com/docs/reference/skills-catalog) with a skill that comes with it.
- **An organisation chart.** [Agents have managers](agents.md#decide-who-reports-to-whom), and a sub-task's review goes to
  [the agent that owns the Todo above it](needs-you.md#who-reviews-what). Hermes's docs leave
  [org charts and budgets](https://hermesagent.com/docs/user-guide/features/kanban#scope-boundary) out of its board on purpose.
- **A monthly spending limit for each agent.** An agent [stops starting new work](spending-caps.md) at its cap. Work with no known cost doesn't
  count towards it.
- **A calendar that plans the work.** Hundredfold [fits Todos into your week](calendar.md) around your meetings, and warns you when a
  deadline is at risk. It is off until you turn it on, and then runs an hourly job that uses your AI account. Hermes can read and change
  [your Google calendar](https://hermesagent.com/docs/user-guide/skills/google-workspace).
- **Other people on your board.** You can [share a board](people.md), where collaborators add Todos and comment. Other people can
  [message a Hermes agent](https://hermesagent.com/docs/user-guide/messaging) in a chat app if you allow them, but
  [everyone who signs in to its web app acts as you](https://hermesagent.com/docs/user-guide/features/webapp-auth).

## Using both

Install Hermes and choose a model in it, then pick **Hermes** as the engine for any agent or chat. See [Hermes](engines-hermes.md).

- **What you get.** That agent has a role, a manager and Todos like any other, and can pass work to agents on Claude Code or Codex. Hermes keeps
  its own memory and skills.
- **What stays separate.** Hermes's own board, named agents, schedules and chat apps don't appear in Hundredfold. Use one board or the
  other, or you will have two lists of work.
- **What doesn't work.** A Hermes agent has no effort setting, can't run [on another machine](remote-execution.md) or in a
  [scoped department](departments.md), and shows no usage on the Engines page.

## When to choose Hermes Agent

Choose Hermes Agent on its own if any of these is true:

- You want one assistant that gets to know you, more than a group of agents.
- You want to pick any model, including one on your own machine, without installing another agent tool.
- You want your agent in Signal, email, Teams or another app that Hundredfold can't connect to.
- You want commands to run in a sandbox, or to be checked before they run.
- You want to install it with one command today, on Windows too, or have it hosted for you.

## Sources

All checked on 22 December 2026.

- Hermes Agent: [website](https://hermesagent.com), [docs](https://hermesagent.com/docs),
  [code and README](https://github.com/NousResearch/hermes-agent),
  [release v1.0.8](https://github.com/NousResearch/hermes-agent/releases/tag/v1.0.8)
- Hundredfold: the pages linked above, and [its code](https://github.com/hundredfoldhq/hundredfold)

## Related

- [How Hundredfold compares](compare.md)
- [Hermes as an engine](engines-hermes.md)
- [What Hundredfold is](introduction.md)
- [Install and first run](install.md)
