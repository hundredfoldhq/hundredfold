# Hundredfold and Orca

[Orca](https://orca.dev) is a desktop app for [running many coding agents at once](https://github.com/stablyai/orca), each in its own copy of
your repository. It has a code editor, a screen for reviewing changes, a browser and a phone app. Its [bots](https://orca.dev/docs/bots) are
agents that keep a memory, work on a schedule and take requests from Slack, GitHub and other apps.

They start from different places. Orca starts from code: a workspace, a branch, a pull request. Hundredfold starts from an organisation: agents
with roles and managers, a board of work, and a calendar.

*Checked on 22 December 2026 against Orca v1.4.319, from its docs, release notes and code. We did not run it.*

## At a glance

| | Hundredfold | Orca |
|---|---|---|
| **Licence** | MIT | [MIT](https://github.com/stablyai/orca/blob/v1.4.319/LICENSE) |
| **Runs on** | Your Mac or Linux machine, or Windows with WSL. Also [Docker](docker.md), with Claude Code and Codex only | [macOS, Windows and Linux](https://orca.dev/docs/install), or [a server you own](https://orca.dev/docs/remote-servers) |
| **Install** | [Built from source](install.md) until the first release is on npm | [Download the app](https://orca.dev/download) |
| **Hosted version** | None | None for running agents. Slack, Discord, GitHub, Linear and webhooks reach your bots [through Orca Cloud](https://orca.dev/docs/bots/security) |
| **Agent tools** | [Eight](engines.md): Claude Code, Codex, Grok, Antigravity, Pi, opencode, Muse Code and Hermes | [Any that runs in a terminal](https://orca.dev/docs/agents/supported). Some, such as Claude Code and Codex, are more closely integrated |
| **Usage reports to the maker** | None | [On by default](https://orca.dev/docs/telemetry), under a random identifier. You can turn them off |
| **Price** | Free. Your agent tools bill you as usual | [Free](https://github.com/stablyai/orca). Your agent tools bill you as usual |

## Who each one suits

**Hundredfold** suits one person whose agents do many kinds of work, and who wants that work on a board with an owner, a deadline and a review.

**Orca** suits a developer who runs several coding agents side by side and reads their changes before merging them.

## What both do

- **Many agents at once**, in [split panes](workspace.md), with a list of [the ones that need you](needs-you.md).
  [Orca](https://orca.dev/docs/activity)
- **The agent's own terminal, or a chat.** [Hundredfold](cli-terminal.md), [Orca](https://orca.dev/docs/agents/native-chat)
- **Lasting agents that take work from chat apps.** Both work with Slack, Discord and Telegram. Hundredfold also has
  [WhatsApp](connectors.md), and Orca has [iMessage, Feishu, GitHub and Linear](https://orca.dev/docs/bots/connectors).
- **Work items with an owner.** Hundredfold has [Todos](todos.md). An Orca bot keeps [a list of items](https://orca.dev/docs/bots#talk-to-it), and
  you can give one to another bot or to yourself.
- **Work on a schedule.** [Hundredfold](cron.md), [Orca](https://orca.dev/docs/cli/automations)
- **Agents on other machines over SSH.** [Hundredfold](remote-execution.md), for four of its eight agent tools.
  [Orca](https://orca.dev/docs/ssh)
- **Your remaining usage, with several accounts.** [Hundredfold](usage-limits.md), [Orca](https://orca.dev/docs/agents/usage-tracking)

Both run agents without permission prompts by default. Orca lets you [turn the prompts back on](https://orca.dev/docs/agents/supported#permissions-default),
and Hundredfold doesn't, so read [our security page](security.md) before you start.

## What Orca has that Hundredfold does not

- **A place to review code.** You read an agent's changes, [comment on a line](https://orca.dev/docs/review/annotate-ai-diff) and send the
  comments back to it. You can then commit, open a pull request and [follow its checks](https://orca.dev/docs/review/github). Hundredfold
  [shows the edits an agent made](chat-tool-detail.md) in a chat, and has no code editor and no screen for reviewing a branch.
- **A separate copy for each task.** Orca makes [a git worktree](https://orca.dev/docs/model/worktrees) for every piece of work, so agents don't
  overwrite each other. Hundredfold leaves that to your agents.
- **A browser beside the agent.** You can [click part of a page](https://orca.dev/docs/browser/design-mode) and send it to the agent. In
  Hundredfold you can give an agent [a browser tool](mcp-servers.md), but you don't share the window.
- **Apps to download.** Orca has installers for all three desktop systems, and a [phone app](https://orca.dev/docs/mobile), in beta, in both
  app stores. Hundredfold's web app works on a phone, but you [build its apps from source](desktop-and-mobile.md).
- **GitHub and Linear issues as a starting point.** You [open a workspace from an issue](https://orca.dev/docs/review/linear). Hundredfold keeps
  its own Todos and doesn't sync with either.
- **Google Mail, Drive and Docs for a bot**, through [a Google app you set up](https://orca.dev/docs/bots/connectors). In Hundredfold you
  [add tool servers yourself](mcp-servers.md).

## What Hundredfold has that we did not find in Orca

- **An organisation of agents.** Each agent has [a role and a manager](agents.md), and larger jobs are [handed down](delegation.md) and checked on
  the way back. Orca's bots can [work together in a group](https://orca.dev/docs/bots#work-together-in-a-group) and hand code to workers.
  Its wider [orchestration commands](https://orca.dev/docs/cli/orchestration) are marked experimental.
- **A board for all of the work.** [Todos](todos.md) have sub-tasks, deadlines, sprints and a review step, whichever agent does them. Orca's items
  belong to bots.
- **Falling back to a different model or agent tool by itself.** Once you set a [fallback chain](fallback-chains.md), a chat that reaches a
  usage limit can move from Claude Code to Codex, say, and go back after the reset. Chats that it starts for other agents wait for the reset
  instead, unless you [change that](session-fallback-mode.md). In Orca you can
  [hand a chat to another agent](https://orca.dev/docs/agents/native-chat#continue-a-conversation-in-chat-or-the-terminal) yourself. By
  itself it carries on a Claude or Codex chat after the reset, and can
  [switch accounts](https://orca.dev/docs/agents/usage-tracking#multi-account-accounting) of the same agent if you turn that on.
- **A calendar that plans the work.** Hundredfold [fits Todos into your week](calendar.md) around your meetings, and warns you when a
  deadline is at risk. It is off until you turn it on, and then runs an hourly job that uses your AI account. An Orca bot can read and change
  your [Google calendar](https://orca.dev/docs/bots/connectors).
- **A monthly spending limit for each agent.** An agent [stops starting new work](spending-caps.md) at its cap. Work with no known cost doesn't
  count towards it. Orca [estimates what you have spent](https://orca.dev/docs/agents/usage-tracking).
- **Spoken conversations.** [Voice mode](voice.md) works in any chat, and can use free speech models that you
  [set up yourself](voice-setup.md). It is off by default, and only the operator can use it. Orca
  [types what you say](https://orca.dev/docs/settings#voice), but we did not find spoken replies.
- **Slack and Discord without the maker's servers.** Hundredfold's [connectors](connectors.md) go straight from your machine to the chat app. Orca's
  Telegram and iMessage connectors do too, but Slack and Discord [go through Orca Cloud](https://orca.dev/docs/bots/connectors#at-a-glance).

## When to choose Orca

Choose Orca if any of these is true:

- Most of your agents' work is code, and you read every change before it is merged.
- You often have several agents in the same repository and want each to have its own copy.
- You want an editor, a terminal, a browser and the pull request in one window.
- You use a coding agent that Hundredfold doesn't support.
- You want something to download today, on Windows too, with a phone app from an app store.

## Sources

All checked on 22 December 2026.

- Orca: [website](https://orca.dev), [docs](https://orca.dev/docs), [code and README](https://github.com/stablyai/orca),
  [release v1.4.319](https://github.com/stablyai/orca/releases/tag/v1.4.319)
- Hundredfold: the pages linked above, and [its code](https://github.com/hundredfoldhq/hundredfold)

## Related

- [How Hundredfold compares](compare.md)
- [What Hundredfold is](introduction.md)
- [Install and first run](install.md)
