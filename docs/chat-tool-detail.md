# Tool calls and thinking

While an agent works, the chat shows what it is doing: its thinking, the commands it runs, the files it changes and what came back.
Use this to follow a job, or to check afterwards how it reached its answer.

## Follow the work

Each tool call is a small chip or card with its status: **Queued**, **Running**, **Done** or **Failed**. Press one to open it. You
see what the agent asked for and what it got:

- **Commands** show the command and its output.
- **File edits** show the lines removed and added.
- **Searches and web pages** show the matches or the response.
- **Pictures** open full size.

If the engine started a helper of its own, press its row to read what the helper did. See
[Engine subagents](native-subagents.md).

After you send your next message, the steps of the last reply fold into one line, such as "Worked for 7m · 6 tools". Press the
line to open them again.

## Read the whole result

A long command or result is shortened. Press **Load full output** or **Load full input** at the bottom of the card to see the rest.
Very large ones are cut for good at 1,000,000 characters of output or 256 KB of input.

Passwords, tokens and keys that the gateway recognises are blanked out before anything is saved.

## Read the thinking

When the engine shares its reasoning, the chat shows **Thinking…** while it is being written and **Thought** afterwards. Press it to
read it.

This works for Claude on the gateway's own machine and for opencode. Claude on a [remote host](remote-execution.md) doesn't send it.

The short notes Claude writes to you between steps aren't reasoning. They show as ordinary messages, as they do in the CLI view. From
a remote host each one appears when the tool call it introduces starts.

To stop Claude sending its reasoning, set this in `config.yaml`:

```yaml
engines:
  claude:
    thinkingSummaries: false
```

## Related

- [Chats](chats.md)
- [The CLI view](cli-terminal.md)
- [What the chat dots mean](session-statuses.md)
- For contributors: [how it works](internals/chat-tool-detail.md)
