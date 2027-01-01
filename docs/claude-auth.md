# Claude sign-in on a server

Claude Code keeps itself signed in for weeks at a time, then needs you to sign in again. On a server nobody is watching, that can
stop every Claude agent and cron job. This page covers signing in without a browser and hearing about it early.

## Sign in

On the gateway's machine, as the user who runs the gateway:

```bash
claude auth login
```

It prints a web address. Open it on any device, sign in, and paste the code back into the terminal if you are asked for one.
Then check:

```bash
claude auth status
```

In Docker, run the same thing inside the container. See [Docker](docker.md).

Hundredfold does not pass `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN` or a `claude setup-token` token to Claude Code. A
variable set for the gateway does not sign your agents in.

## What renews by itself and what doesn't

| | Lasts | What you do |
|---|---|---|
| The access token | Hours | Nothing. Claude Code renews it |
| The sign-in itself | Weeks | Run `claude auth login` before the date shown under **Logins** on the **Engines** page |

A sign-in can also end early, for example when it is revoked. Signing in again is the only fix.

## Hear about it early

Set up `notifications` as in [Engine sign-ins](engine-logins.md#be-told-when-a-sign-in-ends). For Claude you get:

- a warning 48 hours before the sign-in ends;
- a message if it stops working, with the machine and the command to run;
- a message when it works again.

If you set no channel, Hundredfold uses your cron alert channel, or a Telegram bot that allows exactly one person. With none of
these, the warning only goes to the log.

## Sign in from your phone

With a [Telegram connector](connector-telegram.md), you can sign in by message. Turn it on for your own Telegram user id:

```yaml
connectors:
  telegram:
    allowFrom: [123456789]
    telegramAuth:
      enabled: true
      ownerUserIds: [123456789]
```

In a private chat with the bot, send `/auth_claude` and follow the link. `/auth_status` shows whether Claude and Codex are
signed in. This signs in the gateway's main Claude account, not the extra ones.

## What happens while Claude is signed out

- A chat whose account is signed out moves to another account or engine in its [fallback chain](fallback-chains.md#when-an-account-is-signed-out).
  With nowhere to move to, the turn fails with a message that says how to sign in, and cron runs are recorded as failed.
- New chats start on the next engine in the [fallback chain](fallback-chains.md), if there is one.
- On the gateway's main account, cron jobs and messages from chat connectors stop trying Claude. They try again once an hour, or
  as soon as you sign in. A message you send in the app is always tried.

After you sign in, [restart the chats that stopped](engine-logins.md#restart-the-chats-that-stopped).

## Extra accounts and other machines

Each one has its own sign-in and its own row under **Logins**.

- **An extra account:** `CLAUDE_CONFIG_DIR=/home/me/.claude-work claude auth login`. See [Accounts](accounts.md).
- **Another machine:** run `claude auth login` there, as the user in the agent's `remoteUser`.

## Related

- [Engine sign-ins](engine-logins.md)
- [Accounts](accounts.md)
- [Alerts](alerts.md)
- For contributors: [how it works](internals/claude-auth.md)
