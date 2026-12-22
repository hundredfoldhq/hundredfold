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

It checks the machine and installs Hundredfold. Before it starts it, your agent tells you that agents run with their permission
prompts turned off, as your own account, and waits for your yes. It finishes by giving you a link and a one-time code that lasts
five minutes.

## Install it yourself

Follow the same guide by hand: [INSTALL.md](https://github.com/hundredfoldhq/hundredfold/blob/main/INSTALL.md). It has every
command, and a table of what to do when a step fails. Until the first release is on npm, it builds Hundredfold from source, which
takes a few minutes longer.

## Your first few minutes

1. Open the link, and enter the code if the page asks for one. A new code comes from `hundredfold pair`.
2. Answer the short wizard: a company name, a look, and the engine to use.
3. Your assistant starts a chat. It asks what you do, suggests a first agent to create, gives that agent a small task so you can
   watch the work being handed over, and offers to schedule a job. Say "skip" to any of it.

Then try [creating a Todo](todos.md) and giving it to the new agent.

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
- [Engines](engines.md)
- [Run it in Docker](docker.md)
- [Upgrade](upgrading.md)
