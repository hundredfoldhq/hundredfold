# Feature Specification: Notes as live pages with a canvas

**Feature Branch**: `spec/notes-canvas`

**Created**: 2026-12-30, against `main` at e146adfb8

**Status**: Draft, clarified. Plan and tasks to follow.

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
- Q: Who gets human notes in the first release? → A: Everyone with an account gets private notes of their own, and can
  share a note with somebody to read or to edit.

What this spec takes from the first answer:

- There are two kinds of note, side by side in Notes. Neither is a copy of the other.
- Agent notes stay as they are today. Only human notes get the new page and canvas.
- Nothing is converted by an upgrade. The operator can turn a single agent note into a human note.

What it takes from the third:

- A note is private until its owner shares it. Notes follow the rules private boards already have, and add no second set.
- An agent sees what the person it is working for sees.
- Agent notes stay with the operator and the agents. Other people do not get them.

## Problem

Notes is where the operator and the agents keep what should outlast a chat. Checked on `main` at e146adfb8:

- One format serves two readers. Agents want plain text they can search, compare and edit. People want a page.
- Writing a note means writing Markdown in a plain text box (`packages/web/src/routes/notes/note-editor.tsx:323`). Reading
  and writing are two modes.
- Two writers collide. Each save replaces the whole body against the revision it read
  (`packages/hundredfold/src/notes/store.ts:573`). If an agent saves while the operator is typing, the page stops saving
  and offers "Reload" or "Overwrite" (`note-editor.tsx:94`, `:356`): one side's words go.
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
- **Block**: one paragraph, heading, list item, task, table, picture or code sample in a human note.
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
3. **Given** a note, **When** the operator renames, moves or deletes it in the app, **Then** links to it follow, and a
   deleted note can be restored for 30 days.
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
5. **Given** a locked note, **When** an agent tries to change it by any route, **Then** the change is refused, the agent
   is told the note is locked, and the note is the same.
6. **Given** an agent in a closed department, **When** it lists, reads or edits, **Then** it reaches only that
   department's notes, as today.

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
2. **Given** an agent asked a question the operator's notes answer, **When** it searches, **Then** it finds the human note
   and reads it as Markdown.
3. **Given** an agent note, **When** the operator turns it into a human note, **Then** they first see what cannot be
   carried over, that text stays in the new note, and the agent note is left as it was.
4. **Given** a human note made from an agent note, **When** either is opened, **Then** it links to the other, so nobody
   mistakes one for the other.
5. **Given** any human note, **When** it is exported, **Then** the operator gets Markdown and its pictures.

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

Search in Notes, the command palette and the agents' search all find words in both kinds of note, canvas cards included,
say which kind each result is, and open at the right place.

**Independent Test**: search for a word that is only on a canvas card, from each of the three places.

**Acceptance Scenarios**:

1. **Given** a change made a moment ago, **When** anyone searches, **Then** the new words are found.
2. **Given** a result, **When** it is opened, **Then** the note opens at the matching block.

---

### User Story 6 - Go back to an earlier version (Priority: P2)

The operator opens a human note's history, sees who changed what and when, agents included, and restores a version.

**Independent Test**: five changes by the operator and two agents; restore the second; the restore can itself be undone.

**Acceptance Scenarios**:

1. **Given** a note's history, **When** it is opened, **Then** each entry names the person or agent, the chat it came from
   where there is one, and the change.

---

### User Story 7 - Share a note with somebody (Priority: P2, privacy itself P1)

Everyone with an account finds Notes in their app, holding only their own notes and the ones shared with them. An owner
shares a note with a person to read or to edit. Both can type in it at once.

**Why this priority**: notes must be private from the first version. Sharing can follow, inside the same release.

**Independent Test**: two people and the operator, each with a note. Nobody finds another's. One shares a note for
editing; both type while an agent edits; the owner takes the access back, and the note is gone from the other's app.

**Acceptance Scenarios**:

1. **Given** a new human note, **When** anybody else looks for it, an instance owner included, **Then** it does not exist
   for them, by any route.
2. **Given** a note, **When** its owner shares it to read, **Then** the other person sees changes live and cannot make
   any.
3. **Given** a note shared for editing, **When** both people and an agent change it, **Then** all changes are kept, each
   with its author's name.
4. **Given** somebody has the note open, **When** the owner takes their access back, **Then** the page closes for them and
   nothing they type afterwards is accepted.
5. **Given** a person asks an agent about a note, **When** that person cannot read it, **Then** the agent cannot either.
6. **Given** the owner is about to share, **When** the share dialog opens, **Then** it says that the other person's agents
   come with them.

### Edge Cases

- **An agent looks for a human note with a shell**: it is not in `knowledge/`, so the agent has to use the note tools or
  search. The note tools' results say so.
- **The owner locks a note while an agent is changing it**: changes already shown stay and can be undone. Later ones are
  refused.
- **Two agents save the same agent note**: the second is told to read again, as today.
- **An agent is unsure where to write**: a new note from an agent is an agent note, unless it was asked for a human one.
- **Work nobody started** (a cron job, a board hook, the board walk): it acts for no person, so it reaches a human note
  only if an instance owner has opened that note of theirs to the company's agents.
- **An agent reads a private note and then writes elsewhere**: its chat closes to people who cannot read the note, as with
  a private board. It is asked not to repeat what it read. Nothing checks what it writes, and the help says so.
- **Access is taken back while somebody is offline**: what they typed since is not accepted, and they can copy it out.
- **An account is removed**: a note it shared passes to its longest-standing editor. A note with no editor is deleted
  after 30 days, and is shown to nobody.
- **The connection drops while typing**: typing continues, the page says it is offline, and the words merge on return.
- **The gateway restarts or is upgraded with a note open**: nothing typed is lost; an old page reloads before it writes.
- **An agent keeps rewriting a note in a loop**: its writes are limited, and the operator can stop it from the note.
- **Text in a note that reads like an instruction to an agent**: it stays data, as today.
- **A picture or link in a note from the internet**: nothing is fetched through anybody else's server.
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
- **FR-005**: The first screen MUST show no more controls than today's, plus the Page/Canvas switch, Share and
  Lock.

**Agents**

- **FR-006**: The agents' existing note tools MUST keep working unchanged on agent notes, and MUST also list and read
  human notes, as Markdown. Tool text sent to every agent MUST NOT grow past its budget.
- **FR-007**: An agent's change to a human note MUST appear live and be merged with what others have typed since the agent
  read the note. Nobody's accepted words may be lost.
- **FR-008**: Every change to a human note MUST carry who made it: the person, or the agent and its chat. Open notes MUST
  show an agent's name and the blocks it changed.
- **FR-009**: An agent's change to a human note MUST take effect at once, and anybody who can edit the note MUST be able
  to undo it in one click. The owner MUST be able to lock a note. Agents can read a locked note but not change it, people
  can still edit it, and only the owner can lock or unlock.
- **FR-010**: Agents MUST be able to read canvas text, and to add and connect cards in a note that is not locked.
- **FR-011**: An agent in a closed department MUST NOT list, find or read a human note unless its owner has put it in that
  department's folder. This is the limit agent notes have today, and it MUST hold for live documents, history and search.

**Storage and the two kinds**

- **FR-012**: A human note MUST be stored once, as a live document. Its Markdown is made when it is read or exported, and
  MUST NOT be kept as a second file. Agent notes MUST stay Markdown files, with today's editor.
- **FR-013**: An upgrade MUST NOT change any existing note. Turning an agent note into a human note MUST have a preview,
  MUST leave the original in place, and MUST never drop content silently.
- **FR-014**: Backups MUST include human notes, history and pictures.
- **FR-015**: Files the gateway reads itself, and `docs/`, MUST NOT be offered for turning into human notes.

**Search and history**

- **FR-016**: Notes search, the command palette and the agents' knowledge search MUST cover both kinds of note, canvas
  text included, and be up to date with the live document.
- **FR-017**: A human note's history MUST list changes with their author, and allow undoing one change or restoring a
  version. How long it is kept MUST be bounded.

**Access and safety**

- **FR-018**: With Notes on, everyone with an account MUST have human notes. A new one MUST be private to its owner. Agent
  notes MUST stay with the operator and the agents, as today.
- **FR-030**: An owner MUST be able to share a note with a person who has an account, to read or to edit, and to change or
  take back that access. A change MUST apply at once, to pages already open too. Only the owner may share or delete.
- **FR-031**: An agent MUST reach a human note only as far as the person its chat acts for. Work that acts for nobody MUST
  reach only notes that an instance owner has opened to the company's agents, which is off for every new note.
- **FR-032**: To anybody who may not read a note, every route MUST answer as if it did not exist: lists, search, history,
  pictures, links, live updates, the agents' tools, and chats that read it. Instance owners are not an exception.
- **FR-019**: The live connection MUST have the same sign-in and access checks as every other gateway route, checked again
  when access changes.
- **FR-020**: Notes MUST NOT contact AFFiNE's servers or any other third party.
- **FR-021**: An agent's writes MUST have a stated limit, and anybody who can edit the note MUST be able to stop them
  there.

**Fitting in**

- **FR-022**: The editor MUST load only when a note is opened, and MUST NOT slow the start of the app.
- **FR-023**: The editor MUST follow the app's look in light and dark, and MUST NOT change how anything else in the app
  looks.
- **FR-024**: Reading, writing and search MUST work on a phone and in the desktop and mobile apps, and in the simpler
  app board members have. The canvas on a phone MAY be view-only.
- **FR-025**: The page view MUST meet WCAG 2.2 AA, with keyboard and screen reader. Everything on a canvas MUST also be
  reachable as text.
- **FR-026**: Human notes MUST follow the one setting Notes has today (`gateway.notesEnabled`), whatever its default is, and
  MUST NOT add a second.

**Licence**

- **FR-027**: Only code under a permissive licence may be copied, and its notice MUST ship in the package's third-party
  notices.
- **FR-028**: Code from AFFiNE's commercially licensed directories MUST NOT be copied, adapted or used as a guide. A check
  MUST fail the build if it appears.
- **FR-029**: The product MUST NOT use AFFiNE's name or logo as its own.

### Key Entities

- **Agent note**: a Markdown file, as today.
- **Human note**: owner, people it is shared with (read or edit), open to the company's agents or not, locked or not,
  title, folder, blocks, canvas elements, created and changed (when, by whom).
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
- **SC-004**: After upgrading a copied real instance, every file in `knowledge/` is unchanged, and every existing note
  tool, route and custom app gives the same answers.
- **SC-005**: The app's start-up download does not grow. A note's text is readable within 1 second of opening it on a
  laptop, even if the editor is still loading.
- **SC-006**: No request to a third party in a recorded session that uses every feature.
- **SC-007**: The agents' tool text stays within its budget.
- **SC-008**: Every human note in the test set exports to Markdown with all of its page and canvas text.
- **SC-009**: A test goes over every route, live connection and agent tool that can show a note, as a person and as an
  agent who may not read it. All of them answer as for a note that does not exist.
- **SC-010**: When access is taken back, an open page closes within 5 seconds.

## Out of scope for the first release

- AFFiNE's databases, calendar, mind maps, template shop and AI features.
- Publishing notes on the web, and comments in the margin.
- Sharing a whole folder, sharing with somebody who has no account, and handing a note to a new owner by choice.
- Search by meaning. It would send note text to a model provider or need a local model, so it is a later decision.
- Any change to how agent notes are edited, stored or merged. The operator can still read and correct them, with today's
  editor and its limits.
- Keeping a human note and an agent note in step with each other.
- Editing with the gateway unreachable, beyond a page that is already open.

## Assumptions

- One gateway holds the notes, as today. There is no separate server to run.
- A handful of people and agents are in one note at once, and an instance has at most a few thousand notes.
- Privacy is between people who use the app, as with private boards. It does not hide a note from whoever runs the
  machine, or from an agent with a shell on it.
- Agent notes are shared between agents, as today, apart from closed departments. They are not private to one agent.
- AFFiNE's canvas is taken at a fixed version and updated on purpose.
