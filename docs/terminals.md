# Terminals

Open a shell on the machine that runs Hundredfold, or on another one, in a tab beside your chats. Use it to check a log, sign an
engine in, or fix something without leaving the app. The app calls these **Consoles**.

**A console can do everything your user account on that machine can do.** Only the operator can open one: agents and invited people
can't. Consoles are on by default. Anyone who can sign in as the operator gets a shell, so read [Security](security.md) before you
make your gateway reachable from outside, or [turn consoles off](#settings).

## Open a console

1. Press **Consoles** in the sidebar. On a phone, open **More** and then **Consoles**.
2. Press **New console** and choose a machine. The second group in the menu opens it beside the current chat.

The shell opens in a tab. The panel on its right shows its state, its host, the folder it started in and who opened it.

Consoles are listed by machine. Pin, rename and delete them like chats. A console has no agent and no message box: what you type goes
to the shell.

## Leave it and come back

The shell keeps running when you close its tab or reload the page. Open the console again to carry on where you were.

It ends when you type `exit`, delete the console, or stop the gateway. An ended console shows **Restart terminal**, and nothing runs
again until you press it.

## Use it on a phone

A phone shows the output and has a command line below it, with keys for Esc, Tab, Ctrl, the up and down arrows and ^C. **Ctrl**
applies to the next key you press. Swipe to scroll.

## Add another machine

These machines are in the menu without any setup:

- the gateway's own machine;
- every [remote host](remote-execution.md) one of your agents runs on.

To add more, list them in `config.yaml`:

```yaml
terminal:
  hosts:
    - id: build
      label: Build server
      host: build-server
      user: builder
      cwd: /srv/projects
```

`host` is a hostname, an address or a name from your `~/.ssh/config`. The gateway connects with `ssh`, using your user's keys. If
`ssh` asks for a password or whether to trust a new host, you answer in the console.

## Settings

All under `terminal` in `config.yaml`.

| Key | What it does | Default |
|---|---|---|
| `enabled` | `false` turns consoles off for everyone | `true` |
| `employeeHosts` | Offers the remote hosts your agents use | `true` |
| `localLabel` | The name shown for the gateway's own machine | its hostname |
| `shell` | The shell to run on the gateway's machine | your login shell |
| `maxLive` | How many shells can run at once, on all machines together | `16` |
| `hosts` | Extra machines: `id`, `label`, `host`, and optionally `user` and `cwd` | none |

## Limits

- Restarting the gateway ends every shell. Use `tmux` or `screen` for something that must survive that.
- A sleeping remote machine is not woken. Wake it, then press **Restart terminal**.
- The gateway's own secrets, such as the API keys it loads, are not in the shell's environment. Files on the machine are still
  readable as usual.

## Related

- [The CLI view](cli-terminal.md), for an engine's own terminal
- [Run an agent on another machine](remote-execution.md)
- [Security](security.md)
- For contributors: [how it works](internals/terminals.md)
