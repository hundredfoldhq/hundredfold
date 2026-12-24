# Hundredfold and T3 Code

[T3 Code](https://t3.codes) is [one interface for the coding agents on your machines](https://github.com/pingdotgg/t3code), on the desktop, on the
web and on a phone. You start a thread at your desk, and can follow it or answer it from anywhere.

Both let you use the agent tools you already have from one place. T3 Code is built around conversations about code, and is the more polished way
to have them. Hundredfold is built around an organisation: agents with roles, a board of work that outlives any chat, and a calendar.

*Checked on 22 December 2026 against T3 Code v0.1.17, from its docs, release notes and code. We also
started its server, but no agent connected to it.*

## At a glance

| | Hundredfold | T3 Code |
|---|---|---|
| **Licence** | MIT | [MIT for the code](https://github.com/pingdotgg/t3code/blob/v0.1.17/TRADEMARK.md). A fork has to use its own name and logo |
| **Runs on** | Your Mac or Linux machine, or Windows with WSL. Also [Docker](docker.md), with Claude Code and Codex only | [macOS, Windows and Linux](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/install.md) |
| **Install** | [Built from source](install.md) until the first release is on npm | [Download the app, or one command](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/install.md) |
| **Hosted version** | None | Agents run on your machines. [T3 Connect](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/remote-access.md) is a hosted service that links them to your other devices |
| **Agent tools** | [Eight](engines.md): Claude Code, Codex, Grok, Antigravity, Pi, opencode, Muse Code and Hermes | [Claude Code, Codex, Grok, Antigravity, Pi, OpenCode, Muse Code](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/README.md#core-concepts), and also Kiro, fx and any agent that speaks the Agent Client Protocol |
| **Usage reports to the maker** | None | [On by default](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/telemetry.md), without your prompts or files. You can turn them off |
| **Price** | Free. Your agent tools bill you as usual | [Free](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/faq.md#how-much-does-t3-code-cost). Linking more than three machines through T3 Connect needs a paid account. Your agent tools bill you as usual |

## Who each one suits

**Hundredfold** suits one person who wants agents to own work, pass it to each other and report back.

**T3 Code** suits a developer who wants to talk to several coding agents, on any device, and stay close to the code.

## What both do

- **Chat with several agent tools in one place**, and change the model during a chat. [Hundredfold](chats.md),
  [T3 Code](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/README.md)
- **An agent that hands work to another**, on a different agent tool if you like. [Hundredfold](delegation.md),
  [T3 Code](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/subagents.md)
- **Work on a schedule.** [Hundredfold](cron.md),
  [T3 Code](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/project-settings.md#scheduled-tasks-and-webhooks)
- **Terminals beside the chat.** [Hundredfold](terminals.md), [T3 Code](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/terminal.md)
- **Your remaining usage, and what the work would cost.** [Hundredfold](usage-limits.md),
  [T3 Code](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/usage.md)
- **Use from Claude and other apps.** Both can be connected to as a tool server. [Hundredfold](remote-mcp.md) works with Claude and needs a
  Cloudflare Tunnel. [T3 Code](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/outside-agents.md) also works with Codex and ChatGPT.

Both run agents without permission prompts by default. T3 Code has
[three stricter modes](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/permission-modes.md) you can choose for a thread, and Hundredfold has
none, so read [our security page](security.md) before you start.

## What T3 Code has that Hundredfold does not

- **Apps to download, for every device.** There are installers for all three desktop systems, and
  [phone apps](https://github.com/pingdotgg/t3code#phone) in both app stores. Hundredfold's web app works on a phone, but you
  [build its apps from source](desktop-and-mobile.md).
- **Easy access from outside.** You sign in to T3 Connect on two devices and they
  [find each other](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/remote-access.md#t3-connect-recommended). With Hundredfold you
  [set up a private network or a tunnel](behind-a-proxy.md) yourself.
- **A place to review code.** T3 Code shows [the changes from each turn](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/diffs.md), takes
  comments on a line, and can commit, push and [open a pull request](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/source-control.md).
  Hundredfold [shows the edits an agent made](chat-tool-detail.md) in a chat, and has no code editor and no screen for reviewing a branch.
- **A separate copy for each thread.** A thread can work in
  [its own git worktree](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/README.md#core-concepts). Hundredfold leaves that to your agents.
- **A browser and phone simulators.** An agent can use [a browser](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/browser.md) or
  [a simulated phone](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/devices.md) while you watch. In Hundredfold you can give an agent
  [a browser tool](mcp-servers.md), but you don't share the window.
- **Your issues from GitHub, GitLab, Linear and Jira.** You can
  [read and change them](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/source-control.md) in the app. Hundredfold keeps its own Todos
  and doesn't sync with any of these.
- **Workflows written in code.** [A TypeScript file](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/workflows.md) can chain agents,
  checks and approvals, and carry on after a restart. It is one of T3 Code's Labs features, so off until you turn it on. Hundredfold has
  [board hooks](board-hooks.md), which do one thing when a Todo changes.

## What Hundredfold has that we did not find in T3 Code

- **An organisation of agents.** Each agent has [a role, instructions and a manager](agents.md), and is still there tomorrow. In T3 Code you delegate
  to [a model](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/subagents.md), in a thread made for that task.
- **A board of work.** A [Todo](todos.md) has an owner, a status, sub-tasks, a deadline and a review, and several chats can work on it. T3 Code
  organises [threads](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/thread-sidebar.md), and shows issues from your issue tracker.
- **Another account, model or agent tool at a usage limit.** Once you set a [fallback chain](fallback-chains.md), a chat moves to another
  account, model or agent tool, and goes back after the reset. Chats that it starts for other agents wait for the reset instead, unless you
  [change that](session-fallback-mode.md). You can add several [accounts](accounts.md) for Claude and opencode only. T3 Code can
  [resume the thread after the reset](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/thread-sidebar.md#usage-limits-subagents-and-thread-details).
  It supports several accounts, but
  [leaves out automatic switching on purpose](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/faq.md#can-i-add-a-bunch-of-accounts-for-one-provider),
  so as not to break a provider's terms.
- **Agents in your chat apps.** [Connectors](connectors.md) put an agent in Slack, Discord, Telegram or WhatsApp. T3 Code can start a task from
  [a webhook](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/project-settings.md#webhook-automations).
- **A calendar that plans the work.** Hundredfold [fits Todos into your week](calendar.md) around your meetings, and warns you when a
  deadline is at risk. It is off until you turn it on, and then runs an hourly job that uses your AI account. We found no calendar
  in T3 Code.
- **A monthly spending limit for each agent.** An agent [stops starting new work](spending-caps.md) at its cap. Work with no known cost doesn't
  count towards it.
- **Other people on your board.** You can [share a board](people.md), where collaborators add Todos and comment. T3 Code can
  [share one thread with a guest](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/guest-links.md) for a day, and you approve each message
  they send. That is a Labs feature too.

T3 Code can [take dictation](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/voice-input.md) and
[read a reply aloud](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/composer.md). Hundredfold can do both, and its
[voice mode](voice.md) joins them into a hands-free conversation. It is off by default, and only the operator can use it.

## When to choose T3 Code

Choose T3 Code if any of these is true:

- You want to talk to coding agents, and don't need them to own work or have roles.
- You want a phone app from an app store that reaches your computer without setting up a network.
- You want to review changes and open pull requests where you chat.
- You want an agent to ask before it runs a command.
- You want something to download today, or to run it on Windows without WSL.

## Sources

All checked on 22 December 2026.

- T3 Code: [website](https://t3.codes), [docs](https://github.com/pingdotgg/t3code/tree/v0.1.17/docs/user),
  [code and README](https://github.com/pingdotgg/t3code), [release v0.1.17](https://github.com/pingdotgg/t3code/releases/tag/v0.1.17)
- Hundredfold: the pages linked above, and [its code](https://github.com/hundredfoldhq/hundredfold)

## Related

- [How Hundredfold compares](compare.md)
- [What Hundredfold is](introduction.md)
- [Install and first run](install.md)
