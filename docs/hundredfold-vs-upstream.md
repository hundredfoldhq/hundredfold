# Compared with upstream

Hundredfold is a fork of [Jinn](https://github.com/hristo2612/jinn) by hristo2612 and contributors, released under the MIT licence.
Much of the code comes from there: the gateway, the org, Todos, the dashboard and most of the engine adapters. The credit is in
[NOTICE](../NOTICE).

Upstream marked itself as not maintained on 13 November 2026. Hundredfold is developed separately and has its own releases. This
page compares it with upstream's last version, 0.33.4.

## What both have

The org model and reporting lines, delegation and callbacks, the Todo board with sub-Todos, comments and attachments, skills,
Notes, cron jobs, heartbeats, the built-in company toolset, backups, Docker, several instances, browser pairing, connectors for
Slack, Discord, Telegram and WhatsApp, and the Claude, Codex, Grok, Hermes, Antigravity and Pi engines.

## What Hundredfold adds

| Area | Added |
|---|---|
| Engines | [opencode](engines-opencode.md) and [Muse Code](engines-musecode.md) |
| Accounts | [Several accounts](accounts.md) for Claude and opencode, [sign-in tracking](engine-logins.md), and [account boost](account-boost.md) |
| Limits | [Fallback chains](fallback-chains.md) by account and model as well as engine, a [fallback for one chat](session-fallback-mode.md), and [auto-compaction](auto-compaction.md) of long chats |
| Todos | [Decisions](needs-you.md), sprints, [board hooks](board-hooks.md), [Auto-Dispatch](auto-dispatch.md) and closed departments |
| Calendar | A [calendar](calendar.md) that plans Todos into your week, with [Google Calendar](calendar-google.md) sync |
| Custom apps | [Your own pages](apps.md) in the dashboard, with server functions and live data |
| Workspace | [Split panes](workspace.md) you can resize, tabs in each pane, typing into an engine's [own terminal](cli-terminal.md), and [standalone terminals](terminals.md) |
| Voice | [Hands-free voice](voice.md) in any chat, with free local speech |
| Remote | Agents that work [on another machine](remote-execution.md) over SSH, and a [connector](remote-mcp.md) for Claude's own apps |
| People | [Accounts and shared boards](people.md), and [private and personal boards](private-boards.md) |
| Departments | [Scoped departments](departments.md) that keep an agent to its own Todos, notes and skills |
| Insight | [Statistics](statistics.md) on tokens, cost and time |

## What upstream has that Hundredfold does not

- **Workflows and the Talk voice assistant.** Hundredfold removed both. Board hooks, cron jobs and voice mode cover part of what they
  did, and there is no way to import a workflow.
- **Plugins.** Custom apps replace them. A plugin has to be rewritten as an app. See [Upgrade](upgrading.md).

## Related

- For contributors: [an older comparison, feature by feature](internals/hundredfold-vs-upstream.md)
