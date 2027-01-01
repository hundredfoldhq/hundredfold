# Generated chat titles

A new chat is first named from the start of its first message (`#12 - hey so i have been thinking...`). That is often unclear in the sidebar and the tabs: a greeting, a pasted paragraph. So after the first message, Hundredfold asks a small, cheap model for a short title, and the chat takes it.

## What it does

- One direct completion from the gateway, started beside the first turn and never awaited. It starts no session and no delegation, so no extra chat appears in any list, and the first reply is not delayed by it.
- The model sees the first message (the first 2,000 characters) and answers with a title of at most 60 characters. The title replaces the name everywhere a chat name is shown (sidebar, tabs, session list, search) and the dashboard refreshes on the `session:updated` event.
- It runs once per chat, only for a chat the operator starts by hand. Chats started by agents, delegations, cron, hooks, apps and calendar runs keep the name they were made with. Held chats, chats with a person's own employee and chats that carry a [private board's](private-boards.md) mark or a note's mark from the start are never sent out for a title.
- A name someone chose always wins. A rename (`PATCH /api/sessions/:id` with a `title`) marks the chat's title as `manual`, and the generated title is written only if the chat still carries the name it was created with, in one compare-and-set statement. A rename that lands while the model is thinking is kept.
- On any failure (no provider or credential, a timeout, an error status, an empty answer) the cut first-message name stays. Nothing is shown to the operator; the gateway log has a line.

## Configuration

```yaml
sessions:
  titles:
    provider: claude        # claude (default) | openrouter | off
    apiKey: ${HUNDREDFOLD_TITLES_API_KEY}  # the variable holding the provider's API key, never the key itself
    model: claude-haiku-5-5 # optional; the provider's default is used when absent
    timeoutMs: 8000         # optional; clamped to 1000..30000
```

| `provider` | Model by default | Credential |
|---|---|---|
| `claude` (default) | `claude-haiku-5-5` | An Anthropic API key, in the variable `apiKey` names. Nothing else: a bare `ANTHROPIC_API_KEY` is not read, and a Claude subscription login is for Claude Code and is never used for this call. |
| `openrouter` | `anthropic/claude-haiku-5.5` | The variable `apiKey` names; without `apiKey`, the OpenRouter key opencode stores for its `openrouter` provider, else `OPENROUTER_API_KEY`. |
| `off` | | Titles stay the cut first-message name. |

Changing `provider` takes effect for the next new chat, with no restart and no code change. No key goes in `config.yaml`: `apiKey` is only ever a `${VAR}` reference (a literal value is ignored and logged), and the key is sent only in the request header. `GET /api/config` shows `apiKey` redacted.

The default is `claude`, so turning titles on takes two steps: put an Anthropic API key in a variable of the gateway's environment, and name it in `apiKey`. With no `apiKey` the gateway sends nothing and the cut names stay. If you do not want titles at all, set `provider: off`.

**Pick a variable nothing else reads**, such as `HUNDREDFOLD_TITLES_API_KEY`. When the config loads, the gateway takes that variable out of its own environment and keeps it for this call alone, the way it keeps the voice provider keys: no engine, MCP server, hook or shell it starts inherits it, so no model with a shell can read or spend it. Naming `ANTHROPIC_API_KEY` would withdraw it from every other process too. With `provider: off` the variable is left where it is.

For `claude`, `model` must accept thinking turned off: the Haiku models do; Opus, Sonnet and Fable models answer `400` and the cut name stays.

## What leaves the gateway

The first 2,000 characters of the first message go to the provider you chose, once per chat, and nothing else does. Nothing leaves unless `apiKey` names a variable that holds a key (`claude`), or there is an OpenRouter key (`openrouter`); with the default `claude` and no `apiKey`, nothing is sent. Held chats, chats with a person's own employee, chats that carry a private board's mark or a note's mark from the start, and a first message that is an engine command (`/compact`, `/model ...`) are never sent. `provider: off` sends nothing.

The `claude` provider calls `https://api.anthropic.com/v1/messages` with `x-api-key`, no sampling parameters and thinking off. The `openrouter` provider calls `https://openrouter.ai/api/v1/chat/completions` with reasoning effort `none`, so the token allowance goes to the title. The key is held by the gateway alone (see above), never by a process it starts. It does not use the Claude login that Claude Code runs on: Anthropic's terms keep subscription credentials for Claude Code itself.
