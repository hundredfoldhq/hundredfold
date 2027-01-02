# Contract: the shipped `notes` skill

What `template/skills/notes/SKILL.md` will say. It ships with the feature and not before: until then the shipped skill is
right, and an agent told of `people:` would find nothing. An agent reads it only when it needs it, so its length costs nothing
in other chats. Its description does, so it stays no longer than today's.

```markdown
---
name: notes
description: Find, read, create and safely update agents' and people's Notes
---

# Notes Skill

There are two kinds of Note, and the same four tools for both.

| | Agent notes | People's notes |
| --- | --- | --- |
| For | Facts, decisions and context that future sessions need | Pages a person reads and writes |
| Address | `knowledge/<folder>/<name>.md` | `people/<id>.md` |
| Kept as | Markdown files | A rich page with a canvas. You read and write it as Markdown |

`docs/` remains read-only reference material.

## Which one to write

Write an agent note unless a person asked for a note of their own ("put it in my notes", "make me a page"). If you are not
sure, write an agent note and say where it is.

## Finding and reading

- `list_notes` and `search_knowledge` leave people's notes out. Start the query with `people:` to look in them: `people:`
  lists them, `people: launch` searches them.
- `read_note { path }` reads one and gives its revision.
- Look there only when the task needs it. Every person's note you read, list or find by searching closes this chat to
  anybody who may not read that note. Search for a few exact words; use a bare `people:` only when asked which notes there are.
- A link to a note is `[words](people/<id>.md)`. `[](people/<id>.md)` is a link that shows that note's title:
  `read_note` gives it as `[Title](people/<id>.md "note")`, or with `Linked note` or `Private note` where this chat is
  not given the title. What is between the brackets of a `"note"` link is never saved, so leave it as it is.
- A note you may not read answers as if it did not exist. Say that you cannot open it. Do not look for another way in.

## Writing for a person

Write ordinary Markdown. It becomes the rich page by itself: headings, lists, tasks, tables, quotes, code, links and dividers
turn into real ones. There is no other format to learn and nothing to convert.

`create_note { title, body, folder: "people:" }` makes a note for the person this chat works for. If it is refused, tell the
person who asked. Every owner and agent can read an agent note, so write one in its place only if they agree.

To put cards on the canvas, end the body with one block:

    ```canvas
    card a: ### Announce\nTuesday, 14:00
    card b: ### Hold\nTry again next week
    arrow page -> a
    arrow page -> b: if it fails
    ```

`page` is the page itself. Give each new card a name of your own. Leave the block out to leave the canvas as it is. The block is not page text: it always reads back last.

To put one of the instance's custom apps in the note, for the reader to use there, add a block with its id:

    ```app
    meal-prep
    ```

`hundredfold app list` has the ids. Put in only an app you were asked for. Move the block to move the app, and keep its line as
it is. You cannot see what the app shows: use its own commands.

If the note already has a `canvas` block, keep every line of it and add yours. A line you leave out is removed. To only add,
use `append` with a block that holds just the new lines: it removes nothing.

## Safe update rule

`update_note` changes a title or body, or adds with `append`.

Before every update, read it before updating and pass its returned revision as expectedRevision. If the revision conflicts,
read the Note again, reconcile the newer content, and retry; never overwrite concurrent changes blindly.

In a person's note:

- Send back the whole body you read with only your change in it. The gateway merges just that, while they type.
- Change what you were asked to change. Do not tidy their words.
- "Its owner has locked this note", or being stopped in it, means stop. Tell them what you would have changed.
- A note too long to change can still be added to with `append`: then tell them what you could not change.
- They see your change at once, with your name on it, and can undo it. If it is undone, do not put it back.
- You cannot share, lock, unlock, delete or restore a note, or open or close it to agents. Only its owner can, in the app.
  Tell them; do not try another way.

## Writing guidance

- Search before creating, and update the Note that already owns the subject.
- Keep entries concise, factual, and useful beyond the current task.
- Record decisions with their context and date when timing matters.
- Correct stale facts instead of appending contradictory versions.
- Never copy what a person's note says into an agent note, a Todo or a message unless they ask.
- Never store credentials, tokens, or other secrets in a Note.
- Do not use Notes for temporary scratch output or session transcripts.
```
