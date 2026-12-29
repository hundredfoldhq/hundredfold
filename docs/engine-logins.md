# Engine sign-ins

Every engine's sign-in can end: it expires, someone revokes it, or a key is replaced. Hundredfold watches them, warns you, and
restarts the chats that stopped once you have signed in again.

## See whether each engine is signed in

Open **Engines** and scroll to **Logins**. There is one row for each sign-in: every engine you use, every
[account](accounts.md), and every machine your agents work on.

![The Logins list, with one sign-in OK, one expiring soon and one refused that stopped two chats](../assets/docs/engine-logins-list.png)

| State | What it means |
|---|---|
| **OK** | Signed in |
| **Expiring soon** | Ends within 48 hours |
| **Expired** | Has ended, or nobody is signed in |
| **Refused** | The provider turned a request away |
| **Unknown** | Hundredfold can't tell. The row says why |

Checking costs nothing: it reads what the engine has stored and runs no turn.

What you see depends on the engine:

- **Claude Code** is the only one that shows an expiry date. It is usually weeks away.
- **Codex and opencode** show whether you are signed in, and **No expiry stated**.
- **Grok, Antigravity, Pi, Muse Code and Hermes** show **Unknown** until a turn is refused. That is normal.

A machine that is asleep also shows **Unknown**. It is not woken to be checked.

An engine is listed when it is installed and something uses it: it is the default, an agent runs on it, or a fallback chain names
it.

## Be told when a sign-in ends

Set a [connector](connectors.md) and a channel for alerts in `~/.hundredfold/config.yaml`:

```yaml
notifications:
  connector: telegram
  channel: "123456789"
```

You then get a message when:

- a sign-in that states an expiry date is within 48 hours of it, and again when it has passed;
- a provider refuses a sign-in, or an engine is signed out. You get one message, not one for each failed turn.

The message names the engine, the account, the machine and the command to run. To turn these messages off and keep the other
[alerts](alerts.md):

```yaml
notifications:
  events:
    claudeAuth: false      # covers every engine, not only Claude
```

## Sign in again

Run the engine's command on the machine named in the row, as the user the agents run as there.

| Engine | Command |
|---|---|
| Claude Code | `claude auth login` |
| Claude Code, an extra account | `CLAUDE_CONFIG_DIR=/home/me/.claude-work claude auth login` |
| Codex | `codex login` |
| Grok | `grok login --device-auth` |
| Antigravity | `agy login` |
| Pi | `pi`, then `/login` |
| opencode | `opencode auth login` |
| Muse Code | `muse login` |
| Hermes | `hermes model` |

## Restart the chats that stopped

A turn that failed because of a sign-in does not run again by itself.

1. Sign in, as above.
2. On the **Engines** page, find the sign-in under **Logins**. The row lists the chats it stopped.
3. Press **I've logged in, try again**.

Hundredfold checks the sign-in and restarts one chat. When the provider answers, it restarts the rest a few seconds apart. Each
chat gets the message that failed, so you don't send it again. If the sign-in still doesn't work, nothing more is restarted and
the row says what happened.

These are not restarted: chats you have used, stopped or archived since, and chats whose Todo is closed. For a cron job, only the
latest missed run is.

A chat that stopped at a [usage limit](usage-limits.md) is different. It carries on by itself when the limit resets.

## Limits

- Hundredfold never signs in or renews a sign-in for you.
- A change on another machine can take up to 15 minutes to show.
- Only the operator can press **I've logged in, try again**.

## Related

- [Claude sign-in on a server](claude-auth.md)
- [Accounts](accounts.md)
- [Alerts](alerts.md)
- [Usage limits](usage-limits.md)
- For contributors: [how it works](internals/engine-logins.md)
