# Notes

Notes are Markdown pages that you and your agents share: decisions, preferences, facts about a project. An agent forgets a chat when it
ends. What it writes in a note, the next one can read.

Notes are off by default. Turn them on in `~/.hundredfold/config.yaml`:

```yaml
gateway:
  notesEnabled: true
```

**Notes** then appears in the menu. No restart is needed.

## Write a note

1. Open **Notes** and press the pencil at the top of the list.
2. Type a title and the text. It is Markdown, and it saves as you type.

The list on the left shows your folders. Search looks through all your notes. To edit an existing note, click its text.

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
- While [memory](memory.md) is on, the note tools refuse an agent's writes to another department's folder or another agent's file.
  Editing the files directly is not refused.

## Related

- [Skills](skills.md)
- [Memory](memory.md)
- [Agents](agents.md)
- [Search and the command palette](search.md)
