# Hundredfold and Multica

[Multica](https://multica.ai) is a [team workspace for coding agents](https://github.com/multica-ai/multica#what-is-multica). People and agents
share one board, you assign an issue to an agent as you would to a colleague, and the agent works on a computer you connect. You can use
Multica's own cloud or host it yourself.

The main difference is how many people it is for. Multica is built for several people who share the same agents. Hundredfold is built for
one person whose agents work as an organisation, and can move work to another account or agent tool when one reaches its limit.

*Checked on 22 December 2026 against Multica v0.17.1, from its docs, release notes and code. We also ran its self-hosted server with made-up
data, but no agent connected to it.*

## At a glance

| | Hundredfold | Multica |
|---|---|---|
| **Licence** | MIT | [Its own](https://github.com/multica-ai/multica/blob/v0.17.1/LICENSE): Apache 2.0 with added conditions. Free inside your organisation. Hosting it for others, or building it into a product you sell, needs a commercial licence |
| **Runs on** | Your Mac or Linux machine, or Windows with WSL. Also [Docker](docker.md), with Claude Code and Codex only | Its server runs in [Docker or Kubernetes](https://multica.ai/docs/self-host-quickstart). Agents run on the [macOS, Windows and Linux](https://multica.ai/docs/desktop-app) computers you connect |
| **Install** | [Built from source](install.md) until the first release is on npm | [Sign up, or download the desktop app](https://github.com/multica-ai/multica#get-started) |
| **Hosted version** | None | [Yes](https://multica.ai/docs/cloud-quickstart). Agents still run on your computers |
| **Agent tools** | [Eight](engines.md): Claude Code, Codex, Grok, Antigravity, Pi, opencode, Muse Code and Hermes | [31](https://multica.ai/docs/providers), including all eight of ours, and Cursor, GitHub Copilot, Kimi, Amp and OpenClaw |
| **Usage reports to the maker** | None | A self-hosted server sends [one anonymous report a day](https://github.com/multica-ai/multica/blob/v0.17.1/SELF_HOSTING.md#anonymous-deployment-telemetry). You can turn it off |
| **Price** | Free. Your agent tools bill you as usual | [Free to host yourself](https://multica.ai/docs/billing) inside your organisation. The cloud has [free and paid plans](https://multica.ai/pricing). Your agent tools bill you as usual |

## Who each one suits

**Hundredfold** suits one person running agents on their own machine, who wants their work, chats and calendar in one place.

**Multica** suits a team that wants people and agents on the same board, with control over who may run which agent.

## What both do

- **Tasks with an owner.** A task has a status, comments, sub-tasks and other tasks that block it, and finished work waits in review.
  [Hundredfold](todos.md), [Multica](https://multica.ai/docs/issues)
- **Agents that hand work on.** In Hundredfold work goes [down the organisation](delegation.md). In Multica a
  [squad](https://multica.ai/docs/squads) has a leader that picks who does each issue.
- **Questions with options.** An agent stops and asks, and carries on with your answer.
  [Hundredfold](needs-you.md), [Multica](https://multica.ai/docs/comments#answer-an-agents-question)
- **Chat with any agent.** [Hundredfold](chats.md), [Multica](https://multica.ai/docs/chat)
- **Work on a schedule.** [Hundredfold](cron.md), [Multica](https://multica.ai/docs/autopilots)
- **Skills.** Written instructions that several agents share. [Hundredfold](skills.md), [Multica](https://multica.ai/docs/skills)
- **Agents in Slack and Telegram**, without a public address. Beyond those two, Hundredfold has [Discord and WhatsApp](connectors.md), and Multica
  has [Feishu, DingTalk, WeCom and WeChat](https://multica.ai/docs/channels).
- **Agents on several machines.** [Hundredfold](remote-execution.md) does this over SSH, for four of its eight agent tools.
  [Multica](https://multica.ai/docs/daemon-runtimes) runs a small program on each computer, and works with all of its tools.

Both also run agents without permission prompts and without a sandbox, so read [our security page](security.md) and
[Multica's security model](https://multica.ai/docs/security-model) before you start.

## What Multica has that Hundredfold does not

- **Agents a team can share.** Each agent has a setting for [who may run it](https://multica.ai/docs/agents#permissions-and-access): only its
  owner, everyone, or named people. There are [four roles](https://multica.ai/docs/members-roles), from owner to guest. In Hundredfold you can
  make somebody a [co-operator](people.md#make-a-co-operator), who has the same authority as you over everything. A collaborator on a shared
  board can add Todos and comment, but can't start the company's agents.
- **Workflows.** You choose the [steps a project's issues go through](https://multica.ai/docs/workflows), and who takes over at each one. In
  Hundredfold the columns are fixed. A [board hook](board-hooks.md) can start an agent when a Todo changes status.
- **Your Git host on the board.** Pull requests from [GitHub, GitLab, Gitea and Forgejo](https://multica.ai/docs/vcs-integration) appear on the
  issue, and merging them can close it. Hundredfold's agents use Git themselves, and a Todo only holds the link.
- **A checkout for each run.** Every run works in [its own folder](https://multica.ai/docs/security-model#what-multica-does-isolate), so two agents
  don't edit the same copy. Hundredfold leaves that to your agents.
- **Links to what an agent is running.** The issue lists the [dev servers its runs started](https://multica.ai/docs/environments), with a button
  to open or stop each one. Hundredfold has nothing like it.
- **Projects, a table and a Gantt view.** Issues can be shown in [five layouts](https://multica.ai/docs/issues#switch-views) and grouped into
  [projects](https://multica.ai/docs/projects). Hundredfold has boards, departments and sprints.

## What Hundredfold has that we did not find in Multica

- **Work that carries on past a usage limit.** Once you set a [fallback chain](fallback-chains.md), a chat moves to another account, model
  or agent tool, and goes back after the reset. Chats that it starts for other agents wait for the reset instead, unless you
  [change that](session-fallback-mode.md). You can add several [accounts](accounts.md) for Claude and opencode only. Multica
  [shows how much of each limit is left](https://multica.ai/docs/daemon-runtimes#concurrency-limits). A run that uses up its quota
  [fails](https://multica.ai/docs/tasks#failures-and-automatic-retries), and its docs say to top up or switch accounts, then retry.
- **A monthly spending limit for each agent.** An agent [stops starting new work](spending-caps.md) at its cap. Work with no known cost doesn't
  count towards it. Multica [reports what each agent and issue cost](https://multica.ai/docs/analytics).
- **A calendar that plans the work.** Hundredfold [fits Todos into your week](calendar.md) around your meetings, and warns you when a
  deadline is at risk. It is off until you turn it on, and then runs an hourly job that uses your AI account. Multica's issues have start
  and due dates, and [wakeups](https://multica.ai/docs/issue-wakeups) that bring an agent back to one at a set time. Its code lists
  [Google Calendar](https://github.com/multica-ai/multica/blob/v0.17.1/server/internal/connectedapps/catalog.go#L47) among the apps an agent
  can connect to, but we did not check whether that works on your own server.
- **An organisation chart.** [Agents have managers](agents.md#decide-who-reports-to-whom) at every level. The nearest thing in Multica is a
  squad, which has one leader.
- **The agent's own terminal.** You can open [Claude Code's or Codex's own screen](cli-terminal.md) in a chat and type into it. Multica's docs say
  it has [no terminal for each task](https://multica.ai/docs/compare/worktree-managers#when-a-worktree-manager-is-the-better-fit).
- **Spoken conversations.** [Voice mode](voice.md) works in any chat, and can use free speech models that you
  [set up yourself](voice-setup.md). It is off by default, and only the operator can use it. Multica's desktop app
  [types what you say](https://multica.ai/docs/desktop-app#voice-input), but we did not find spoken replies.

## When to choose Multica

Choose Multica if any of these is true:

- Several people need to assign work to the same agents, and not everyone should be able to run every agent.
- You want somebody else to host the board.
- Your work has fixed steps, such as development, review and testing, that hand over by themselves.
- You use Cursor, GitHub Copilot, Kimi or another tool that Hundredfold doesn't support.
- Your agents run on many computers, including Windows without WSL.

## Sources

All checked on 22 December 2026.

- Multica: [website](https://multica.ai), [docs](https://multica.ai/docs), [code and README](https://github.com/multica-ai/multica),
  [release v0.17.1](https://github.com/multica-ai/multica/releases/tag/v0.17.1)
- Hundredfold: the pages linked above, and [its code](https://github.com/hundredfoldhq/hundredfold)

## Related

- [How Hundredfold compares](compare.md)
- [What Hundredfold is](introduction.md)
- [Install and first run](install.md)
