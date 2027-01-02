# Contract: what people see

Tried in the real app with throwaway code ([research.md](../research.md), section 6). The pictures are on the pull request.

## The sidebar

One list that scrolls as one. Today there are two, folders above notes, and a folder and a note look alike.

```text
Notes                       [new]
[ Search                        ]
(All)  Mine  Shared  Agents
My notes
  v Product
      Release plan
      Product brief
    Reading list
Shared with me
    Launch budget             (AF)
Agents' notes                9 >
```

- Folders open in place. A note is one line: its icon and its title. No preview, no date.
- The icon says what it is: a page, a page with a canvas, or a Markdown file.
- A shared note shows its owner's round picture. A locked note, and one closed to agents, shows a small mark.
- The open note is marked: the one in the tab in front. A row can be dragged (see Tabs).
- **Agents' notes** starts folded, with a count. It opens by itself when the open note is in it. What somebody folds or opens
  is remembered on that device.
- **Shared with me** is left out while there is nothing in it. Somebody who does not get agent notes (FR-018) sees neither
  that shelf nor the Agents filter.
- The filter shows one kind alone, and also decides what the overview shows. Search covers what the filter shows, and says so.
- New makes a human note in the open folder. A new agent note is made from the Agents filter.

## Tabs

A note is a tab, by the rules chats already have. Nothing new to learn, and a note can sit beside a chat.

| Do this | And |
| --- | --- |
| Click a note | It opens as a preview, its title in italics. The next note clicked takes its place. It never takes a chat's |
| Double-click its tab, or type in the note | It is kept |
| Drag it to a row of tabs | It opens there, kept |
| Drag it to the edge of a pane | It opens beside what is there |
| Click or drag a note that is open | Its tab is shown, or moves. One tab for each note |
| Reload | The same tabs in the same places |

- The tab has the note's icon and title, as in the sidebar. Renaming the note renames both at once.
- The tab's id is `note:` and the note's address. The title is asked for, so a note the reader has lost shows "Note" and says
  that it is not available.
- Pinning, closing, bringing back, the keyboard and the phone's row of tabs come with the tab, unchanged.

## The overview

Pressing the word **Notes** shows every note at a glance, in the Notes tab. It is also what opens when no note is open. A note
picked there opens in a tab of its own, and the overview stays.

| Filter | What is shown |
| --- | --- |
| All | My notes and Shared with me as cards, then the five agent notes changed last |
| Mine, Shared | Cards: title, first lines, folder or owner, when it changed, whether it has a canvas |
| Agents | A table: title, file, when it changed. The newest first |

## A human note

The bar holds five things at most, left to right:

| What | Rule |
| --- | --- |
| Where it is | Shelf and folder. The title is on the page, so it is in the bar only on the canvas |
| Who else is here | See below. Nothing at all when nobody is |
| Canvas | One button with an icon, not a pair. On the canvas the same button goes back to the page. Also in More, in words |
| Share | The owner only |
| More | Canvas, lock, hide from agents, history, move, export, delete |

Under the title, one quiet line says who can read and who can edit the note (FR-035):

| The note | The line |
| --- | --- |
| The operator's, as made | "Only you and the company's agents can read and edit this" |
| Locked, whoever owns it | Agents move to "can read it", as in "Only you can edit this. The company's agents can read it". The sidebar's lock mark starts the line |
| Closed to the company's agents, or a board member's own | "Only you and agents working for you can read and edit this" |
| Opened to a closed department | The department is named after the company's agents, with what it may do |
| Shared | The people come after "you", by name up to two and then as a number. Who can only read is said apart: "Ana can read it" |
| The operator's, before their account is confirmed | The other owners are named, because they can read it too (FR-033) |
| Somebody else's, shared with the reader | Whose it is, what the reader may do, and whether the company's agents can read or edit it |

Pressing the line shows everyone who can open the note and what each may do, and below that what is not stopped, in the words
the help uses. On the canvas the same line is the first in More.

**Who else is here**

- Never the reader. They know they are here.
- A round picture each: initials for a person, their emoji for an agent. No names in the bar. The name shows on hover, on
  focus, and to a screen reader.
- A person is there while they have the note open. An agent is there only while it is changing the note, with a ring round it.
- Three at most, then "+2", which lists the rest.

**What an agent changed**

- A thin line in the margin beside each changed block, and the agent's emoji beside the first of each run.
- The notices sit under the note's words, never over them.
- One notice at the bottom: "Release agent changed 4 lines", with Show, Undo and close. A second change by the same agent
  updates it instead of adding another. On the canvas it sits at the top, clear of the toolbar.
- The margin marks go after the reader has seen them for 20 seconds, or closes the notice. History keeps the change.
- Removed lines are counted ("changed 3 lines, removed 1"). Where nothing changed is still there, there is no Show.
  Where somebody else's change was open as the agent saved, and so may have taken the line out, it says "1 line it
  touched is gone" and blames nobody.
- What an agent did before a restore that still stands is not counted, even where the restored version holds it.
- Whoever may edit also has Undo and Stop. Undo takes back what the notice counted, newest first, says how far it is, and
  stops at the first refusal, saying what was and was not taken back. Where a refusal names an earlier version, whoever may
  edit can restore it: the last thing in the notice, asked about first with the version's time and that everything written
  since, by everybody, goes. The notice can then take the restore back. An agent whose chat has no
  name can only be stopped with every other such agent, and the words say so. A stop also holds whatever a stopped agent
  starts, named or not, and the notice says that once it is stopped. A stopped agent can be let back from the notice or from More.
- A change is new until the reader has seen it: the browser keeps the id of the last one seen. With none kept, the last
  day's are new.

**The canvas**

- A page whose canvas has cards of its own ends with one row: "On the canvas", and the cards' first words. It opens the canvas.
- A note opens as the page, unless the link is to a card.

## A custom app in a note

```text
+-----------------------------------------------+
| (icon) Meal prep                   [open] [...]|
|-----------------------------------------------|
|                                               |
|   the app                                     |
|                                               |
+-----------------------------------------------+
```

- A thin frame, as wide as the words. The bar always shows, with the app's icon and name.
- **Open** shows the app in a tab, at the page it is at here.
- **More**: Show its panel or Show its page, where it has both; Always open here, when the reader has gone to another page
  in it that a note can hold; Small, Medium and Large, on the page; Move up and Move down, on the page;
  Remove from the note. Somebody who can only read the note has no More.
- On the page the editor's own handle at the left moves it, which needs a mouse, or **Move up** and **Move down** do, a block
  at a time. So do Ctrl+Alt+Up and Down, or Cmd+Option, for any selected block. The right and lower edges and the corner resize it. A finger
  takes hold of the two grips, and scrolls anywhere else. The edges
  show a short grip when the pointer is over the app. On the canvas it is selected, moved and resized as a card is.
- While it is in use it has a ring in the accent colour.

**Putting one in**

| Do this | And |
| --- | --- |
| Drag its sidebar icon between two lines | A line shows where it will go |
| Drag it onto the canvas | An outline shows where it will stand. It goes where it is let go, and is selected |
| Drag it out of its card on the canvas, by its handle | The same. The same handle takes it back between two lines |
| Type `/` and its name | It goes below that line, or in its place where nothing else is on it. Apps are a group of the menu, **Your apps**, before the dates |
| Drag it near the side or lower edge of the note, or onto the tabs | It opens beside the note, or as a tab, as today |

**When it is not running**, the same frame and bar, with one line in the middle:

| Why | What it says |
| --- | --- |
| It opens at a page other than its first, and this reader has not started it there | "Opens at /freezer", and **Start** |
| Four are running already | **Start** |
| It is off | "This app is off." An owner also gets **Turn it on in Settings** |
| It is not there | "This app is not installed." |
| It could not load, or was not ready in 10 seconds | "This app could not load.", the reason where the reader may see it, and **Start** to try again |
| The dashboard is open at an address no browser frames an app at | "This app can't run at this address.", and what address to open instead |
| The reader has no custom apps | "You can't use custom apps here." The bar says "Custom app" and has no icon of its own |
| What the note says of it is not plain | "This app can't be shown." |
| The Mac or Windows app | "Apps don't run in the installed app yet.", and **Open in the browser** |
| It left its own page, or kept taking the keyboard | that it was stopped, and why |
| The canvas on a phone | the app's name, and **Open**, which is all of the box |

Before the editor has loaded, an app is this frame and bar with nothing in it, at its size, so that nothing moves when the
editor takes over.

## An agent note

It looks like the file it is: a frame with the file's name in code letters, when it changed, and **Edit Markdown**, which
opens today's editor. The bar holds where it is, **Copy to my notes** (FR-013) and More. No Share, no canvas, nobody else here.

**Copy to my notes** is there for everyone who gets agent notes, and the copy belongs to whoever pressed it. It is left out on
the files FR-015 names.

## On a phone

The same list fills the screen, filter included. A note's bar keeps who is here, the canvas and More; Share moves into More.
Not drawn yet: it is tried on real phones in stage 4.

The canvas on a phone is only for looking at: one finger moves it, the bar holds zoom and Fit alone, and a line says
"View only on a phone". The page of the same note is typed in as ever. A phone is a touch screen whose short side is
narrow, so a tablet and a narrow window on a computer are not one.

The canvas cannot remove a card that the page shows, since that is the note's writing. What can be undone is kept when a
note changes between page and canvas. Where the canvas cannot be fetched, the page is shown again and that is said.
