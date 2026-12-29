# Compacting long chats

A long chat costs more with every message, because the engine reads the whole conversation again each time. Compacting replaces
the older part with a summary. You can do it yourself, and Hundredfold does it for you when a Claude chat gets large.

It works with Claude, and with [opencode](engines-opencode.md) in server mode. Other engines manage their own context.

## Compact a chat now

Send this in the chat:

```
/compact
```

With Claude, you can say what to keep: `/compact keep the list of open questions`. opencode ignores the extra words.

You can also open the panel beside the chat and press **Compact now** under **Context window**. That section shows how full the
chat is and the size at which it will be compacted.

When it finishes, a line in the chat gives the size before and after:

> Context compacted: 180k tokens → 9.0k tokens.

Your messages stay on screen. Only what the agent carries forward is shortened, so it can forget a detail that the summary
left out.

## When it happens by itself

Before it runs your next message, Hundredfold compacts a Claude chat in two cases:

- **It is large.** The chat has reached 400,000 tokens.
- **It is large and has gone cold.** The chat has been idle for over an hour and holds at least 100,000 tokens. Claude's cached
  copy of the conversation has expired by then, so reading it again would cost full price.

Your message waits, then runs on the shorter chat. If the compaction fails, your message runs on the full chat instead.

opencode chats are compacted by themselves only if you turn it on.

## Change when it happens

There is no screen for this. In `config.yaml`:

```yaml
engines:
  claude:
    autoCompact:
      maxContextTokens: 300000
  opencode:
    mode: server
    autoCompact:
      enabled: true
      maxContextTokens: 300000
```

| Key | What it does | Claude | opencode |
|---|---|---|---|
| `enabled` | `false` turns both cases off. opencode needs `true` | on | off |
| `maxContextTokens` | Compact at this size | `400000` | not set |
| `cacheWindowSeconds` | How long a chat is idle before it counts as cold | `3600` | `300` |
| `minContextTokens` | Leave cold chats smaller than this alone | `100000` | `100000` |

If you use Claude with an API key, set `cacheWindowSeconds` to `300`, because its cache lasts five minutes by default.

Don't set `maxContextTokens` too low. An agent's instructions and tools can take 50,000 to 100,000 tokens on their own, and
compacting can't remove those.

## When an agent compacts itself

An agent working on something long can compact its own chat. It writes down what it is doing and what comes next, ends its
reply, and picks up from that note after the compaction. It can do this once every ten minutes.

It can also ask to carry on with another engine, account or model at the same time. You see a line in the chat when it does.

## Limits

- The size is checked between messages. One long piece of work can grow past the limit before the next check.
- Claude Code also compacts by itself in the middle of a reply when the model's own limit is near.
- A chat that needed only one more short message saves little by being compacted.

## Related

- [What the chat dots mean](session-statuses.md)
- [Statistics](statistics.md)
- [opencode](engines-opencode.md)
- For contributors: [how it works](internals/auto-compaction.md)
