# Fallback for one chat

You can choose what a single chat does when it reaches a usage limit: move to another account or model, or wait for the reset.
Use it when one piece of work must stay on a particular model, or when it must not stop.

Every other chat keeps following your [fallback chains](fallback-chains.md).

## Choose what the chat does

- **In an existing chat**, open the panel beside it. Under **Model**, select the line below **Fallback**.
- **In a new chat**, select the line that starts **Fallback:** before you send the first message.

![A chat that moved to another account, with the fallback menu open beside it](../assets/docs/session-fallback-mode-menu.png)

| Choice | At a usage limit | Chats it starts for other agents |
|---|---|---|
| **Fall back** | Moves along the chain | Wait for the reset |
| **Fall back + children** | Moves along the chain | Do the same as this chat |
| **Auto-resume** | Never switches. Waits for the reset, then carries on | Wait for the reset |

Your choice applies from the next limit, even if the agent is replying now.

**Fall back** is the default. When a chat hands work to other agents, those chats wait at a limit unless you choose
**Fall back + children**.

## Choose the model to fall back to

In the same menu, select **Choose fallback model…** and pick an engine and a model. The chat then goes to that model and
ignores the chain. If that model can't be used either, the chat waits for its own limit to reset.

To follow the chain again, select **Use config fallback** in the menu, or **Remove override** in the panel.

## Change a chat that already has child chats

A chat passes on its choice only when it starts another one. If you change it later, you are asked whether to change the chats
beneath it too: **Just this one**, or **This one and all** of them.

## Change the default

There is no screen for this. In `config.yaml`:

```yaml
sessions:
  fallbackMode: fallback-children
```

| Value | Same as |
|---|---|
| `fallback` | **Fall back** (the default) |
| `fallback-children` | **Fall back + children** |
| `auto-resume` | **Auto-resume** |

It applies to every chat that has no choice of its own. A chat is called a session in the config.

## Start a chat on a particular account

In a new chat, open the model selector and pick one of your Claude [accounts](accounts.md). The chat belongs to that account:
it goes back there after a fallback. If you have a [balanced group](fallback-chains.md#share-work-across-several-accounts),
picking an account skips the balancing.

## Related

- [Fallback chains](fallback-chains.md)
- [What the chat dots mean](session-statuses.md)
- [Delegation](delegation.md)
- For contributors: [how it works](internals/session-fallback-mode.md)
