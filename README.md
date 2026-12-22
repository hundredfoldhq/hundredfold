<h1 align="center">Hundredfold</h1>

<p align="center"><b>Run your AI agents as a company.</b></p>

<p align="center">
  Hundredfold turns the agent tools you already use, such as Claude Code, Codex and opencode, into a company that keeps running:
  named agents, a shared Todo board, and one place to see it all.<br/>
  It doesn't replace your agents. <b>It gives them an organisation to work in.</b>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-1E7A8C" alt="license: MIT" /></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A522-1E7A8C" alt="node 22 or newer" />
  <img src="https://img.shields.io/badge/Docker-supported-2496ED?logo=docker&logoColor=white" alt="Docker supported" />
  <img src="https://img.shields.io/badge/status-beta-1E7A8C" alt="status: beta" />
</p>

<div align="center">
  <img src="assets/docs/workspace-split-panes.png" alt="Two chats side by side, with the chat list and the team on the left" width="880" />
</div>

## Quickstart

Paste this into the agent you already use:

```text
Install Hundredfold on this computer and get it set up for me. Follow https://raw.githubusercontent.com/hundredfoldhq/hundredfold/main/INSTALL.md
```

Your agent asks before it starts Hundredfold, and finishes by giving you a link and a code to open the dashboard with.
[Install and first run](docs/install.md) says what to expect next.

Agents run with their permission prompts turned off, as your own account, so read [Security](docs/security.md) before you connect
anything important, or [run Hundredfold in Docker](docs/docker.md).

### Install it by hand

You need Node.js 22 or newer, and on Linux also `python3`, `make` and `g++`. You also need at least one agent tool installed and
signed in, for example with `claude auth login` or `codex login`.

**There is no release on npm yet.** While `npm view hundredfold version` prints `0.0.0`, build from source as
[INSTALL.md](INSTALL.md) shows. Once there is a release:

```bash
npm install -g --allow-scripts=better-sqlite3,node-pty hundredfold
hundredfold setup
hundredfold start --daemon
```

Keep the `--allow-scripts` part: npm 12 skips two build steps without it, and Hundredfold then can't start. `setup` warns you when
Claude Code or Codex is signed out. It can't check the other tools.

## What it does

- **Agents with roles.** Give each agent a name, a job, an engine and a manager. Managers split work up and hand it down, and the
  results come back. [Agents](docs/agents.md)
- **A Todo board that keeps track.** Work has an owner, a status, a discussion and a history that outlives any chat. Agents ask you
  for decisions, and finished work waits for your review. [Todos](docs/todos.md)
- **A calendar that plans the work.** It fits Todos into your week around your meetings, and warns you when a deadline is at risk.
  [Calendar](docs/calendar.md)
- **Your own apps.** Add a page to the dashboard with live data, timers and webhooks. One folder, no build step, and an agent can
  write it. [Custom apps](docs/apps.md)
- **Eight engines.** Claude Code, Codex, Grok, Antigravity, Pi, opencode, Muse Code and Hermes, side by side.
  [Engines](docs/engines.md)
- **Work that carries on past a limit.** When an account or engine runs out, a chat moves to the next one on your list.
  [Fallback chains](docs/fallback-chains.md)
- **A real workspace.** Split panes, tabs, terminals, search and hands-free voice. [The workspace](docs/workspace.md),
  [Voice](docs/voice.md)
- **Work that starts itself.** [Auto-Dispatch](docs/auto-dispatch.md), [cron jobs](docs/cron.md) and
  [board hooks](docs/board-hooks.md).
- **Other machines and other apps.** Run an agent [over SSH](docs/remote-execution.md), and talk to your agents from Slack, Discord,
  Telegram or WhatsApp. [Connectors](docs/connectors.md)

<div align="center">
  <img src="assets/docs/todos-board.png" alt="The Todo board, with Todos in each column" width="880" />
</div>

Hundredfold is in beta. It works today and changes quickly, so read [Upgrade](docs/upgrading.md) before you move to a new version.

## Documentation

Start with [What Hundredfold is](docs/introduction.md). The [docs folder](docs) has a page for every feature, and
[Configuration](docs/configuration.md) and [Command line](docs/cli.md) are the references. If you are choosing between tools, see
[How Hundredfold compares](docs/compare.md).

## How it works

One gateway runs in the background on your machine. It starts the agent tools, stores the company's state in `~/.hundredfold`, and
serves the dashboard at `http://localhost:7777`.

```
   Browser, desktop and phone apps        Slack, Discord, Telegram, WhatsApp
                  |                                       |
                  +-------------------+-------------------+
                                      |
                              Hundredfold gateway
              chats, Todos, org, calendar, cron, apps, company tools
                                      |
        +-----------+-----------+-----+-----+-----------+-----------+
      Claude      Codex      opencode     Grok      Muse Code      ...
```

It adds no AI of its own. The engines do the thinking on your own accounts, and Claude runs in a real interactive terminal, so
eligible turns use your subscription.

## Development

Hundredfold is a pnpm and Turborepo monorepo. It needs Node.js 24.

```bash
git clone https://github.com/hundredfoldhq/hundredfold.git
cd hundredfold
pnpm install
pnpm run setup   # one time: builds every package and creates ~/.hundredfold
pnpm dev         # gateway on 7777, and the web app with hot reload on 5173
```

`pnpm build`, `pnpm test`, `pnpm typecheck` and `pnpm lint` are the checks. [CONTRIBUTING.md](.github/CONTRIBUTING.md) covers setup,
tests, linting and pull requests, and [`docs/internals`](docs/internals) explains how parts of the gateway work.

## Credit and licence

Hundredfold is a fork of [Jinn](https://github.com/hristo2612/jinn) by hristo2612 and contributors, and much of the code is theirs.
Upstream is no longer maintained. To move from it, see [Upgrade](docs/upgrading.md#from-the-upstream-project).

[MIT](LICENSE). Copyright (c) 2026 Jinn Contributors, and (c) 2026 Hundredfold contributors for the changes made in this fork. See
[NOTICE](NOTICE).
