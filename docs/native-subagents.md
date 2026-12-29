# Engine subagents

Claude Code and opencode can start helpers of their own inside a chat. Hundredfold turns those off, so that agents hand work to
each other instead.

When an agent [delegates](delegation.md), the work gets its own chat, and you can open it, stop it, reply to it and see what it
cost. A helper inside the engine has none of that.

## Turn them back on

Do this if you use a skill that depends on them, such as a review skill that starts several reviewers at once. There is no
screen for it. In `config.yaml`:

```yaml
engines:
  claude:
    disableSubagents: false
  opencode:
    disableSubagents: false
```

| Key | What it turns off | Default |
|---|---|---|
| `engines.claude.disableSubagents` | Claude Code's `Task` (also called `Agent`) and `Workflow` tools | `true` |
| `engines.opencode.disableSubagents` | opencode's `subagent` tool (`task` in version 1) | `true` |

A Claude chat whose process is already running keeps the tools it started with. An opencode chat picks the change up at its next
message.

## Limits

- Agents are still told to delegate to each other, even when these tools are on.
- If you gave an opencode agent an explicit permission to use subagents in opencode's own config, that permission still applies.
- Other engines are not affected by these settings.

## Related

- [Delegation](delegation.md)
- [Skills](skills.md)
- [Engines](engines.md)
- For contributors: [how it works](internals/native-subagents.md)
