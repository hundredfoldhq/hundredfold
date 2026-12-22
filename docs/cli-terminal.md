# The CLI view

The CLI view shows an engine's own terminal inside a chat: the same screen you would see if you ran Claude Code or Codex by hand.
Use it to answer a prompt the engine is showing, run one of its own commands, or watch it work.

It works for Claude, Codex, Grok, Antigravity, Hermes and Muse Code, and for opencode in [server mode](engines-opencode.md). Pi
doesn't have one. You can type into it on a computer. On a phone or tablet it is for watching.

Only the operator can open it.

## Open it

Open the **⋯** menu at the top right of a chat and choose **CLI**. Choose **Chat** in the same menu to go back. The choice is
remembered for each chat.

## Send something

There are two places to type, and they do different things.

- **The message box** under the terminal sends an ordinary message. It is queued, recorded in the chat and answered there.
- **The terminal itself** sends your keys straight to the engine, like any terminal. Click it first. A thin outline shows that it
  has the keyboard.

On a phone or tablet, use the message box. The buttons beside it send Enter, Esc, Tab and the arrows, and you swipe to scroll.

## Keys and mouse

| You do | What happens |
|---|---|
| Type, paste, Enter, Esc, arrows | Goes to the engine. On Claude, Esc stops the reply |
| Ctrl+C (⌘C on a Mac) with text selected | Copies it. With nothing selected, Ctrl+C goes to the engine |
| Ctrl+Shift+C, Ctrl+Shift+V | Copy and paste |
| Mouse wheel | Scrolls. Hold Alt to scroll faster |
| Shift+Page Up, Shift+Page Down | Scrolls back through the output |
| Click a web address | Opens it in a new tab |

In opencode the mouse belongs to the engine. Hold Shift while you drag to select text (Option on a Mac).

## Whether what you type reaches the chat

| Engine | A prompt you type in the terminal |
|---|---|
| Claude | Copied into the chat with its reply once it finishes. For an agent on a [remote host](remote-execution.md), only the reply is copied |
| opencode | Not copied into the chat, but the agent remembers it in later messages |
| Codex, Grok, Hermes, Antigravity | Not copied into the chat |
| Muse Code | See [Muse Code](engines-musecode.md) |

Muse Code allows one user of a conversation at a time. While its terminal is open, type there and not in the message box. Close
the CLI view before you send a chat message.

## Working in both places on Claude

- **A message you send while your typed prompt is running waits for it.** The message box says "Waiting for the turn typed in the
  terminal". **Stop** cancels the waiting message and leaves the terminal alone.
- **Finish or clear what you type.** If you leave unsent text in Claude's input line, your next chat message is added to the end
  of it and both are sent together.
- **Wait for a running reply before you type a prompt.** Otherwise Claude can fold your prompt into the reply it is working on. One
  answer then covers both, and your prompt doesn't appear in the chat.
- **Answer safety prompts first.** Don't send a chat message while Claude is asking permission for something you started in the
  terminal. The message could confirm the highlighted choice.
- **Leave Claude's agents list before you use the message box.** Press Esc to go back. A message sent from that screen starts a
  separate conversation.
- **A prompt you stop with Esc is not copied into the chat.**

## Related

- [Terminals](terminals.md), for a plain shell
- [Chats](chats.md)
- [Engines](engines.md)
- For contributors: [how it works](internals/cli-terminal.md)
