# Muse Code

[Muse Code](https://dev.meta.ai) is Meta's coding agent. You can use it on a Muse subscription or pay by use with an API key.

## Install and sign in

On the gateway's machine, as the user who runs the gateway:

```bash
curl -fsSL https://dev.meta.ai/install.sh | bash
muse login
```

To pay by use instead, set `META_API_KEY` in the environment that starts the gateway. If both are there, the key wins.

## Use it

Choose Muse Code for an agent or a chat, as with any [engine](engines.md#choose-an-engine-for-an-agent):

```yaml
engine: musecode
model: muse-spark-1.3
```

Hundredfold reads the models and their effort levels from Muse Code once it is signed in. Until then it offers `muse-spark-1.3`,
`muse-spark-1.2` and their `-contributor` versions.

Muse Code runs without asking for approval and outside its own sandbox, like the other engines. It also trusts the folder it
works in, so the rules and hooks in that folder apply. Keep code you don't trust out of your agents' folders.

An agent [on another machine](remote-execution.md) uses the Muse Code and the sign-in on that machine.

## The CLI view

The [CLI view](cli-terminal.md) opens Muse Code's own terminal on the same conversation. Muse Code lets one program use a
conversation at a time, so:

- type in the terminal while it is open. The message box doesn't start turns in this view;
- you can't open it while a turn is running;
- a turn fails with "close it to continue" if someone has the terminal open. Close it and send the message again.

Open it after the first turn. A terminal opened earlier starts a conversation of its own.

## Usage limits

After its first turn, the **Engines** page shows the five hour and weekly limits of your Muse subscription. The figures come from
the last turn, so they can be old. See [Usage limits](usage-limits.md).

When a limit is reached, chats wait for the reset or move along the [fallback chain](fallback-chains.md).

## Settings

```yaml
engines:
  musecode:
    bin: muse                   # the full path, if Hundredfold can't find it
    model: muse-spark-1.3       # for chats and agents that name no model
    effortLevel: medium         # used when the model offers it
    fallback: [claude]          # where to go when Muse Code can't serve a turn
```

Muse Code's reminder agents make extra model calls in every turn. To turn them off for one agent, add this to the agent's file:

```yaml
cliFlags: ["-c", "run.reminder_roster=[]"]
```

## Limits

- There is no CLI view for an agent on another machine.
- Agents in a [scoped department](departments.md) can't use it.
- An MCP server that doesn't start is left out without a message. If an agent seems to lack its tools, ask it to list them.

## Related

- [Engines](engines.md)
- [Usage limits](usage-limits.md)
- [Fallback chains](fallback-chains.md)
- For contributors: [how it works](internals/engines-musecode.md)
