# Feature Specification: Notes as live pages with a canvas

**Feature Branch**: `spec/notes-canvas`

**Created**: 2026-12-30, against `main` at e146adfb8. Lines checked at f993af87d

**Status**: Draft, clarified and planned: [plan.md](plan.md), [tasks.md](tasks.md).

**Input**: Use the same open-source canvas as AFFiNE in Notes. Copy the code where its licence allows, with attribution,
and write our own version of the rest. Notes must be simple to use, with a way to move off Markdown. Any agent can change
a note, and the change shows on the page as it happens. Cover what a real notes product needs, such as search.

## Clarifications

### Session 2026-12-30

- Q: Once notes move to the new editor, what happens to the Markdown files underneath? → A: Notes for agents and notes for
  people need to be different. Agents have their own, in Markdown. Human notes are made for people, and agents can read
  them.
- Q: Can agents change human notes, or only read them? → A: Yes, live, with one-click undo, and a lock that makes a note
  read-only for agents.
- Q: How does an agent that is not in one of the operator's own chats, such as one working on a Todo, reach the operator's
  notes? → A: Always, for all of them. Single notes can be closed.
- Q: What should change after seeing the first pictures? → A: The sidebar needs a new layout, and a way to show each kind
  of note by itself. The Page/Canvas pair and the name badges at the top go: they take space and do not say what they mean.
  Agents need a clear way to read human notes, taught by the notes skill, and what they write in Markdown should become the
  rich format by itself.
- Q: Which of three sidebars? → A: Shelves: one list, with the reader's own notes first, shared ones next, and agents' notes
  folded away. The icon of a note must be the same in the sidebar and on its tab.
- Q: What else? → A: Several notes open at once, each in a tab, which can be dragged and dropped as chats can.
- Q: Who gets human notes in the first release? → A: Everyone with an account gets private notes of their own, and can
  share a note with somebody to read or to edit.

What this spec takes from the first answer:

- There are two kinds of note, side by side in Notes. Neither is a copy of the other.
- Agent notes stay as they are today. Only human notes get the new page and canvas.
- Nothing is converted by an upgrade. The operator can turn a single agent note into a human note.

What it takes from the ones about agents and sharing:

- A note is private until its owner shares it. Notes follow the rules private boards already have. They differ in
  three places, named below: removed accounts, chats that read a note since deleted, and who counts as behind a chat.
- An agent working for a person sees what that person sees, and never decides for them who else may.
- The operator's notes are open to the company's agents, to read and to edit. For the operator, private means private from
  people. Everyone else's notes are closed to the company's agents.
- Agent notes stay with the operator and the agents. Other people do not get them.

## Problem

Notes is where the operator and the agents keep what should outlast a chat. Checked on `main` at e146adfb8:

- One format serves two readers. Agents want plain text they can search, compare and edit. People want a page.
- Writing a note means writing Markdown in a plain text box (`packages/web/src/routes/notes/note-editor.tsx:332`). Reading
  and writing are two modes.
- Two writers collide. Each save replaces the whole body against the revision it read
  (`packages/hundredfold/src/notes/store.ts:573`). If an agent saves while the operator is typing, the page stops saving
  and offers "Reload" or "Overwrite" (`note-editor.tsx:94`, `:365`): one side's words go.
- An agent's change arrives as a refetch (`packages/web/src/hooks/use-query-invalidation.ts:229`). Nothing says which
  agent changed what.
- There is no history, and a note cannot be moved or deleted in the app (`docs/notes.md`, "Limits").
- There is nowhere to lay ideas out side by side.
- Search matches exact words by reading every file (`store.ts:681`).

## Terms

- **Agent note**: a Markdown file in `knowledge/`, as every note is today. Written mostly by agents, for agents.
- **Human note**: a note made for people, with two views of the same content: the **page** (reads top to bottom) and the
  **canvas** (cards, shapes and arrows on an open board).
- **Owner**: the person who made a human note. **Editors** and **viewers** are people the owner shared it with. Where a
  story says "the operator" about a human note, it holds for its owner, and for its editors unless it says otherwise.
- **Block**: one paragraph, heading, list item, task, table, picture, code sample or custom app in a human note.
- **Custom app**: a small program of the instance's own (`docs/apps.md`), with a page, a panel in the sidebar, or both.
- **Live document**: the shared copy of a human note that everyone with it open is looking at.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Write a note without knowing Markdown (Priority: P1)

The operator opens one of their notes and types into it. Headings, tasks and bold look like headings, tasks and bold while
typing. There is no edit mode and no save button.

**Why this priority**: it is what everyone touches first, and useful with no agent involved.

**Independent Test**: someone who does not know Markdown writes a note with a heading, a checklist and a picture, closes
the app, and finds it again by a word in it.

**Acceptance Scenarios**:

1. **Given** a note, **When** the operator clicks in it, **Then** they can type at once, and it is kept without saving.
2. **Given** someone who types Markdown by habit (`# `, `- `, `[] `), **When** they type it, **Then** it turns into a
   heading, list or task.
3. **Given** a note, **When** the operator renames, moves or deletes it in the app, **Then** links to it follow, and its
   owner can restore a deleted note for 30 days.
4. **Given** dictation is set up, **When** the operator speaks, **Then** the words land at the cursor, as today.

---

### User Story 2 - See an agent's changes as they happen (Priority: P1)

The operator has a human note open. An agent updates it. The agent's name shows, the blocks it changed are marked, and the
text appears. The operator keeps typing and loses nothing. A note the operator has locked stays as they left it.

**Why this priority**: without it, the operator and an agent cannot work on one page together.

**Independent Test**: with a note open in two browsers and the operator typing, an agent ticks a task and adds a section
with the note tools it has today. Both browsers end the same, with everyone's words.

**Acceptance Scenarios**:

1. **Given** an open note, **When** an agent saves a change, **Then** it appears without a refresh, marked with the
   agent's name.
2. **Given** the operator is typing in a paragraph, **When** an agent changes that same paragraph, **Then** both changes
   are kept.
3. **Given** others have edited since the agent read the note, **When** it saves, **Then** its change is merged. If the
   version it read is no longer held, it is told to read again and nothing changes.
4. **Given** an agent's change, **When** the operator presses undo on it, **Then** only that change is reversed, even if
   others have edited since.
5. **Given** a locked note, **When** an agent tries to change or unlock it by any route, **Then** the change is refused,
   the agent is told the note is locked, and the note is the same.
6. **Given** an agent in a closed department, **When** it lists, reads or edits, **Then** it
   reaches no human note that has not been opened to that department (FR-011).

---

### User Story 3 - Two kinds of note, each in its place (Priority: P1)

Notes shows the operator's notes first and the agents' notes beside them. The agents' files, folders and tools work
exactly as before the upgrade. The operator can turn an agent note worth keeping into a human note.

**Why this priority**: every instance with Notes on already has notes that agents, instructions and custom apps rely on.

**Independent Test**: upgrade a copy of a real instance. Every file in `knowledge/` is the same, byte for byte. Turn one
note into a human note and compare the text.

**Acceptance Scenarios**:

1. **Given** existing notes, **When** the instance is upgraded, **Then** they are all listed as agent notes and no file
   has changed.
2. **Given** an agent asked a question the operator's notes answer, **When** it asks
   search to include human notes, **Then** it finds the note and reads it as Markdown.
3. **Given** an agent note, **When** the operator turns it into a human note, **Then** they first see what cannot be
   carried over, that text stays in the new note, and the agent note is left as it was.
4. **Given** a human note made from an agent note, **When** the human note is opened,
   **Then** it links to the agent note. The agent note says nothing of the human one, which is private.
5. **Given** any human note, **When** it is exported, **Then** the operator gets Markdown and its pictures.
6. **Given** both kinds of note, **When** the operator picks a filter in the sidebar, **Then** only that kind is listed, and
   the overview shows it in its own way: cards for people's notes, a table of files for agents'.
7. **Given** an agent asked for "a page in my notes", **When** it sends Markdown with a table, tasks and two cards, **Then**
   the operator opens a page with a real table, tasks they can tick, and the cards on its canvas.

---

### User Story 4 - Lay a note out on the canvas (Priority: P2)

The operator switches a note to the canvas, moves cards, draws arrows and adds sticky notes. The page still reads the
same.

**Why this priority**: it is what a text box can never do, but the page is worth having first.

**Independent Test**: turn a note into three connected cards, switch back, and the page reads as before.

**Acceptance Scenarios**:

1. **Given** a note, **When** the operator switches view, **Then** they see the same content.
2. **Given** a card that is only on the canvas, **When** anyone reads the page or an agent reads the note, **Then** they
   are told it exists and can read its text.
3. **Given** an agent asked to lay something out, **When** it adds cards and arrows, **Then** they appear live.

---

### User Story 5 - Find anything (Priority: P2)

Search in Notes and the command palette find words in both kinds of note, canvas cards included, say which kind each
result is, and open at the right place. The agents' search does the same when it asks for human notes (FR-016).

**Independent Test**: search for a word that is only on a canvas card, from each of the three places.

**Acceptance Scenarios**:

1. **Given** a change made a moment ago, **When** anyone searches, **Then** the new words are found.
2. **Given** a result, **When** it is opened, **Then** the note opens at the matching block.

---

### User Story 6 - Go back to an earlier version (Priority: P2)

The operator opens a human note's history, sees who changed what and when, agents included, and restores a version.

**Independent Test**: five changes by the operator and two agents; restore the second; the restore can itself be undone.

**Acceptance Scenarios**:

1. **Given** a note's history, **When** it is opened, **Then** each entry names the person or agent and
   the change, and names the chat it came from only to somebody who may open that chat.

---

### User Story 7 - Share a note with somebody (Priority: P2, privacy itself P1)

Everyone with an account finds Notes in their app, holding only their own notes and the ones shared with them. An owner
shares a note with a person to read or to edit. Both can type in it at once.

**Why this priority**: notes must be private from the first version. Sharing can follow, inside the same release.

**Independent Test**: two people and the operator, each with a note. Nobody finds another's. One shares a note for
editing; both type while an agent edits; the owner takes the access back, and the note is gone from the other's app.

**Acceptance Scenarios**:

1. **Given** a new human note, **When** anybody else looks for it, **Then** it does not exist for them, by any route.
   Another instance owner is no exception once the operator's account is confirmed (FR-033).
2. **Given** a note, **When** its owner shares it to read, **Then** the other person sees changes live, cannot make any,
   and sees no version from before the share.
3. **Given** a note shared for editing, **When** both people and an agent change it, **Then** all changes are kept, each
   with its author's name.
4. **Given** somebody has the note open, **When** the owner takes their access back, **Then** the page closes for them and
   nothing they type afterwards is accepted.
5. **Given** a person asks an agent about a note, **When** that person cannot read it, **Then** the agent cannot
   either, even if the note is open to the company's agents.
6. **Given** a new note of the operator's, **When** a cron job or an agent on a Todo reads or edits it, **Then** it can,
   and the note shows who did what.
7. **Given** the operator closes that note to the company's agents, **When** the same job runs again, **Then** the note
   does not exist for it.
8. **Given** the owner is about to share, **When** the share dialog opens, **Then** it says that the other person's agents
   come with them.

### User Story 8 - Have several notes open (Priority: P1)

The operator opens a note, and then another. Each is a tab, as a chat is. They drag a note from the sidebar beside a chat,
and read one while typing in the other.

**Why this priority**: it is how the rest of the app works, and today a second note takes the place of the first.

**Independent Test**: open three notes and a chat, put two side by side by dragging, reload, and find the same tabs in the
same places.

**Acceptance Scenarios**:

1. **Given** a note in the sidebar, **When** the operator clicks it, **Then** it opens as a preview tab, and the next note
   clicked takes its place. Double-clicking the tab, or typing in the note, keeps it.
2. **Given** a note in the sidebar, **When** the operator drags it to a row of tabs or to the edge of a pane, **Then** it
   opens there and is kept.
3. **Given** a note that is already open, **When** the operator clicks or drags it again, **Then** that tab is shown or
   moved. A note never has two tabs in one window.
4. **Given** open notes, **When** the app is reloaded, **Then** the same tabs are in the same places.
5. **Given** a note the reader may no longer read, whether access was taken back or it was deleted, **When** its tab is
   shown, **Then** the tab says the note is not available and nothing about it, its title included. They may still copy their
   own unsent words. The owner of a deleted note is offered Restore instead.

### User Story 9 - Put a custom app in a note (Priority: P2)

The operator drags an app from the sidebar into a note, between two lines or onto the canvas. It works there as it does in
its own tab. They drag it somewhere else and pull its edge to make it larger.

**Why this priority**: it puts a live tool beside the words about it. It needs the page and the canvas first.

**Independent Test**: drag an app onto a page, use it, move it, resize it, and undo each step. Do the same on the canvas.

**Acceptance Scenarios**:

1. **Given** an open note, **When** the operator drags an app's sidebar icon between two lines, or picks the app from the `/`
   menu, **Then** the app is there and can be used at once. Near the edge of the pane the same drag opens the app beside the
   note, as it does today.
2. **Given** an app in a note, **When** somebody moves or resizes it, **Then** everybody with the note open sees it there,
   at that size, and undo takes back one step at a time.
3. **Given** somebody is typing in the app, **When** they press any key, **Then** nothing in the note changes. **Escape**
   brings them back to the note.
4. **Given** a note opened by somebody who may not use the app, **When** they look at it, **Then** they see a quiet box in its
   place, and the rest of the note works as before.
5. **Given** an app in a note that opens anywhere but at its first page, **When** a reader opens the note for the first time,
   **Then** the app waits until they press **Start**. After that it starts by itself for them in that note, on their other
   devices too. When somebody changes the page it opens at, it waits again.
6. **Given** an agent asked to put an app in a note, **When** it saves the Markdown for one, **Then** the app is there. When
   it saves the note again with the lines in another order, the app has moved and kept its size.

### Edge Cases

- **An agent looks for a human note with a shell**: it is not in `knowledge/`, so the agent has to use the note tools or
  search. The note tools' results say so.
- **The owner locks a note while an agent is changing it**: changes already shown stay and can be undone. Later ones are
  refused.
- **Two agents save the same agent note**: the second is told to read again, as today.
- **An agent makes a note**: it is an agent note, unless it was asked for a human one. A human one belongs to the person
  the agent's chat acts for with full access. A chat that acts for nobody is refused, and told who can read
  an agent note, so that it asks before writing one instead.
- **Work with no person behind it** (a cron job, a board hook, the board walk, most dispatched Todos): it reaches the
  notes that are open to the company's agents, and no others.
- **Somebody else wrote part of what an agent was told** (a board member's Todo or comment, another owner's cron prompt):
  the work reaches none of the operator's notes, whoever started it. Otherwise that person could ask an agent to read them
  out.
- **An agent reads a private note and then writes elsewhere**: its chat closes to people who cannot read the note, as with
  a private board. It is asked not to repeat what it read. Nothing checks what it writes, and the help says so.
- **A note is deleted for good after a chat read it**: the chat stays closed to everyone except those who could read the
  note when it went.
- **Access is taken back while somebody is offline**: nothing they had not yet sent is accepted. They can copy out their
  own unsent words, and nothing else of the note.
- **An account is removed**: the dialog first says how many notes the person has, and how many are shared. Unshared notes
  are deleted with the account. A shared note stays with the people it was shared with, with the access they had, and has
  no owner: nobody can share, lock or unlock it. It is deleted when the last of them leaves it. A private board falls to
  the operator instead. A note does not, because that would show somebody's writing to a person they never shared it with.
- **An account is disabled**: its notes are kept, people it shared with keep their access, and its agents reach nothing.
- **A note links to one its reader cannot open**: the link says "Private note", never the title, and renaming shows
  nothing.
- **The connection drops while typing**: typing continues, the page says it is offline, and the words merge on return. Until
  then only the open page holds them (FR-032), so closing it warns first.
- **Somebody types in a block while another removes it**: the removal stands. Words the remover had not seen are offered to
  whoever typed them, to copy or to put back as a new block where it was. A join, or a change of kind that makes a new block,
  removes the old block in this sense.
- **The gateway restarts or is upgraded with a note open**: nothing typed is lost; an old page reloads before it writes.
- **An agent keeps rewriting a note in a loop**: its writes are limited, and the operator can stop it from the note.
- **Text in a note that reads like an instruction to an agent**: it stays data, as today.
- **A picture or embed in a note from the internet**: it loads only when somebody clicks it, and directly, never through a
  third party's proxy. Otherwise an agent that was misled could send note text out in a picture's address. Pasted HTML
  never runs.
- **An app in a note is turned off, removed or breaks**: a box says so, with its name where the reader may know it. Its block
  stays, and the app is back when it works again.
- **The same app is in a note twice, or in two notes**: each is a view of the one app, with the same shared data. Where
  somebody is in it, and what they have half typed, is theirs alone.
- **An app is moved on the page**: it starts again where it lands. What was typed in it and not yet sent is lost, as when its
  tab is reloaded. Moving it on the canvas, and resizing it anywhere, leaves it running.
- **A note with an app is copied, or an earlier version is restored**: the block comes with it. The app's own data is not part
  of the note, so it is as it is now, not as it was then.
- **Very large human notes**: up to the 2 MB a note can be today (`store.ts:20`), it opens and stays usable.
- **Department instructions** (`knowledge/departments/<slug>/INSTRUCTIONS.md`) and other files the gateway itself reads:
  they are agent notes, and load as they do now.

## Requirements *(mandatory)*

### Functional Requirements

**Editing**

- **FR-001**: A human note MUST be edited where it is read, with no edit mode, no save button and no Markdown to know.
- **FR-002**: Human notes MUST support headings, lists, tasks, tables, quotes, code, dividers, pictures and links to other
  notes.
- **FR-003**: Every human note MUST have a page view and a canvas view of the same content.
- **FR-004**: An owner MUST be able to rename, move, delete and restore their human notes and folders in the app.
- **FR-005**: An open human note's bar MUST hold only where the note is, who else is here, one canvas button, Share, and a
  menu with everything else. Moving between page and canvas MUST be that one button, and never a pair of tabs. A page whose
  canvas has cards of its own MUST say so at its end.
- **FR-037**: The sidebar MUST be one list, scrolled as one: the reader's own notes, those shared with them, then agents'
  notes, folded to begin with. Folders MUST open in place. A filter MUST show one kind alone.
- **FR-038**: Notes MUST have an overview of every note the reader may open. It follows the filter, and shows people's notes
  as cards and agents' notes as a table of files.
- **FR-039**: The two kinds MUST look different when open. An agent note MUST look like the file it is, with its name, and
  offer to copy it to the reader's notes.

**Custom apps in a note**

- **FR-045**: Somebody who can edit a note MUST be able to put a custom app in it, by dragging the app from the sidebar onto
  the page or the canvas, or from the `/` menu, and to move, resize and remove it. Each MUST have a way without dragging.
  Place and size belong to the note: everybody sees the same, and each is one step to undo.
- **FR-046**: An app in a note MUST run in the sandboxed frame the installed apps use, in a browser too, and never in
  the page itself. Nothing it asks for may put it, or another app, in the page. It MUST NOT be told anything of the
  note: its words, title, address, id or readers, or that it changed. It MUST NOT show another site, or take the reader
  away from the note.
- **FR-047**: The block MUST hold only which app it is, a path inside the app, which of its two views is shown, and a size. An
  id or a path that is not plain MUST be refused on every way into a note, and MUST NOT be drawn if it is found in one.
- **FR-048**: An app in a note MUST start by itself only at its first page. At any other path it MUST wait for the reader to
  press Start. The press MUST be kept on the gateway for that person, note, app and exact path, and never in the note or in
  the browser. Only that person, in the app, can set it. Choosing **Always open here** counts as the press. Another app or
  path, and a copy of the note, MUST wait again. It MUST go when the note is deleted, when the person loses the note in any
  way, a change of who the operator is included, and with their account. It MUST NOT come back with the note.
- **FR-049**: Nothing typed in an app may reach the note, and nothing typed in the note may reach an app. An app MUST get
  the keyboard only by the reader's press in it, Enter on its block, or a Tab the editor leaves to the browser, and one that
  takes it MUST have it taken back at once. On the page one press MUST be enough, wherever the reader was typing. A Tab the
  editor uses, as it does to indent a line, MUST NOT count. The keyboard alone MUST be enough to go into an app, and to come
  out of it whatever the app does with its keys: Escape comes out of an app, and Tab out of a page inside it. An inner page
  that keeps Tab for itself is the one exception. An app on the canvas MUST be selected before it can be used, and be in
  front of everything while it is. Its use MUST end when somebody else moves, resizes, covers or changes it.
- **FR-050**: Where an app cannot be drawn, because it is off, gone, broken, or not for this reader, there MUST be a box that
  says so, with the app's name only where the reader may know it. The rest of the note MUST work as before. A reader who
  cannot edit the note may use the app, and cannot move, resize or remove it.
- **FR-051**: Only apps on screen may start, and no more than four may run at once in a window, two on a phone. The note's
  words and editor MUST NOT wait for an app.
- **FR-052**: Agents MUST be able to read which apps are in a note, and to add, move and remove one in Markdown. An app whose
  lines come back unchanged MUST be unchanged, its size included.

**Agents**

- **FR-006**: The agents' existing note tools MUST keep working unchanged on agent notes, and MUST also list and read
  human notes, as Markdown, as far as FR-031 allows. Tool text sent to every agent MUST NOT grow past its budget.
- **FR-007**: An agent's change to a human note MUST appear live and be merged with what others have typed since the agent
  read the note. Nobody's accepted words may be lost. The one exception, words typed into a block that somebody removes
  without having seen them, is offered back to whoever typed them (Edge Cases).
- **FR-008**: Every change to a human note MUST carry who made it: the person, or the agent and its chat. An open note
  MUST mark the blocks an agent changed, and give its name, Show and Undo in one notice.
- **FR-043**: Wherever the app has tabs, each open note MUST be a tab of its own, of both kinds, and behave as a chat's tab does: a click previews, a
  double-click or an edit keeps, and it can be dragged from the sidebar or another pane, pinned, closed, brought back and
  restored after a reload. What the browser keeps for this MUST be the note's address, and never its title or text.
- **FR-044**: A note's icon MUST be the same wherever it is named: the sidebar, its tab, the overview, search and links. There
  are three: a page, a page with a canvas, and a Markdown file.
- **FR-040**: An open note MUST show who else is there, and MUST NOT show the reader to themselves. Each is one small round
  picture, with the name on hover, on focus and for a screen reader. An agent MUST be shown only while it is changing the
  note.
- **FR-009**: An agent's change to a human note MUST take effect at once, and anybody who can edit the note MUST be able
  to undo it in one click. The owner MUST be able to lock a note. Agents can read a locked note but not change it, and
  people can still edit it.
- **FR-010**: Agents MUST be able to read canvas text, and to add and connect cards in a note that is not locked.
- **FR-041**: Markdown an agent saves to a human note MUST become the rich form as it is saved, with nothing for the agent to
  call or ask for: headings, lists, tasks, tables, quotes, code, dividers, links and canvas cards. What has no rich form MUST
  be kept as written, and never dropped. A custom app is one of them (FR-052).
- **FR-042**: The shipped notes skill MUST teach both kinds of note: which to write, how to find, read and change a person's,
  and what not to do with one. It MUST ship with the feature, and not before it.
- **FR-011**: An agent in a closed department MUST NOT list, find or read a human note, unless an instance owner has
  opened that note of theirs to the department. That is needed as well as what FR-031 asks, and never instead.

**Storage and the two kinds**

- **FR-012**: A human note MUST be stored once, as a live document. Its Markdown is made when it is read or exported, and
  MUST NOT be kept as a second file. A search index may hold its text, and FR-032 covers it. Agent notes MUST stay
  Markdown files, with today's editor.
- **FR-013**: An upgrade MUST NOT change any existing note. Turning an agent note into a human note MUST have a preview,
  MUST leave the original in place, and MUST never drop content silently.
- **FR-014**: Backups MUST include human notes, history and pictures.
- **FR-015**: Files the gateway reads itself, and `docs/`, MUST NOT be offered for turning into human notes.

**Search and history**

- **FR-016**: Notes search and the command palette MUST cover both kinds of note, canvas text included, and be up to date
  with the live document. So MUST the agents' knowledge search and note list, but they MUST leave human notes out unless
  the call asks for them, and always say so with the same words: no count, title or text. Asking is one call. Otherwise
  one routine search could close a chat to people who were using it, and stop it saving memories (FR-032).
- **FR-017**: A human note's history MUST list changes with their author, and allow undoing one change or restoring a
  version. It is kept for 90 days, and the newest 50 versions are kept whatever their age. Versions from before a person
  was given access MUST be shown to the owner alone, and what the gateway sends to that person's page MUST NOT contain
  text removed before then.

**Access and safety**

- **FR-018**: With Notes on, everyone with an account MUST have human notes, and so MUST the operator with sign-in off. A
  new one MUST be private to its owner. Agent notes MUST stay with the operator and the company's agents, as today: a
  board member and their own agents never get them.
- **FR-030**: An owner MUST be able to share a note with a person who has an account, to read or to edit, and to change or
  take back that access. A change MUST apply at once, to pages already open too.
- **FR-031**: A chat MUST NOT reach a human note except in two ways. **Through its person**: it acts for somebody who can
  read the note, with full access, by today's rules, and nobody except that person is behind the chat. **Because the note
  is open** to the company's agents (FR-034): nobody except the note's owner is behind the chat, and it may be nobody at
  all.

  The people **behind** a chat are everyone who:
  - started or dispatched it, wrote in it, or woke it;
  - wrote or edited the title or body of the Todo it works on, or the name or description of that Todo's project, or
    wrote or edited a comment on it. This is judged each time it reaches for a note, so a restart changes nothing. Text
    since edited out or deleted still counts for a chat that could have read it;
  - wrote or edited the name or prompt of the cron job or hook that started it, or set that hook off;
  - is behind the chat that started it, messaged it, or that it is a copy of.

  Where an agent wrote any of that text, everyone behind that agent's chat counts as having written it. Where the gateway
  made it from other text, such as a cron job's Todo or a message that quotes a Todo, the writers of that text do. Text
  from outside, such as a calendar event or a custom app, has no recorded writer. A person who is
  unknown or was not recorded counts as somebody else once the operator's account is confirmed. That is never the same as
  nobody. An author is recorded for the exact text they wrote, so a prompt changed outside the app has none.

  The operator MUST be able to **take on** a cron job or hook as their own after seeing its name and prompt, whether its author is
  unrecorded or somebody else, and a Todo whose writer was not recorded. That covers only the text they were shown: if it
  has changed since, it is refused and shown again. It never covers text on a Todo, or its project's, that somebody else
  is known to have written. It does not open notes to a chat that had already started. It is accepted only where the
  actions in FR-036 are.

  | The chat | Through its person | Open notes |
  | --- | --- | --- |
  | Started by a person in the app or its terminal, or through a connector that stands for them | What that person can | If only the owner is behind it |
  | Spawned or delegated | What its parent can, and nothing if a person's own agent started it outside its department | The same test |
  | A copy of a chat | What its source can | The same test |
  | A person's own agent | What its person can | The same test |
  | Dispatched on a Todo | Nothing: it acts for its person on that board only | The same test |
  | Cron job, board hook, board walk | Nothing | The same test |
  | Scheduler run | Nothing | Only on the owner's own calendar |
  | Heartbeat, scheduled message, a child's reply | As the chat it lands in, judged again on delivery | The same test |
  | Custom app and its chats, and any kind not listed | Nothing | Nothing |

  The middle column also needs nobody except that person to be behind the chat.

  A person's own agent's row wins however its chat was started, by a Todo, a hook, a job or a repeating Todo included: "Dispatched on a Todo" is about the company's agents (a scheduler run keeps its own row).

  A remote connector has one chat for life, so its person cannot start a new one. On that chat only, somebody added by a
  reply or a message stops counting one hour after they were last added. Its person always counts. What the chat starts or
  messages within the hour carries them as usual.

- **FR-032**: To anybody who may not read a note, every route MUST answer as if it did not exist: lists, search and its
  index, history, links, live updates, exports, notices, the agents' tools, and chats that read it. In particular:
  - Its pictures and exports MUST NOT go in the shared file store. They follow the note, not the instance.
  - A chat that has read a note MUST stay closed to people who may not read it, for the chat's whole life, and after the
    note is gone. What the chat messages or delegates to is closed the same way. A remote connector's
    chat stops passing this on an hour after it last read the note, as with private boards.
  - Such a chat MUST NOT save to a memory store that people who cannot read the note can read.
  - Outside the open page, a browser MUST keep only a human note's address, never its title or text. That covers tabs,
    recent searches, drafts and the last note opened. Titles are asked for each time they are shown.
- **FR-033**: A note's owner MUST be the same "person" private boards use. Until the operator's account is confirmed,
  every instance owner is the operator and reads the operator's notes, and the app says so where a note is made.
  Confirming, or handing over, does to the operator's notes what it does to their personal board.
- **FR-034**: A note is either open to the company's agents, to read and to edit, or only to chats that act for its owner.
  The operator's new notes MUST be open. Everyone else's MUST be closed, and only an instance owner may open one of
  theirs. The owner can switch any note at any time, and it applies at once. A lock (FR-009) leaves an open note readable.
  If an owner stops being an instance owner, their notes close.
- **FR-035**: Before the operator's first human note, the app MUST say that the company's agents can read and edit it. The
  warning comes before the first note the operator makes while they have none; where an agent made their first one, the
  line on the note's page says the same, with "What can go wrong" behind it. The
  page of every open note MUST say who can read it and who can edit it, agents included. The canvas has the same line in its
  menu: a note opens as its page, unless the link is to a card. The first warning, that line when pressed, and the help MUST
  say what is not stopped: an agent can repeat a note elsewhere, and something
  it reads on the way, such as a web page, a file or another Todo, can mislead it into doing so. So can its own
  instructions, skills and agent notes, which another instance owner can edit. So can somebody's words that a remote
  connector's own app still holds after the hour in FR-031. A custom app that is turned on can do
  whatever the person using it can, and can follow every chat they can open, one that has read a note included. On a Todo that somebody else wrote on, or
  whose project they described, the app MUST say that its agents cannot reach the operator's notes. Where the writer was
  only not recorded, it MUST say that instead, and offer to take the Todo on.
- **FR-036**: Sharing, locking, unlocking, deleting, restoring a deleted note, and opening or closing a note to agents or
  to a department MUST be refused to every agent, on every route. They are accepted only from the owner's own signed-in
  app, or from the operator's app with sign-in off until an account is confirmed as the operator's.

  With sign-in on and no account yet confirmed as the operator's, a paired browser is the operator's app, and from the confirmation on it is not; a request with a chat's identity or the gateway's token is refused either way.
- **FR-019**: The live connection MUST have the same sign-in and access checks as every other gateway route, checked again
  when access changes.
- **FR-020**: Notes MUST NOT contact AFFiNE's servers or any other third party, except to load one remote picture or embed
  that the reader has just clicked.
- **FR-021**: One agent MUST be held to 30 saves a minute on one human note. Anybody who can edit the note MUST be able to
  stop an agent there.

**Fitting in**

- **FR-022**: The editor MUST load only when a note is opened, and MUST NOT slow the start of the app.
- **FR-023**: The editor MUST follow the app's look in light and dark, and MUST NOT change how anything else in the app
  looks.
- **FR-024**: Reading, writing and search MUST work on a phone and in the desktop and mobile apps, and in the simpler
  app board members have. The canvas on a phone MAY be view-only.
- **FR-025**: The page view MUST meet WCAG 2.2 AA, with keyboard and screen reader. Everything on a canvas MUST also be
  reachable as text.
- **FR-026**: Human notes MUST follow the one setting Notes has today (`gateway.notesEnabled`), whatever its default is,
  and MUST NOT add a second.

**Licence**

- **FR-027**: Only code under a permissive licence may be copied, and its notice MUST ship in the package's third-party
  notices.
- **FR-028**: Code from AFFiNE's commercially licensed directories MUST NOT be copied, adapted or used as a guide. A check
  MUST fail the build if it appears.
- **FR-029**: The product MUST NOT use AFFiNE's name or logo as its own.

### Key Entities

- **Agent note**: a Markdown file, as today.
- **Human note**: owner, people it is shared with (read or edit), open to the company's agents or a department or not,
  locked or not, title, folder, blocks, canvas elements, created and changed (when, by whom).
- **Block**: a lasting id, kind, content, order.
- **Canvas element**: a card, shape or connector, with a position.
- **Change**: who, which chat, when, which blocks, and enough to undo it.
- **Version**: a point a note can be restored to.
- **Attachment**: a picture or file used by one or more human notes.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Someone who does not know Markdown writes a note with a heading, a checklist and a picture in under 2
  minutes, unaided.
- **SC-002**: An agent's saved change is visible in an open note within 500 ms, 95 times in 100, on a home network.
- **SC-003**: In 200 rounds of a person typing while an agent edits, a quarter of them in the same paragraph, no accepted
  word is lost and every screen ends the same.
- **SC-004**: After upgrading a copied real instance, every file in `knowledge/` is unchanged, and, before the first
  human note is made, every existing note tool, route and custom app gives the same answers, apart from the fixed words
  FR-016 adds.
- **SC-005**: No editor code, style or font is fetched before a note is opened, and the list of files the app fetches
  at start is the same as without the editor. A note's text is readable within 1 second of opening it on a laptop, even
  if the editor is still loading.
- **SC-006**: No request to a third party in a recorded session that uses every feature, except for the remote pictures
  and embeds clicked in it.
- **SC-007**: The agents' tool text stays within its budget.
- **SC-008**: Every human note in the test set exports to Markdown with all of its page and canvas text.
- **SC-009**: A test goes over every route, live connection and agent tool that can show a note, as a person and as each
  kind of chat in FR-031. Those who may not read it get the answer for a note that does not exist, and every action in
  FR-036 is refused to every agent that uses its own identity.
- **SC-010**: When access is taken back, a connected page closes within 5 seconds, and an offline one when it reconnects.
- **SC-011**: Five people who have not seen it are shown an open note with somebody else and an agent in it. Each can say who
  is there, what the agent changed, and how to reach the canvas, without help.
- **SC-012**: Every row of the table in [agent-notes.md](contracts/agent-notes.md), "Markdown in, rich note out", is saved,
  read back and saved again: no word is lost, and the second save changes nothing.
- **SC-013**: A note with twelve apps is ready to type in as soon as the same note without them: the medians of ten openings
  each are within a tenth of each other.
- **SC-014**: With the keyboard alone, somebody goes into an app in a note, uses it, comes out and types in the note, for an
  app that keeps Tab and Escape for itself too.

## Out of scope for the first release

- AFFiNE's databases, calendar, mind maps, template shop and AI features.
- Publishing notes on the web, and comments in the margin.
- Sharing a whole folder, sharing with somebody who has no account, and handing a note to a new owner by choice.
- Custom apps for board members. They have none today, and see the box of FR-050.
- An app that reads or writes the note it is in, is told which block it is, or keeps data of its own for that block.
- Turning what an app shows into words of the note, for search or an export.
- Search by meaning. It would send note text to a model provider or need a local model, so it is a later decision.
- Any change to how agent notes are edited, stored or merged. The operator can still read and correct them, with today's
  editor and its limits.
- Keeping a human note and an agent note in step with each other.
- Editing with the gateway unreachable, beyond a page that is already open.

## Assumptions

- One gateway holds the notes, as today. There is no separate server to run.
- A handful of people and agents are in one note at once, and an instance has at most a few thousand notes.
- Privacy is between people who use the app, as with private boards. It does not hide a note from whoever runs the
  machine, from an agent with a shell on it (which can also use the gateway's own token to act as the operator, FR-036
  included), or from an instance owner who makes a reset link for the person and signs in
  as them.
- A custom app that somebody turned on has full authority, as its documentation says: its page can do what the person
  looking at it can, and its server code what the gateway can, FR-036 included. A chat it starts still reaches no note. In a
  note its page is held in a frame (FR-046).
- Whoever can read a note can tell which apps are in it by their ids, as the ids are in the document. The screen names an app
  only to somebody who may use it.
- Agent notes are shared between agents, as today, apart from closed departments. They are not private to one agent.
- Who is behind a chat is who started it, fed it or wrote the text it works from. An agent that goes and reads what somebody
  else wrote may be led by it, and that person is not counted.
- AFFiNE's canvas is taken at a fixed version and updated on purpose.
