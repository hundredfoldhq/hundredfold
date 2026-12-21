# Generated chat titles

A new chat is first named from the start of its first message (`#12 - hey so i have been thinking...`). That is often unclear in the sidebar and the tabs: a greeting, a pasted paragraph. So after the first message, Hundredfold asks a small, cheap model for a short title, and the chat takes it.

## What it does

- One direct completion from the gateway, started beside the first turn and never awaited. It starts no session and no delegation, so no extra chat appears in any list, and the first reply is not delayed by it.
- The model sees the first message (the first 2,000 characters) and answers with a title of at most 60 characters. The title replaces the name everywhere a chat name is shown (sidebar, tabs, session list, search) and the dashboard refreshes on the `session:updated` event.
- It runs once per chat, only for a chat the operator starts by hand. Chats started by agents, delegations, cron, hooks, plugins and calendar runs keep the name they were made with. Held chats and chats with a person's own employee are never sent out for a title.
- A name someone chose always wins. A rename (`PATCH /api/sessions/:id` with a `title`) marks the chat's title as `manual`, and the generated title is written only if the chat still carries the name it was created with, in one compare-and-set statement. A rename that lands while the model is thinking is kept.
- On any failure (no provider or credential, a timeout, an error status, an empty answer) the cut first-message name stays. Nothing is shown to the operator; the gateway log has a line.

## Configuration

```yaml
sessions:
  titles:
    provider: claude        # claude (default) | openrouter | off
    model: claude-haiku-5-5 # optional; the provider's default is used when absent
    timeoutMs: 8000         # optional; clamped to 1000..30000
```

| `provider` | Model by default | Credential |
|---|---|---|
| `claude` (default) | `claude-haiku-5-5` | `ANTHROPIC_API_KEY` in the gateway's environment. Nothing else: a Claude subscription login is for Claude Code and is never used for this call. |
| `openrouter` | `anthropic/claude-haiku-5.5` | The OpenRouter key opencode stores for its `openrouter` provider, else `OPENROUTER_API_KEY`. |
| `off` | | Titles stay the cut first-message name. |

Changing `provider` takes effect for the next new chat, with no restart and no code change. No key goes in `config.yaml`: the keys come from the stores above and are sent only in the request header.

The default is `claude`, so the setting you need to turn titles on is the key: set `ANTHROPIC_API_KEY` in the gateway's environment. With no key the gateway sends nothing and the cut names stay. If you do not want titles at all, set `provider: off`.

## What leaves the gateway

The first 2,000 characters of the first message go to the provider you chose, once per chat, and nothing else does. Nothing leaves unless you have put an Anthropic API key in the gateway's environment (`claude`) or have an OpenRouter key (`openrouter`); with the default `claude` and no key, nothing is sent. Held chats, chats with a person's own employee, and a first message that is an engine command (`/compact`, `/model ...`) are never sent. `provider: off` sends nothing.

The `claude` provider calls `https://api.anthropic.com/v1/messages` with `x-api-key`, no sampling parameters and thinking off. It does not use the Claude login that Claude Code runs on: Anthropic's terms keep subscription credentials for Claude Code itself.
