# Chats

A chat is a conversation with one agent. Use it to ask a question, hand over some work, or see how a job is going. Everything
the agent does for you is kept in the chat, so you can come back to it later.

The config file and the command line call a chat a *session*.

## Start a chat

1. Press the **New chat** button above the chat list, or press `N`.
2. Under **Who do you want to talk to?**, pick an agent. If you pick nobody, you get your main assistant.
3. Type your message and press Enter. Shift+Enter starts a new line. On a phone, Return starts a new line and the arrow button
   sends.

You can also press an agent's name under **Team** in the chat list to start with that agent.

## Choose the engine, model and effort

A new chat uses the agent's own [engine](engines.md), model and effort. To change them for this chat, open **Context** on the
right of the chat and press the model name under **Model**.

- Pick a model from the list. **Switch engine…** shows the other engines, and your [accounts](accounts.md) if you have several.
- Pick a level under **Effort**. Higher levels think for longer and use more of your limit. Models without effort levels don't
  show the row.

On a phone, a new chat shows its model and effort in a line above the message box. Tap the line to change them.

You can change all of these in the middle of a chat. The change applies to your next message.

## Attach files

Press **+** beside the message box, or paste an image. You can attach images, audio, video, PDFs, Word documents, text, CSV,
JSON and ZIP files, up to 50 MB each. In the phone and desktop apps the limit is 8 MB. What the agent can read depends on its
engine and model.

## Use slash commands

Type `/` at the start of a message to see the commands.

| Command | What it does |
|---|---|
| `/new` | Starts a new chat |
| `/status` | Shows which engine, model and status the chat has |
| `/compact` | Shortens the chat's history to free up space, on Claude and opencode. On Claude you can say what to keep: `/compact keep the decisions` |

Your [skills](skills.md) are listed there too. Pick one to tell the agent to use it.

## Send a message while the agent is working

You don't have to wait for a reply to finish. The arrow to the left of the send button decides what happens to your next
message:

- **Queue** holds it until the running reply is done. This is the default.
- **Send now** stops the running reply and sends yours at once.

The app remembers your choice in this browser. Queued messages wait in the chat as dashed cards. On each card you can edit the
message, cancel it, or send it now. **Send all now** sends the whole queue.

To stop the agent without sending anything, clear the message box and press the red stop button.

## Send a message later

Press the clock button beside the send button, then pick a time. On a phone you can also hold the send button. The message waits in
a strip above the message box, where you can edit it, send it now or cancel it. If the agent is busy when the time comes, the
message queues.

You need an existing chat and some text. A file on its own can't be scheduled.

## Give chats better names

A new chat is named after the start of its first message. To get a short, clear title instead, let a small model write one. It needs
an API key from Anthropic or OpenRouter, because a Claude subscription can't be used for this, and each title costs a very small
amount on that key.

1. Put the key in an environment variable that only this uses, such as `HUNDREDFOLD_TITLES_API_KEY`, where the gateway starts.
2. Name the variable in `config.yaml`:

   ```yaml
   sessions:
     titles:
       provider: claude          # or openrouter
       apiKey: ${HUNDREDFOLD_TITLES_API_KEY}
   ```

Hundredfold then sends the first 2,000 characters of a new chat's first message to that provider, once, and nothing else. It does this
only for chats you start yourself. A name you chose is never replaced, and if no title comes back, the chat keeps its first name.

Without a key in `apiKey`, the default setting sends nothing. With `provider: openrouter`, it also uses an OpenRouter key that
opencode or the gateway already has. `provider: off` turns titles off.

## See what is going on in a chat

![A chat with the Context panel open, showing its Todo, model, fallback and context window](../assets/docs/chats-inspector.png)

The two buttons on the right edge of a chat open its panels. On a phone, press the line of text above the message box.

**Context** shows:

- **Todos:** the [Todos](todos.md) this chat is working on. **Main** marks the one it was started for.
- **Model:** the engine, account, model and effort, and what happens at a usage limit. You can change both here. See
  [Fallback chains](fallback-chains.md).
- **Context window:** how full the model's memory is, and when the chat will be shortened. **Compact now** does it straight
  away. See [Auto-compaction](auto-compaction.md).
- **Attachments**, **Skills and MCP servers**, **Spend** and **Scheduled sends**, when there are any.

**Sessions** shows the chats this one started and the one that started it. Agents start chats when they
[delegate](delegation.md). Choose **Whole tree** or **Children only**.

## Find and tidy your chats

The switch at the top left of the chat list chooses what it shows:

- **Mine:** only the chats you started with **New chat**.
- **All:** every chat, including those started by agents, Slack and other connectors, hooks, the calendar and scheduled runs.
  The list holds the newest scheduled runs; **Scheduled runs** at the end of it opens them all.
- **Tree:** the same chats as **All**, each nested under the one that started it.

Right-click a chat, or press its menu button, for the rest:

- **Pin** keeps it at the top of the list.
- **Rename** changes its title.
- **Duplicate…** makes a copy with the whole history, so you can try something else without touching the original. It works on
  Claude, Codex and Hermes, once the chat has had a reply.
- **Archive chat** takes it off the list and keeps everything. A chat that is still running can't be archived.
- **Delete session** removes it and its messages for good.

To find an archived chat, search for it. It is marked **Archived**, and its menu has **Unarchive chat**.

To archive or delete several at once, press **Select chats** above the list, tick the ones you want, then use the archive or
delete button. **Delete all chats** in an agent's own menu deletes every chat with that agent.

## Point an agent at a chat

In a Todo comment, type `~` and pick a chat, or type the start of its ID. The comment is delivered to that chat as a message.
**Copy Session ID** in a chat's menu gives you the ID.

## Settings

These are under **Settings > Sessions**.

| Setting | Key in `config.yaml` | What it does | Default |
|---|---|---|---|
| **Interrupt on New Message** | `sessions.interruptOnNewMessage` | What a new message does to a running reply when the sender doesn't say. Messages from a [connected chat app](connectors.md) always queue. The **Queue** or **Send now** choice in the app overrides it | on |
| **Archive Sessions When Done** | `sessions.archiveOnDone` | Archives the chats that worked on a Todo when the Todo is done | on |

## Related

- [The workspace](workspace.md)
- [What the chat dots mean](session-statuses.md)
- [Tool calls and thinking](chat-tool-detail.md)
- [Voice mode](voice.md)
- [Search and the command palette](search.md)
- For contributors: [how chat titles work](internals/session-titles.md)
