# opencode

[opencode](https://opencode.ai) is an open-source coding agent that works with many model providers. Use it to run agents on
OpenCode Go, OpenRouter or a provider of your own.

What a turn costs depends on the provider you sign in to. Many charge by use, so check before you give it a lot of work.

## Install and sign in

On the gateway's machine, as the user who runs the gateway:

```bash
curl -fsSL https://opencode.ai/v2/install | bash
opencode auth login
```

Choose a provider and follow the prompts. Then see which models you can use:

```bash
opencode models --standalone      # on opencode 1.x: opencode models
```

Put one of them in `~/.hundredfold/config.yaml`, written exactly as it was printed:

```yaml
engines:
  opencode:
    model: opencode-go/glm-5
```

If you leave `model` out, Hundredfold uses the model opencode itself would pick.

You can now choose opencode for an agent or a chat. See [Engines](engines.md#choose-an-engine-for-an-agent).

An agent that works [on another machine](remote-execution.md) uses the opencode and the sign-in on that machine.

**On opencode 1.x, the first chat can take a few minutes to start.** opencode first installs support for plugins, and the chat says so.
It happens once. On another machine, in a scoped department or in a project with its own `.opencode` folder, the wait is the same but
the chat doesn't mention it.

## Supported versions

| | opencode 1.x | OpenCode 2 |
|---|---|---|
| Normal use | Yes | Yes |
| [Server mode](#server-mode-and-the-cli-view) | From 1.18.31 | From 2.0.28 |

Each machine can have its own version. To move from 1.x, see [Upgrade to OpenCode 2](opencode-2-upgrade.md).

## Providers and keys

- **One sign-in for each provider:** use `opencode auth login`. Hundredfold reads no key from `config.yaml`.
- **Two sign-ins to the same provider:** add an [account](accounts.md#add-an-opencode-account).
- **Effort levels** come from the model. The picker offers the levels opencode lists for it, and none when it lists none.

When a provider refuses a turn, Hundredfold stops using what was refused for a while and moves the chat along its
[fallback chain](fallback-chains.md):

| What happened | What is held back | For how long |
|---|---|---|
| The allowance is used up | The provider | Until the reset it states, or one hour |
| The key was refused | The provider | Until you replace the key |
| The model isn't available to you | That model | One hour |

To end this early, use [`hundredfold limits --clear`](usage-limits.md#clear-a-limit-that-has-already-lifted).

## Server mode and the CLI view

Normally Hundredfold starts opencode for one turn at a time. In server mode it keeps opencode running for each chat. You get:

- the [CLI view](cli-terminal.md), which shows opencode's own terminal;
- replies that appear as they are written, instead of all at once;
- [compaction](auto-compaction.md) of long chats, when you turn it on.

```yaml
engines:
  opencode:
    mode: server
```

Each open chat then uses several hundred megabytes of memory. Idle ones are stopped after 15 minutes, and two are kept ready on
each machine. To change that:

```yaml
engines:
  opencode:
    mode: server
    server:
      maxIdle: 2                  # idle chats kept ready on each machine
      maxIdleByHost:
        local: 1                  # the gateway's own machine
        build-server: 6
      idleTtlMs: 900000           # stop an idle one after 15 minutes
```

If opencode can't start as a server, the turn runs the normal way.

What you type into opencode's own terminal stays there. It isn't copied into the chat, though the agent remembers it.

## Usage limits

The [Engines page](usage-limits.md) shows real figures for two providers, with nothing to set up:

- **OpenCode Go:** how much of the five hour, seven day and thirty day limits you have used.
- **OpenRouter:** the credit you have left and what the key has spent.

For any other provider, or as a stand-in when the figures can't be read, give a monthly allowance in US dollars. Hundredfold
then estimates your use from the turns it ran:

```yaml
engines:
  opencode:
    usageLimits:
      monthlyUsd:
        opencode-go/*: 60         # every model of this provider
        opencode-go/glm-5: 15     # this model has its own allowance
```

The estimate treats 20% of the amount as the limit for five hours and 50% as the limit for seven days. When one is used up,
Hundredfold stops starting work on that provider until it frees up. It doesn't count opencode you run yourself.

## Command timeout

An agent's shell command is stopped after 30 minutes, or after 10 minutes on OpenCode 2.6, which waits no longer for a command it
runs in the foreground, so that a stuck one can't hold a chat for ever. The agent is told and carries on. Change the limit with
`commandTimeoutMs`. Commands that OpenCode 2 runs in the background are not stopped. With `commandTimeoutMs: 0` on 2.6, a long
command moves to the background and its reply does not reach the chat.

## Command policy

Hundredfold refuses a shell command that would delete a system folder, a whole home folder or the disk, and tells the agent why.
There is no setting for it. It guards against mistakes and is not a sandbox. See [Security](security.md).

## Settings

These keys go under `engines.opencode`, beside the [common ones](engines.md#settings).

| Key | What it does | Default |
|---|---|---|
| `mode` | `run` or `server` | `run` |
| `server` | Limits for server mode, as above | |
| `accounts` | Extra [accounts](accounts.md#add-an-opencode-account) | None |
| `usageLimits.monthlyUsd` | Monthly allowance by model | None |
| `commandTimeoutMs` | Longest time for one shell command, at most 10 minutes on OpenCode 2.6. `0` turns Hundredfold's limit off | `1800000` (30 minutes) |
| `disableSubagents` | Turns off opencode's own [subagents](native-subagents.md) | `true` |
| `disableFff` | Turns off opencode's file indexer, which can keep a processor busy in large folders | `true` |
| `autoCompact` | [Compaction](auto-compaction.md), in server mode only | Off |
| `subscriptionProviders` | Providers whose "payment required" answer means a used-up allowance, not an empty balance | `[opencode-go]` |
| `reprobeMinutes` | How long to hold back a used-up provider that states no reset | `60` |

## Limits

- There is no CLI view without server mode.
- opencode plugins that switch models on a limit get in the way of [fallback chains](fallback-chains.md).
  `hundredfold doctor` finds them.
- Agents in a [scoped department](departments.md) need server mode and OpenCode 2.0.32 or later. The gateway can't run them on
  Windows. They don't get provider keys from the gateway's environment, so declare the provider as an [account](accounts.md) or sign
  in to it with opencode.
- On OpenCode 2.6, a scoped department's opencode chats are refused while opencode is signed in to an OpenCode Console
  organisation. Run `opencode auth logout` on the machine opencode runs on and declare their models as
  [accounts](accounts.md#add-an-opencode-account), or run those agents on Claude Code.

## Related

- [Upgrade to OpenCode 2](opencode-2-upgrade.md)
- [Accounts](accounts.md)
- [Usage limits](usage-limits.md)
- [Fallback chains](fallback-chains.md)
- For contributors: [how it works](internals/engines-opencode.md)
