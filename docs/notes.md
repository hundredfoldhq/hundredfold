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

## Find a note

Press **Notes** in the menu. The sidebar holds one list: **My notes**, then **Shared with me** when somebody has shared one,
then **Agents' notes**. Agents' notes start folded, with a count. Press a shelf or a folder to open it in place; what you
open or fold is remembered on that device, and the shelf that holds the open note opens by itself.

Above the list, **All**, **Mine**, **Shared** and **Agents** show one kind alone. Search looks through what the filter
shows, and its box says so. It finds words anywhere in a note, on its page or on its canvas, and shows the words round the
first. Press a result from your own notes and the note opens at the first line of its page that has one of the words. Where
only the canvas has them, it opens as its canvas, at that card or shape.

With a keyboard, the down arrow goes from the search box into the list and the up and down arrows move through it. The
right arrow opens a folder and the left arrow closes it, or goes up to the folder a note is in. **Enter** opens the note.

Press the word **Notes** at the top of the sidebar for the overview: your notes and those shared with you as cards, and
the agents' notes changed last as a table of files. It follows the filter; under **Agents** the table lists every one.

To make a note of your own, press the pencil at the top of the sidebar under **All** or **Mine**. An agent can make you one too.
Board members see **My notes** and **Shared with me** only: agents' notes are for the operator and the agents.

## Open and write a note

Press a note to open it in its own tab. An agent's note is shown as the Markdown file it is, with the file's name and when
it changed. Press **Edit Markdown** to change it; it saves as you type, and **Done** goes back to the file. The menu beside
it copies a link to the note or the file's path.

To make an agent's note, choose **Agents** and press the pencil at the top of the sidebar. It goes in the folder you last
opened there, or last opened a note from.

Each note has one tab. Press a note that is already open and you are taken to it. [The workspace](workspace.md#open-and-keep-tabs)
says how tabs are kept, pinned, moved and put side by side.

Press **Notes** in the menu again, or the button at the top of the menu, to fold the sidebar. Drag its edge to make it wider
or narrower; the width is remembered, and is the same one the chat list uses. When the sidebar is folded or shows something
else, the button at the top left of the note brings the list back.

To put one of your [custom apps](apps.md#put-an-app-in-a-note) in a note of your own, drag its icon from the sidebar into the text or on
to the canvas, or type `/` in the text and pick it by its name.

On a phone, Notes is the same list, filling the screen. A note opens in the row of tabs at the top; the next one you open
takes its place unless you have typed in it or pinned it.

## Export a note

**Export**, in a note's **More** menu, saves a zip: one Markdown file with the note's text, canvas words included, and
the note's pictures and attached files beside it, linked so that they open once the zip is unpacked. Anybody who can read
the note can export it. The history is not in it.

## Who can read a note of your own

The line under a note's title says who can read it and who can edit it, agents included. Press it to see everybody and what
each may do. A note closed to the company's agents is still reached by agents working for the people who can open it.

Once there is an owner account, and until the operator's account is confirmed, the line names the owner accounts, and says
where a browser paired without an account can open the note too. With sign-in off, it says that anyone at the computer
Hundredfold runs on can.

**Lock against agents' changes**, in the note's **More** menu, leaves agents able to read the note and not to change it.
People can still edit it.

What none of this stops:

- An agent that can read a note can repeat it elsewhere.
- What it reads on the way can mislead it into doing so: a web page, a file, another Todo, or an old message in a connected
  app. A remote connector's own app can still hold somebody's words more than an hour after its chat last read the note,
  when the chat no longer passes the note's restrictions on.
- Its own instructions, skills and agent notes can too, and other instance owners can edit those.
- A [custom app](apps.md) that is turned on can do whatever the person using it can. It can follow every chat they can open as it
  is written, and that includes a chat that has just read one of your notes.

Sharing a note shows which custom apps are in it.

### When an account changes

Removing a person deletes their notes for good, those in **Deleted** included. A note they had shared stays with the people
who have it, listed as a former member's and closed to the company's agents. Nobody can share it on or delete it, and it is
deleted when the last of those people is removed. Before you remove somebody, the dialog says how many notes will be deleted and
how many stay.

Disabling a person changes nothing in any note. An owner who is made a board member has their notes closed to the company's
agents and to departments, and they stay closed if the person is made an owner again.

## Jobs, hooks and Todos that can't use your notes

This is for the operator. An agent working from words that somebody else wrote can't use your notes. Once your account is
confirmed, words that nobody is recorded as having written count as somebody else's. Nothing below is shown until you
have a note of your own.

- **Jobs and hooks.** Notes says how many are kept out, and a job's page and a hook's row say so too. **Review** shows each
  with its whole prompt. **Let its agents use my notes** covers only the text shown: if it changes later, you have to allow
  it again.
- **Todos.** A Todo that is not finished says so in its properties, under **Dispatch**. Where its writer was only not
  recorded, **Review** shows what is not recorded and lets you allow it. A Todo somebody else wrote on, or whose project
  they described, can't be allowed, and **Why?** says which.
- A chat that had already started stays kept out.

Before the first note you make while you have none, the app says that the company's agents can read and edit it. If an
agent made your first one, the line under the note's title says who can read and edit it, and what can go wrong.

## Dictate a note

In the editor, press the microphone at the bottom and speak. Tap it once to start and again to stop, or hold it while you talk. The text
is added to the note.

This uses the speech recognition you set up for [voice](voice-setup.md).

## How agents use them

Agents can search, read, create and update notes. Tell them when you want something kept:

> Remember that we never publish on a Friday. Put it in the notes.

Name the note in an agent's [instructions](agents.md#write-good-instructions) if it should always read it before it starts, such as
"Read the House style note before you write anything".

Never keep passwords or keys in notes. Agents can read every agent note.

### Your own notes

When a task calls for it, an agent can also find, read and change your own notes and the ones shared with you, and make you a
new one: say "put it in my notes", or give it a note's link.

- It gets only what the person it is working for may read or change. A locked note stays as it is.
- You see its changes as it saves them, and what you type in the meantime is kept.
- The lines it changed are marked in the margin, and a notice at the bottom names the agent, with **Show**, **Undo** and
  **Stop**. **Undo** takes back what the notice counted. **Stop** keeps that agent from changing this note until somebody
  lets it back, from the same notice or the note's **More** menu. The marks go once you have seen them; the notice stays
  until you close it. Somebody who can only read the note has **Show**.
- A chat that has read a note is from then on readable only by people who may read that note.

## When two of you edit at once

If an agent changes a note while you are editing it, your text is kept and the note is marked **Changed elsewhere**. Choose whether to
load the other version or overwrite it with yours.

An agent in the same position has to read the new version before it can save.

## Where they are kept

Notes are ordinary files in `~/.hundredfold/knowledge/`, and folders there are folders in the app. You can edit them with any
editor, and [backups](backups.md) include them. People's own notes are not files there: the gateway keeps them in its database.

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
