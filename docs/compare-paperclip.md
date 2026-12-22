# Hundredfold and Paperclip

[Paperclip](https://paperclip.ing) is a server and web app for [running a team of AI agents as a company](https://docs.paperclip.ing/guides/welcome/what-is-paperclip/),
with an org chart, a task board and budgets. It is the closest tool to Hundredfold: both give agents roles and managers, and both use
the agent tools you already have.

They differ in who they are built for. Paperclip has more controls for a team and its spending. Hundredfold is built around one
person's day, and can keep work moving when an account reaches its limit.

*Checked on 22 December 2026 against Paperclip v2026.1221.0, from its docs and README. We did not run it.*

## At a glance

| | Hundredfold | Paperclip |
|---|---|---|
| **Licence** | MIT | [MIT](https://github.com/paperclipai/paperclip/blob/master/LICENSE) |
| **Runs on** | Your Mac or Linux machine, or Windows with WSL. Also [Docker](docker.md) | [macOS, Linux or Windows](https://docs.paperclip.ing/guides/welcome/what-is-paperclip/), with Node.js 24. Also [Docker](https://docs.paperclip.ing/reference/deploy/docker/) |
| **Install** | [Built from source](install.md) until the first release is on npm. Your agent can do it | [One command](https://docs.paperclip.ing/guides/getting-started/installation/) |
| **Hosted version** | None | [A waitlist](https://paperclip.ing/waitlist/) |
| **Agent tools** | [Eight](engines.md): Claude Code, Codex, Grok, Antigravity, Pi, opencode, Muse Code and Hermes | [Claude Code, Codex, Grok, Antigravity, Pi, OpenCode and Hermes](https://docs.paperclip.ing/reference/adapters/overview/), and also Gemini CLI, Cursor, Kimi Code, [GitHub Copilot](https://docs.paperclip.ing/guides/org/agent-adapters/), OpenClaw, and your own script or web service |
| **Usage reports to the maker** | None | [Anonymous, on by default](https://github.com/paperclipai/paperclip#telemetry). You can turn them off |
| **Price** | Free. Your agent tools bill you as usual | [Free to run yourself](https://github.com/paperclipai/paperclip#quickstart). Your agent tools bill you as usual |

## Who each one suits

**Hundredfold** suits one person running agents on their own machine, who wants their work, chats and calendar in one place.

**Paperclip** suits a team that shares a set of agents, or anyone who needs firm budgets, sign-off steps and several separate companies
in one place.

## What both do

- **An organisation of agents.** Each agent has a role and a manager, and work is handed down.
  [Hundredfold](agents.md), [Paperclip](https://docs.paperclip.ing/guides/org/org-structure/)
- **Tasks with an owner.** A task has a status, comments, sub-tasks and other tasks that block it, and it can wait in review.
  [Hundredfold](todos.md), [Paperclip](https://docs.paperclip.ing/guides/day-to-day/issues/)
- **One list of what needs you.** An agent can ask a question with options, and you answer it there.
  [Hundredfold](needs-you.md), [Paperclip](https://docs.paperclip.ing/guides/day-to-day/decisions/)
- **Chat with any agent.** [Hundredfold](chats.md), [Paperclip](https://docs.paperclip.ing/experimental/agent-chat/)
- **Work on a schedule.** [Hundredfold](cron.md), [Paperclip](https://docs.paperclip.ing/guides/projects-workflow/routines/)
- **Skills.** Written instructions that several agents share.
  [Hundredfold](skills.md), [Paperclip](https://docs.paperclip.ing/guides/org/skills/)
- **A monthly spending limit for each agent.** [Hundredfold](spending-caps.md),
  [Paperclip](https://docs.paperclip.ing/guides/day-to-day/costs/)

Both also run agents without permission prompts by default, so read [our security page](security.md) and
[Paperclip's note on it](https://docs.paperclip.ing/guides/org/agent-adapters/) before you start.

## What Paperclip has that Hundredfold does not

- **Budgets for a company and a project.** Paperclip [warns at 80% and pauses at 100%](https://docs.paperclip.ing/guides/day-to-day/costs/),
  and asks for work that is already running to stop. Hundredfold has a cap for each agent only. You set it in a file, and a reply that has
  started finishes.
- **Review and approval steps that are enforced.** You can [name a reviewer and an approver on a task](https://docs.paperclip.ing/guides/power/execution-policy/),
  and an agent can't close the task without them. In Hundredfold a finished Todo goes to you, or to the agent that owns the Todo above it.
- **People who share the agents.** Paperclip has [four roles](https://docs.paperclip.ing/administration/roles-and-permissions/), and
  an Operator can set up agents and assign them work. In Hundredfold, people you share a board with can add Todos and comment, but can't start
  the company's agents.
- **Several companies in one server.** [Each has its own goal, agents, tasks and budget](https://docs.paperclip.ing/guides/welcome/key-concepts/).
  Hundredfold needs a [separate instance](instances.md) for each.
- **A catalogue of app connections.** Paperclip connects agents to [apps such as Notion and Linear](https://docs.paperclip.ing/connectors/),
  and you switch each action on or off. In Hundredfold you [add tool servers yourself](mcp-servers.md).
- **A company you can export.** [Agents, skills, projects and tasks](https://docs.paperclip.ing/guides/power/export-import/) travel as
  a package that somebody else can import. Hundredfold has [backups](backups.md), which are for restoring your own instance.
- **Separate working copies and sandboxes**, both marked experimental. A task can have
  [its own git worktree](https://docs.paperclip.ing/experimental/isolated-workspaces/), and an agent can run in
  [a sandbox](https://docs.paperclip.ing/experimental/environments/). Hundredfold leaves worktrees to your agents and has no sandbox for
  each agent.

## What Hundredfold has that we did not find in Paperclip

- **Work that carries on past a usage limit.** Once you set a [fallback chain](fallback-chains.md), a chat moves to your next account, model
  or agent tool, and goes back after the reset. Paperclip [holds the work and checks again later](https://docs.paperclip.ing/guides/org/agents/#when-a-provider-usage-limit-is-reached).
  Its experimental [connection pools](https://docs.paperclip.ing/experimental/task-pinned-ai-routing/) spread new tasks over several
  accounts, but a task keeps the account it started with.
- **A calendar that plans the work.** Hundredfold [fits Todos into your week](calendar.md) around your meetings, and warns you when a
  deadline is at risk. Paperclip's [Google Workspace connector](https://docs.paperclip.ing/connectors/google-workspace/) lets agents use
  your calendar. We found nothing in its docs that plans tasks into one.
- **The agent's own terminal.** You can open [Claude Code's or Codex's own screen](cli-terminal.md) in a chat and type into it, and keep
  chats, files and [terminals](terminals.md) side by side in [split panes](workspace.md).
- **Chat apps without a public address.** Hundredfold's [connectors](connectors.md) for Slack, Discord, Telegram and WhatsApp connect
  outwards from your machine. Paperclip's [chat channels](https://docs.paperclip.ing/connectors/#chat-channels-experimental) are
  experimental, and its [Slack](https://docs.paperclip.ing/connectors/slack/) and
  [Telegram](https://docs.paperclip.ing/connectors/telegram/) pages ask for a public HTTPS address. It covers Microsoft Teams and iMessage,
  which Hundredfold doesn't. We did not find WhatsApp.
- **Voice on your own machine.** [Voice mode](voice.md) works in any chat, and can use free speech models that you
  [set up yourself](voice-setup.md). Paperclip's voice is experimental and goes through [Speko](https://docs.paperclip.ing/connectors/speko/),
  which charges for it separately.

Both can be extended with your own pages, in different ways. A Hundredfold [custom app](apps.md) is one folder with no build step.
A Paperclip [plugin](https://docs.paperclip.ing/administration/plugins/) is a package you install, and its docs call plugins alpha.

## When to choose Paperclip

Choose Paperclip if any of these is true:

- Several people need to direct the same agents.
- You need a budget for the whole company or a project, not only for each agent.
- Work must pass a named reviewer or approver before it can close.
- You run several separate companies and want them in one place.
- You use Cursor, Gemini CLI, GitHub Copilot or Kimi Code, or want to connect an agent of your own.
- You want to install it with one command today, or run it on Windows without WSL.

## Sources

All checked on 22 December 2026.

- Paperclip: [website](https://paperclip.ing), [docs](https://docs.paperclip.ing), [code and README](https://github.com/paperclipai/paperclip),
  [release v2026.1221.0](https://github.com/paperclipai/paperclip/releases/tag/v2026.1221.0)
- Hundredfold: the pages linked above, and [its code](https://github.com/hundredfoldhq/hundredfold)

## Related

- [How Hundredfold compares](compare.md)
- [What Hundredfold is](introduction.md)
- [Install and first run](install.md)
