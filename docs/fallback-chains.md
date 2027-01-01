# Fallback chains

A fallback chain tells a chat where to go when its account reaches a usage limit. The chat moves to the next account, model
or engine in the list and answers the same message there. When the limit resets, it goes back.

There is no chain until you set one. Without a chain, a chat that reaches a limit waits for the reset and then carries on by
itself.

You need somewhere to fall back to: a second engine that is installed and signed in, or a second Claude or opencode
[account](accounts.md).

## Set a chain for an engine

1. Open **Settings > Engines** and scroll to **Engine Fallbacks**.
2. Find the engine. For Claude, the first card is the default login, and each named account has its own card below it.
3. Press **Add a fallback target**. Choose the engine, the account if there is a choice, and the model.
4. Add more targets if you want them. They are tried from top to bottom. Drag a row, or use its arrows, to change the order.

![The Claude card in Engine Fallbacks, with a balanced group of three accounts first and Codex second](../assets/docs/fallback-chains-settings.png)

Open **Diagram** under the rows to see the order a chat follows.

The same chain in `~/.hundredfold/config.yaml`:

```yaml
engines:
  claude:
    accounts:
      work: { configDir: /home/you/.claude-work }
    fallback:
      - { engine: claude, profile: work, model: sonnet }
      - { engine: codex, model: gpt-5.5 }
```

| Key | What it does |
|---|---|
| `engine` | The engine to move to |
| `profile` | A Claude account, by its name under `engines.claude.accounts`. Without it, the default login |
| `model` | The model to use there |

Name the model when it matters. Without one, a chat that moves to, or starts on, another account of
the same engine keeps its model, unless `fallbackModelMap` maps it. On a different engine, a target without a model uses
that engine's default, unless a [mapping](#carry-a-model-across) gives another.

An opencode account has no `profile` here. Name it through the provider in the model, such as `opencode-go/glm-5`.

## Set a chain for one account or one agent

A named Claude account does not use the default login's chain. Give it its own on its card, or under its name:

```yaml
engines:
  claude:
    accounts:
      work:
        configDir: /home/you/.claude-work
        fallback:
          - { engine: claude }     # back to the default login
```

An agent's own chain overrides both. Open **Organization**, select the agent, press **Edit**, and change **Fallback chain**
from the default to **Custom**. In the agent's file, it is `fallback`:

```yaml
name: research-lead
engine: claude
model: opus
fallback:
  - { engine: claude, profile: work }
```

`fallback: []` means this agent never falls back. If the agent has reports, saving a changed chain asks whether to apply it to
them too.

You can also choose what one chat does. See [Fallback for one chat](session-fallback-mode.md).

## Share work across several accounts

A balanced group spreads new chats over a set of accounts, so you use them evenly instead of emptying one first. An account
with more of its allowance left gets more of the new chats.

Press **Add a balanced group**, tick the accounts, and move the group to the top of the chain. Tick the chain's own account as
well: without it, the group is only a set of places to fall back to.

```yaml
engines:
  claude:
    fallback:
      - group:
          - { engine: claude }                   # the default login
          - { engine: claude, profile: work }
          - { engine: claude, profile: spare }
      - { engine: codex, model: gpt-5.5 }
```

A chat stays on the account it started on. If that account reaches its limit, the chat tries the rest of the group, most
allowance first, before it moves further down the chain.

A group needs at least two accounts, all of the same engine, and its members cannot name a model. For opencode accounts, use
**Add a balanced opencode group** in opencode's own chain.

To put every new chat on one account for a few hours, use an [account boost](account-boost.md).

## What you see in a chat

When a chat moves, a line appears in it:

> Fell back from claude · sonnet to claude · work · sonnet: usage limit, resets 10:44

If some targets could not be used, the line says how many were passed over. Select it to see why: for example, the engine is
not installed, or that account is at its limit too.

The account or engine it moves to is given the recent messages and what the latest commands and edits did, but not the agent's
thinking.

If the account it moves to no longer has its earlier part of the chat, the chat says that a new conversation was started. The
agent then has only the most recent messages in mind, so repeat anything older that matters.

The panel beside the chat shows the chain under **Model**, with **In use** and **Next** marked.

When every target is at its limit, the chat [waits](session-statuses.md#when-a-chat-is-waiting) for its own account to reset.

## When an account is signed out

The same chain applies when Claude refuses a chat's login. The chat says the account is signed out and moves to the next
target that can take the message. Its own account is tried again at the first message after you sign in, or after an hour.

If the account it moved to reaches its limit, the chat waits for that limit to reset. The hour does not end that wait, but
signing in does, usually within a minute.

Hundredfold can't see a sign-in on a Mac or on another machine. There, send the chat a message once the hour has passed.

The message fails, as it would without a chain, when no target can take it. A chat set to
[wait rather than switch](session-fallback-mode.md) does not move, and neither does a command such as `/compact`.

## Going back

You don't have to move a chat back. At its next message after the reset, it returns to its own account and model and is given
what was said in the meantime. A reply that is already running finishes where it is.

If a limit has cleared earlier than Hundredfold expects, tell it:

```bash
hundredfold limits --clear claude
```

A new chat that starts while its own account is at a limit starts on the first target that is free.

## Carry a model across

Models belong to one engine, so an agent set to `opus` cannot keep that model on Codex. To choose what replaces it, use **Add a
model mapping** on the engine's card, or `fallbackModelMap`:

```yaml
engines:
  claude:
    fallback: [{ engine: codex }]
    fallbackModelMap:
      opus: gpt-5.5
```

The mapping applies only to targets that don't name a model. It is looked up by the chat's own model, the one it had before
it moved anywhere, whether this is its first move, a later one, or a new chat that starts elsewhere because its own engine is
at its limit:

- **To another engine:** the map under `engines.<name>` for the chat's own engine. For a chat on Claude that is
  `engines.claude`, whichever account it is on. The maps of engines it passes through are not read. Without an entry that the
  new engine can run, its default is used.
- **To another Claude account, for a chat that started on Claude:** the map of the chat's own account. An entry that names
  another engine's model, or one Claude does not have, is passed over, and the chat keeps its model.
- **Between Claude accounts, for a chat that started on another engine:** no map when the target names a `profile`. It keeps the
  model it was given on Claude. A target without a `profile` follows the first rule, as a move to another engine does.

A chat with no model chosen for it or its agent is not mapped. The notice of a move names the model when one is carried over or
mapped, and only the engine or account when its default runs.

## Migrating a host

This section is for you if **Settings > Engines** says that opencode's own fallback plugin is installed. Such a plugin switches
models without the gateway knowing, so your chain and the notices in the chat no longer match what happened. Move it into the
chain:

1. Run `hundredfold fallback migrate-opencode`. It reads the plugin's `rate-limit-fallback.json` and prints the same thing as a
   chain. Add `--write` to save the default chain to `config.yaml`. That keeps the comments in the file, and it refuses
   if opencode already has a chain.
2. Remove the plugin from opencode's config: the `plugin` entry in `opencode.json`, or `model-fallback.js` in the plugin folder.
   Delete `rate-limit-fallback.json`.
3. Run `hundredfold doctor`. It says where any plugin is left.

Do this on every machine where opencode runs for your agents.

## Limits

- Usage limits, spent quota or credit, and a provider that keeps refusing move a chat. A network error does not.
- Background commands that the agent left running stop when its chat moves. The agent is told which ones.
- An agent in a [scoped department](departments.md) falls back only to Claude accounts and opencode.
- An agent on [another machine](remote-execution.md) falls back only to engines and accounts on that machine.

## Related

- [Fallback for one chat](session-fallback-mode.md)
- [Accounts](accounts.md)
- [Usage limits](usage-limits.md)
- [Account boost](account-boost.md)
- For contributors: [how it works](internals/fallback-chains.md)
