# Hermes

[Hermes](https://hermes-agent.nousresearch.com/) is an open-source agent from Nous Research that works with many model providers
and keeps its own memory and skills.

Unlike an engine on a subscription, Hermes pays the provider you connect, often by use. Check the price before you give it a lot
of work.

## Install and sign in

On the gateway's machine, as the user who runs the gateway:

```bash
curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash
hermes model        # choose a provider and a model, and sign in
```

Hermes keeps its provider settings in `~/.hermes`. Hundredfold doesn't read or change them. Run `hermes` once and send a message
to check that it answers.

## Use it

Choose Hermes for an agent or a chat, as with any [engine](engines.md#choose-an-engine-for-an-agent). Its models are written
`provider:model`:

```yaml
engine: hermes
model: openai-codex:gpt-5.5
```

Hermes gets the [company tools](mcp.md) and runs without asking for approval, like the other engines. Replies appear in the chat
as they are written.

The [CLI view](cli-terminal.md) opens Hermes's own terminal beside the chat. Messages you send from the message box don't run in
that terminal, and what you type into it isn't copied to the chat.

## Settings

Hermes needs no settings. You can add these to `~/.hundredfold/config.yaml`:

```yaml
engines:
  hermes:
    bin: hermes                      # the full path, if Hundredfold can't find it
    model: openai-codex:gpt-5.5      # for chats and agents that name no model
```

The model list comes from Hermes itself.

## If something is wrong

- **Hermes isn't offered in the picker.** Hundredfold can't find the program. Run `which hermes` and put the path in `bin`.
- **Every turn fails at once.** The provider isn't set up. Run `hermes doctor`, then `hermes model`.
- **The model list is short or old.** Hermes didn't answer in time, often for the same reason. Fix the provider, then use
  **Refresh models** in the model picker.

## Limits

- There are no effort levels.
- It can't run on [another machine](remote-execution.md) or in a [scoped department](departments.md).
- The **Engines** page shows no usage for it, and its sign-in shows as **Unknown**.

## Related

- [Engines](engines.md)
- [Engine sign-ins](engine-logins.md)
- [Fallback chains](fallback-chains.md)
- For contributors: [how it works](internals/engines-hermes.md)
