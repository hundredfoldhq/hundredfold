# Stalled work

Sometimes work stops without anybody saying so: a chat hangs, an agent ends its turn and never comes back, or a usage limit is reached. Hundredfold
looks for this, reminds the agent, and tells somebody if that doesn't help.

## What you see, and what to do

| What you see | What it means | What to do |
|---|---|---|
| **stalled 4m** beside a chat | Its turn is still running but has shown no output for a while. The label appears after 90 seconds | Often it is a long command. Open the chat to look, and stop it if it is stuck |
| **not accepted** beside a chat | The engine never took the message | Open the chat's [CLI view](cli-terminal.md) and send it again, or stop the chat |
| A comment saying a Todo has gone quiet | Its agent stopped, was reminded, and still did nothing | Reply to the agent, or press **Dispatch** to start again |
| **Manager attention** in [Attention](needs-you.md) | An attempt failed, or a Todo has been in progress for over four hours with nothing running | Open the Todo, read what happened, then dispatch it again or change it |
| **Recovering automatically** in Attention | A usage limit or an outage | Nothing. It starts again by itself |

## Quiet Todos

When a Todo is **In progress** and nothing has run on it for 15 minutes, the gateway sends its agent a reminder. If the agent is
waiting for a background command of its own, the gateway allows an hour.

If the Todo stays quiet after that, the gateway tells whoever is above the work, once: the agent that owns the parent Todo, or
the one that handed the work over. When there is nobody to tell, it leaves a comment on the Todo.

A Todo whose sub-tasks are still being worked on is waiting and not quiet, so it is left alone.

Each reminder uses a turn of your AI account. To change the times or turn this off:

```yaml
gateway:
  todoQuietWatch:
    enabled: true
    afterMinutes: 15
    backgroundTaskMinutes: 60
```

## After a usage limit

A chat that reaches a usage limit waits for the limit to reset and then carries on, or moves to another account if you set up a
[fallback chain](fallback-chains.md). A Todo that stopped for this reason is started again when the limit resets.

## After a failure

When an attempt at a Todo fails for another reason, the gateway works out what kind of failure it was and puts the Todo in **Attention**.
By default it doesn't try again by itself.

To let it retry, change the mode:

```yaml
gateway:
  todoRecovery:
    mode: auto
```

| Mode | What it does |
|---|---|
| `classify-only` | Sorts failures into **Attention** and starts nothing. This is the default |
| `auto` | Also starts the Todo again after a failure, at most twice. Each try uses your AI account |
| `off` | Does neither |

A sign-in failure is never retried. Sign in again first: see [Engine sign-in](engine-logins.md).

## After a restart

Chats that were working when the gateway restarted carry on by themselves when it is back. To leave them stopped, set
`gateway.resumeInterruptedSessions: false`.

## Related

- [What needs you](needs-you.md)
- [Auto-Dispatch](auto-dispatch.md), which flags stuck Todos when it looks at the board
- [Usage limits](usage-limits.md)
- [Alerts](alerts.md)
