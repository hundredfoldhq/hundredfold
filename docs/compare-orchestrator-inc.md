# Hundredfold and Orchestrator.inc

[Orchestrator.inc](https://orchestrator.inc), also called Agent Orchestrator or AO, is a desktop app that
[takes coding tasks from an idea to a pull request that is ready to merge](https://github.com/OrchestratorInc/agent-orchestrator). You tell a
project's main agent what you want. It starts a worker for each piece, in its own copy of the repository, and sends failed checks and review comments
back to the worker that owns the branch.

It does one thing, software delivery, and automates more of it than Hundredfold does. Hundredfold covers any kind of work: agents with roles and
managers, a board, chats and a calendar.

*Checked on 22 December 2026 against Orchestrator.inc v0.16.2, from its docs, release notes and code. We also started its server version with a
made-up project, but no agent connected to it.*

## At a glance

| | Hundredfold | AO |
|---|---|---|
| **Licence** | MIT | [Apache 2.0](https://github.com/OrchestratorInc/agent-orchestrator/blob/v0.16.2/LICENSE). Its cloud is a separate service |
| **Runs on** | Your Mac or Linux machine, or Windows with WSL. Also [Docker](docker.md), with Claude Code and Codex only | [macOS, Windows and Linux](https://docs.orchestrator.inc/platforms/) |
| **Install** | [Built from source](install.md) until the first release is on npm | [Download the app](https://docs.orchestrator.inc/installation/), or the command-line version for a server |
| **Hosted version** | None | [Yes, paid](https://docs.orchestrator.inc/guides/cloud/), for accounts that have access |
| **Agent tools** | [Eight](engines.md): Claude Code, Codex, Grok, Antigravity, Pi, opencode, Muse Code and Hermes | [44](https://docs.orchestrator.inc/faq/), including all eight of ours, and Cursor, Aider, Gemini CLI and GitHub Copilot |
| **Usage reports to the maker** | None | [On by default](https://docs.orchestrator.inc/faq/). They can include your GitHub username, but not your code or chats. You can turn them off |
| **Price** | Free. Your agent tools bill you as usual | [Free on your own machines](https://docs.orchestrator.inc/faq/). Your agent tools bill you as usual |

## Who each one suits

**Hundredfold** suits one person whose agents do many kinds of work, and who wants to see who owns what.

**Orchestrator.inc** suits a developer whose work ends in pull requests on GitHub or GitLab, and who wants to stop chasing them.

## What both do

- **A main agent that splits the work.** It hands out the parts, follows them, and comes back to you when something needs you.
  [Hundredfold](delegation.md), [Orchestrator.inc](https://docs.orchestrator.inc/guides/per-role-agents/)
- **A board.** Hundredfold's shows [Todos](todos.md), which agents and people move. Orchestrator.inc's shows
  [sessions](https://docs.orchestrator.inc/dashboard/), which move by themselves as their pull request does.
- **The agent's own terminal, or a chat.** [Hundredfold](cli-terminal.md),
  [Orchestrator.inc](https://docs.orchestrator.inc/dashboard/#switch-interfaces)
- **Work on a schedule.** [Hundredfold](cron.md),
  [Orchestrator.inc](https://docs.orchestrator.inc/configuration/lifecycle-automation/)
- **Several accounts for one agent tool.** In Hundredfold, [for Claude and opencode](accounts.md). In Orchestrator.inc, for
  [Claude Code, Codex and Antigravity](https://github.com/OrchestratorInc/agent-orchestrator/blob/v0.16.2/backend/internal/skillassets/using-ao/commands/account.md).
- **Agents on another machine.** [Hundredfold](remote-execution.md) does this over SSH, for four of its eight agent tools.
  [Orchestrator.inc](https://docs.orchestrator.inc/configuration/remote-access/) runs its own server there.
- **Sharing with other people.** In Hundredfold you [share a board](people.md) from your own machine, and collaborators add Todos and comment. In
  Orchestrator.inc's cloud you [share a session or a project](https://docs.orchestrator.inc/guides/migrate-from-conductor/#teams-and-your-phone) with
  people who can watch or write.

## What Orchestrator.inc has that Hundredfold does not

- **Pull requests that look after themselves.** Orchestrator.inc watches each one, and sends
  [failed checks](https://docs.orchestrator.inc/guides/ci-recovery/), review comments and merge conflicts to the right worker. You still
  [press merge](https://docs.orchestrator.inc/guides/review-loop/#approval-and-merge). Hundredfold's agents can do these things when their
  instructions say so, but nothing watches the pull request for them.
- **Reviewer agents.** One can [read every pull request](https://docs.orchestrator.inc/guides/review-loop/#orchestrator-reviewer-agents) before you do,
  and its comments go back to the worker. In Hundredfold you can write [a hook that starts a reviewer](board-hooks.md) when a Todo is finished.
- **A separate copy for each worker.** Every worker gets
  [its own git worktree](https://docs.orchestrator.inc/plugins/workspaces/worktree/). Hundredfold leaves that to your agents.
- **A place to review code.** You can read
  [the changes, the checks and the review comments](https://docs.orchestrator.inc/dashboard/#pull-requests-and-reviews) beside the agent,
  and merge from there. Hundredfold [shows the edits an agent made](chat-tool-detail.md) in a chat, and has no code editor and no screen for
  reviewing a branch.
- **Workers started from issues.** It can [start a worker](https://docs.orchestrator.inc/plugins/trackers/github/) for a GitHub or GitLab issue. This is
  off until you turn it on. Hundredfold keeps its own Todos and doesn't sync with either.
- **Apps to download.** There are installers for all three desktop systems and [phone apps](https://docs.orchestrator.inc/installation/) in both app
  stores. Hundredfold's web app works on a phone, but you [build its apps from source](desktop-and-mobile.md).
- **Permission prompts.** New sessions use [an automatic mode](https://docs.orchestrator.inc/configuration/projects/#configuration-fields), and you can
  choose a stricter one. Hundredfold's agents [run without prompts](security.md).

## What Hundredfold has that we did not find in Orchestrator.inc

- **An organisation of agents.** You create [as many roles as you like](agents.md), each with its own instructions and manager.
  Orchestrator.inc has [an orchestrator, workers and reviewers](https://docs.orchestrator.inc/guides/per-role-agents/) for each project.
  This release also has bots, which are not in its docs yet and are
  [off by default](https://github.com/OrchestratorInc/agent-orchestrator/blob/v0.16.2/backend/internal/storage/sqlite/migrations/20261201073627152_bots_experience.sql).
- **Todos that outlive a chat.** A [Todo](todos.md) has an owner, sub-tasks, a deadline, a discussion and a review, whether or not there is any code
  in it. On Orchestrator.inc's board a card is one agent's session.
- **Falling back to a different model or agent tool by itself.** Once you set a [fallback chain](fallback-chains.md), a chat that reaches a
  usage limit can move from Claude Code to Codex, say, and go back after the reset. Chats that it starts for other agents wait for the reset
  instead, unless you [change that](session-fallback-mode.md). In Orchestrator.inc you can
  [switch a session to another agent](https://docs.orchestrator.inc/guides/per-role-agents/#switch-agents-mid-session) yourself. By itself
  it only moves a chat to another account of the same agent, with
  [a setting](https://github.com/OrchestratorInc/agent-orchestrator/blob/v0.16.2/backend/internal/service/chat/account_handoff.go) that is
  off by default.
- **Agents in your chat apps.** [Connectors](connectors.md) put an agent in Slack, Discord, Telegram or WhatsApp. Orchestrator.inc can send its
  notifications to [a webhook](https://docs.orchestrator.inc/plugins/notifiers/webhook/).
- **A calendar that plans the work.** Hundredfold [fits Todos into your week](calendar.md) around your meetings, and warns you when a
  deadline is at risk. It is off until you turn it on, and then runs an hourly job that uses your AI account. We found no calendar
  in Orchestrator.inc.
- **A monthly spending limit for each agent.** An agent [stops starting new work](spending-caps.md) at its cap. Work with no known cost doesn't
  count towards it. Orchestrator.inc [shows cost and tokens](https://docs.orchestrator.inc/faq/).

## When to choose Orchestrator.inc

Choose Orchestrator.inc if any of these is true:

- What you want from agents is merged pull requests, and most of your time goes on checks and review comments.
- You run many coding tasks at once in the same repository.
- You want an agent to review every change before you see it, without setting that up.
- You use Cursor, Aider, GitHub Copilot, Gemini CLI or another tool that Hundredfold doesn't support.
- You want something to download today, on Windows too, or to run agents in somebody else's cloud.

## Sources

All checked on 22 December 2026.

- Orchestrator.inc: [website](https://orchestrator.inc), [docs](https://docs.orchestrator.inc),
  [code and README](https://github.com/OrchestratorInc/agent-orchestrator),
  [release v0.16.2](https://github.com/OrchestratorInc/agent-orchestrator/releases/tag/v0.16.2)
- Hundredfold: the pages linked above, and [its code](https://github.com/hundredfoldhq/hundredfold)

## Related

- [How Hundredfold compares](compare.md)
- [What Hundredfold is](introduction.md)
- [Install and first run](install.md)
