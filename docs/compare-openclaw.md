# Hundredfold and OpenClaw

[OpenClaw](https://openclaw.ai) is [an open-source assistant that runs on your own computer](https://github.com/openclaw/openclaw/blob/v2026.12.18/README.md)
and answers in the chat apps you already use. It can run one agent or several, for one person or a team.

OpenClaw starts from the conversation: an assistant you can reach anywhere. Hundredfold starts from the work: agents with roles and managers, and
a board that shows who owns what. If you want an assistant in your pocket, OpenClaw does far more. If you want a group of agents to share out work and
hand it back for review, that is what Hundredfold is for.

*Checked on 22 December 2026 against OpenClaw 2026.12.18, from its docs, release notes and code. We also installed it in a container and set up its
team of four agents, with no AI model connected.*

## At a glance

| | Hundredfold | OpenClaw |
|---|---|---|
| **Licence** | MIT | [MIT](https://github.com/openclaw/openclaw/blob/v2026.12.18/LICENSE) |
| **Runs on** | Your Mac or Linux machine, or Windows with WSL. Also [Docker](docker.md), with Claude Code and Codex only | [macOS, Linux and Windows](https://docs.openclaw.ai/platforms), and [Docker](https://docs.openclaw.ai/install) |
| **Install** | [Built from source](install.md) until the first release is on npm | [One command](https://docs.openclaw.ai/install) |
| **Hosted version** | None | [None](https://github.com/openclaw/openclaw/blob/v2026.12.18/README.md) |
| **Agent tools** | [Eight](engines.md): Claude Code, Codex, Grok, Antigravity, Pi, opencode, Muse Code and Hermes | [Its own agent](https://docs.openclaw.ai/concepts/agent-runtimes), with most model providers. It can also run on Claude Code, Codex, GitHub Copilot or Muse Code, and [start others](https://docs.openclaw.ai/tools/acp-agents) such as Cursor and OpenCode |
| **Usage reports to the maker** | None | [A daily update check](https://docs.openclaw.ai/gateway/telemetry), on by default, sends your version and system. Statistics about features are off until you turn them on |
| **Price** | Free. Your agent tools bill you as usual | [Free](https://github.com/openclaw/openclaw/blob/v2026.12.18/README.md). Your model provider bills you as usual |

## Who each one suits

**Hundredfold** suits one person who already pays for tools such as Claude Code or Codex, and wants them to work as an organisation.

**OpenClaw** suits anyone who wants a personal assistant in their chat apps and on their phone, or a team that wants to share one.

## What both do

- **Several lasting agents**, each with its own instructions and history. [Hundredfold](agents.md),
  [OpenClaw](https://docs.openclaw.ai/concepts/multi-agent)
- **Agents that hand work to each other** and get the result back. [Hundredfold](delegation.md),
  [OpenClaw](https://docs.openclaw.ai/tools/subagents)
- **Agents in Slack, Discord, Telegram and WhatsApp.** [Hundredfold](connectors.md), [OpenClaw](https://docs.openclaw.ai/channels)
- **Switching account or model at a limit.** Hundredfold does it once you set [a fallback chain](fallback-chains.md), but chats that an
  agent starts for others wait for the reset, unless you [change that](session-fallback-mode.md). OpenClaw
  [tries your other sign-ins for the provider, then your fallback models](https://docs.openclaw.ai/concepts/model-failover).
- **Questions with options**, which the agent waits on. [Hundredfold](needs-you.md), [OpenClaw](https://docs.openclaw.ai/tools/ask-user)
- **Work on a schedule.** [Hundredfold](cron.md), [OpenClaw](https://docs.openclaw.ai/automation/cron-jobs)
- **Skills.** Written instructions that several agents share. [Hundredfold](skills.md), [OpenClaw](https://docs.openclaw.ai/tools/skills)
- **Chats side by side, and a terminal.** [Hundredfold](workspace.md), [OpenClaw](https://docs.openclaw.ai/web/control-ui/panels)
- **Claude Code's and Codex's own screens.** In Hundredfold you [open one in a chat](cli-terminal.md) and type into it. OpenClaw
  [starts one in its terminal](https://docs.openclaw.ai/web/control-ui/sessions-and-sidebar#start-a-native-coding-cli), apart from its own chats.
- **Hands-free voice.** [Hundredfold](voice.md), in the browser and on Android, off by default and for the operator only.
  [OpenClaw](https://docs.openclaw.ai/nodes/talk), in the browser and in its phone, Mac and Apple Watch apps

Agents in both can run commands on your machine. Hundredfold has no sandbox for each agent, and OpenClaw's is
[off by default](https://docs.openclaw.ai/gateway/sandboxing), so read [our security page](security.md) and
[OpenClaw's](https://docs.openclaw.ai/gateway/security) before you start.

## What OpenClaw has that Hundredfold does not

- **An agent of its own.** OpenClaw works with
  [a model provider's key or a model on your machine](https://docs.openclaw.ai/concepts/model-providers), with no other agent tool
  installed. Hundredfold adds no AI of its own, and needs at least one [engine](engines.md).
- **Many more chat apps.** It has [over 30](https://docs.openclaw.ai/channels), including iMessage, Signal, Microsoft Teams, Google Chat and
  Matrix. Hundredfold has four.
- **Apps on your devices.** There are [apps for phones and computers](https://docs.openclaw.ai/platforms) that let the assistant use the
  camera, screen or location when you allow it. Hundredfold's web app works on a phone, but you
  [build its apps from source](desktop-and-mobile.md), and they don't do this.
- **Memory that builds up.** OpenClaw [writes down what it learns](https://docs.openclaw.ai/concepts/memory) about you and your work, and looks it up
  later. In Hundredfold you can turn on [notes](notes.md), which you and your agents share, and each engine has whatever memory it comes with.
- **Sandboxes.** Tools can run in [a container or on another machine](https://docs.openclaw.ai/gateway/sandboxing), with different rules for each
  agent. Hundredfold's [Docker image](docker.md) puts all of the agents in one container.
- **Roles for a team that shares it.** [Named roles](https://docs.openclaw.ai/start/multiplayer) limit what each person can do, and you can invite
  somebody to one conversation. In Hundredfold a [co-operator](people.md#make-a-co-operator) has the same authority as you over everything, and
  a collaborator on a shared board can't start the company's agents.
- **A large catalogue of add-ons.** [Plugins](https://docs.openclaw.ai/plugins) and [skills](https://clawhub.ai) add channels, models and tools.
  Hundredfold can install [skills from a public registry](skills.md), and you can write [custom apps](apps.md).

## What Hundredfold has that we did not find in OpenClaw

- **An organisation, at any size.** Every agent has [a manager and a department](agents.md), and you see them on a map. OpenClaw has
  [a ready-made team](https://docs.openclaw.ai/concepts/multi-agent#team-preset) of a coordinator and three specialists, who can't pass work
  further down. In a team of your own, you set [which agents each one may hand work to](https://docs.openclaw.ai/tools/subagents/thread-bound-sessions#param-agents-entries-subagents-allow-agents).
- **Work at the centre.** [Todos](todos.md) have owners, sub-tasks, deadlines, sprints and comments that wake an agent, and an
  [hourly check](auto-dispatch.md) can start what is ready. OpenClaw's board is [Workboard](https://docs.openclaw.ai/plugins/workboard), a
  plugin that is off by default. Its docs call it intentionally small.
- **A review that belongs to somebody.** A finished sub-task goes to [the agent that owns the Todo above it](needs-you.md#who-reviews-what),
  and everything else comes to you. In Workboard a finished card moves to a review column, and an agent can
  [record a check on it](https://docs.openclaw.ai/plugins/workboard#verification), but nothing waits for that.
- **A calendar that plans the work.** Hundredfold [fits Todos into your week](calendar.md) around your meetings, and warns you when a
  deadline is at risk. It is off until you turn it on, and then runs an hourly job that uses your AI account. OpenClaw can use
  your Google calendar through [a skill](https://github.com/openclaw/openclaw/blob/v2026.12.18/skills/gog/SKILL.md) that comes with it.
- **A monthly spending limit for each agent.** An agent [stops starting new work](spending-caps.md) at its cap. Work with no known cost doesn't
  count towards it. OpenClaw [shows usage and estimated cost](https://docs.openclaw.ai/concepts/usage-tracking).

## When to choose OpenClaw

Choose OpenClaw if any of these is true:

- You mostly want to talk to an assistant, from your phone or a chat app, and have it do things for you.
- You use iMessage, Signal, Microsoft Teams or another app that Hundredfold can't connect to.
- You want to use a model provider or a model on your own machine directly, without another agent tool.
- Several people will share the agents, with different permissions.
- Your agents read a lot from strangers, and you want their commands to run in a sandbox.
- You want to install it with one command today, on Windows too.

## Sources

All checked on 22 December 2026.

- OpenClaw: [website](https://openclaw.ai), [docs](https://docs.openclaw.ai), [code and README](https://github.com/openclaw/openclaw),
  [release 2026.12.18](https://github.com/openclaw/openclaw/releases/tag/v2026.12.18)
- Hundredfold: the pages linked above, and [its code](https://github.com/hundredfoldhq/hundredfold)

## Related

- [How Hundredfold compares](compare.md)
- [What Hundredfold is](introduction.md)
- [Install and first run](install.md)
