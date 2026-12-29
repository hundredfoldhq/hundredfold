# View files

Files that agents mention or attach open inside the app, so you can read a report or check a picture without looking for it on
the machine.

## Open a file

- **From a chat:** press a file path in a message, such as `docs/plan.md`. It opens in a tab beside the chat.
- **From an attachment:** press a picture or file in a message, or under **Attachments** in the chat's
  [Context panel](chats.md#see-what-is-going-on-in-a-chat).
- **From a Todo:** press a file under the Todo's attachments.

A path is read on the machine where the chat runs. If the agent works on a [remote host](remote-execution.md), you see the
remote file.

A path is a link only when its file opens. A path to a file that is missing, or that you may not read, stays plain text.

To open a path in a browser tab of its own, Ctrl-click it (⌘-click on a Mac).

## What it can show

| Kind of file | An attachment | A path in a chat |
|---|---|---|
| Images | Yes, with zoom. Arrow keys move between several | Yes, with zoom |
| Markdown | Formatted | Formatted |
| Code, text, CSV and logs | With syntax highlighting, up to 1 MB | With syntax highlighting, up to 5 MB |
| Web pages (HTML) | As a page, or as its source | As source |
| PDFs | Page by page, with zoom | No |
| Video and audio | Plays in the app | No |
| Anything else | A card with a button to save it | A note that it can't be previewed |

An HTML preview shows the layout only. Scripts in the file don't run.

A PDF that needs a password can't be opened here. Save it instead.

Large text files are shown without colours, so the page stays quick.

## Save a file

Press the save button at the top of an attachment. A browser downloads it. The phone app opens the share sheet or saves it to
Downloads.

## Limits

- Files that hold secrets, such as private keys, `.env` files and engine logins, are refused.
- The viewer is for reading. To change a file, ask an agent.
- If an agent has moved or deleted a file since it mentioned it, the path no longer opens.

## Related

- [Chats](chats.md)
- [The Todo page](todo-page.md)
- [Run an agent on another machine](remote-execution.md)
