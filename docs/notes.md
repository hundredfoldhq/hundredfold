# Notes

Notes are Markdown pages that you and your agents share: decisions, preferences, facts about a project. An agent forgets a chat when it
ends. What it writes in a note, the next one can read.

Notes are on by default and **Notes** is in the menu. To turn them off, set this in `~/.hundredfold/config.yaml`:

```yaml
gateway:
  notesEnabled: false
```

That removes Notes from the menu and search, and takes the note tools away from agents. No restart is needed for the app;
an agent that is already running keeps its tools until it next starts.

If your config already has `notesEnabled: false`, which `hundredfold setup` used to write, delete the line to turn Notes on.

## Write a note

1. Press **Notes** in the menu. Your folders and notes open in the sidebar.
2. Press the pencil at the top of the sidebar.
3. Type a title and the text. It is Markdown, and it saves as you type.

Press a folder to list its notes, those in its sub-folders included, and a note to open it in its own tab. Search looks
through all your notes, whichever folder you were in. To edit an existing note, click its text.

Each note has one tab. Press a note that is already open and you are taken to it. [The workspace](workspace.md#open-and-keep-tabs)
says how tabs are kept, pinned, moved and put side by side.

Press **Notes** again, or the button at the top of the menu, to fold the sidebar. Drag its edge to make it wider or
narrower; the width is remembered, and is the same one the chat list uses. When the sidebar is folded or shows something
else, the button at the top left of the note brings the list back.

On a phone, Notes shows your folders, then a folder's notes, then the note, one screen at a time. A note opens in the
row of tabs at the top; the next one you open takes its place unless you have typed in it or pinned it. Search there
looks in the folder you are in; open **All Notes** to search everything.

## Dictate a note

Press the microphone at the bottom of a note and speak. Tap it once to start and again to stop, or hold it while you talk. The text
is added to the note.

This uses the speech recognition you set up for [voice](voice-setup.md).

## How agents use them

Agents can search, read, create and update notes. Tell them when you want something kept:

> Remember that we never publish on a Friday. Put it in the notes.

Name the note in an agent's [instructions](agents.md#write-good-instructions) if it should always read it before it starts, such as
"Read the House style note before you write anything".

Never keep passwords or keys in notes. Agents can read all of them.

## When two of you edit at once

If an agent changes a note while you are editing it, your text is kept and the note is marked **Changed elsewhere**. Choose whether to
load the other version or overwrite it with yours.

An agent in the same position has to read the new version before it can save.

## Where they are kept

Notes are ordinary files in `~/.hundredfold/knowledge/`, and folders there are folders in the app. You can edit them with any
editor, and [backups](backups.md) include them.

## Limits

- There is no history of earlier versions. Keep the folder in git if you want one.
- You can't delete or move a note in the app. Delete or move its file.
- Agents in a [closed department](departments.md) have notes of their own and can't read the rest. This works even when Notes are off.

## Related

- [Skills](skills.md)
- [Agents](agents.md)
- [Search and the command palette](search.md)
