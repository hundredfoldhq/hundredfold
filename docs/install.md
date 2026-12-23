# Install and first run

You need a Mac, a Linux machine or Windows with WSL, and at least one agent tool installed and signed in, such as Claude Code or
Codex. Hundredfold runs on that machine and opens in your browser.

> **Agents run without permission prompts, as you.** They can read, change and delete anything your account can. To limit them to
> the folders you choose, [run Hundredfold in Docker](docker.md). See [Security](security.md) for the rest.

## Ask your agent to install it

Paste this into the agent you already use:

```text
Install Hundredfold on this computer and get it set up for me. Follow https://raw.githubusercontent.com/hundredfoldhq/hundredfold/main/INSTALL.md
```

Your agent checks the machine, asks whether you want the [software team](software-team.md) or just the assistant, and installs Hundredfold. Before starting it, your agent tells you that agents run with their
permission prompts turned off, as your own account, and waits for your yes. At the end you get a link and a one-time code that lasts
five minutes.

## Install it yourself

Follow the same guide by hand: [INSTALL.md](https://github.com/hundredfoldhq/hundredfold/blob/main/INSTALL.md). It has every
command, and a table of what to do when a step fails. Until the first release is on npm, it builds Hundredfold from source, which
takes a few minutes longer.

## Your first few minutes

1. Open the link and enter the code. A new code comes from `hundredfold pair`. If you start Hundredfold yourself with `hundredfold start`, the browser it
   opens is signed in already.
2. Answer the short wizard: a company name, a look, the engine to use, and whether to start with the [software team](software-team.md) or just the assistant.
3. Your assistant starts a chat. It asks what you do. If you chose the team, it introduces them and offers to fit them to your work. If not,
   it suggests a first agent to create. Then it gives one of them a small task so you can watch the work being handed over, and offers to
   schedule a job. Say "skip" to any of it.

Then try [creating a Todo](todos.md) and giving it to one of your agents.

## Stop and start

```bash
hundredfold status          # is it running, and where
hundredfold stop
hundredfold start --daemon  # keeps running after you close the terminal, but not after a reboot
hundredfold restart         # after a change that needs one
```

If the first chat fails, the engine is usually signed out. Sign in with the tool itself, for example `claude auth login` or
`codex login`. See [Logs and troubleshooting](logs.md) for anything else.

## Related

- [What Hundredfold is](introduction.md)
- [The software team](software-team.md)
- [Engines](engines.md)
- [Run it in Docker](docker.md)
- [Upgrade](upgrading.md)
