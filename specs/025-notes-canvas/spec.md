# Feature Specification: Notes as live pages with a canvas

**Feature Branch**: `spec/notes-canvas`

**Created**: 2026-12-30, against `main` at 1d90bf288

**Status**: Draft, in clarification. No plan or tasks until the operator has answered.

**Input**: Use the same open-source canvas as AFFiNE in Notes. Copy the code where its licence allows, with attribution,
and write our own version of the rest. Notes must be simple to use, with a way to move off Markdown. Any agent can change a
note, and the change shows on the page as it happens. Cover what a real notes product needs, such as search.

## Problem

Notes is where the operator and the agents keep what should outlast a chat. Checked on `main` at 1d90bf288:

- Writing a note means writing Markdown in a plain text box (`packages/web/src/routes/notes/note-editor.tsx:323`). Reading
  and writing are two modes.
- Two writers collide. Each save replaces the whole body against the revision it read
  (`packages/hundredfold/src/notes/store.ts:573`). If an agent saves while the operator is typing, the page stops saving and
  offers "Reload" or "Overwrite" (`note-editor.tsx:94`, `:356`): one side's words go.
- An agent's change arrives as a refetch (`packages/web/src/hooks/use-query-invalidation.ts:222`). Nothing says which agent
  changed what.
- There is no history, and a note cannot be moved or deleted in the app (`docs/notes.md`, "Limits").
- There is nowhere to lay ideas out side by side.
- Search matches exact words by reading every file (`store.ts:681`).

## Terms

- **Note**: one document with two views of the same content: the **page** (reads top to bottom) and the **canvas** (cards,
  shapes and arrows on an open board).
- **Block**: one paragraph, heading, list item, task, table, picture or code sample.
- **Live document**: the shared copy everyone with the note open is looking at.
- **Markdown copy**: the readable `.md` file in `knowledge/`.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Write a note without knowing Markdown (Priority: P1)

The operator opens a note and types into it. Headings, tasks and bold look like headings, tasks and bold while typing.
There is no edit mode and no save button.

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

The operator has a note open. An agent updates it. The agent's name shows, the blocks it changed are marked, and the text
appears. The operator keeps typing and loses nothing. "Changed elsewhere" is gone.

**Why this priority**: it is the reason to do this at all.

**Independent Test**: with a note open in two browsers and the operator typing, an agent ticks a task and adds a section
with the note tools it has today. Both browsers end the same, with everyone's words.

**Acceptance Scenarios**:

1. **Given** an open note, **When** an agent saves a change, **Then** it appears without a refresh, marked with the agent's
   name.
2. **Given** the operator is typing in a paragraph, **When** an agent changes that same paragraph, **Then** both changes
   are kept.
3. **Given** an agent edits from an old reading, **When** it saves, **Then** it is told to read again, as today.
4. **Given** an agent's change, **When** the operator presses undo on it, **Then** only that change is reversed, even if
   others have edited since.
5. **Given** an agent in a closed department, **When** it lists, reads or edits, **Then** it reaches only that department's
   notes, as today.

---

### User Story 3 - Move existing notes over safely (Priority: P1)

After an upgrade every note is still there, in its folder, and opens in the new editor. Anything the editor cannot show
stays visible as text and is listed.

**Why this priority**: every instance with Notes on already has notes, and instructions that point at them.

**Independent Test**: move a copy of a real `knowledge/` folder, compare every note before and after, then go back.

**Acceptance Scenarios**:

1. **Given** existing Markdown notes, **When** the operator previews the move, **Then** they see how many will move and
   what each one cannot carry over, and nothing changes.
2. **Given** a note with something the editor does not know, **When** it moves, **Then** the original text stays in the note.
3. **Given** a moved note, **When** nobody has edited it, **Then** its Markdown has not changed by a single byte.
4. **Given** the operator changes their mind, **When** they turn the new editor off, **Then** the notes are plain Markdown
   again, with the edits made since. Canvas-only content is exported beside them.
5. **Given** any note, **When** it is exported, **Then** the operator gets Markdown and its pictures.

---

### User Story 4 - Lay a note out on the canvas (Priority: P2)

The operator switches a note to the canvas, moves cards, draws arrows and adds sticky notes. The page still reads the same.

**Why this priority**: it is what a text box can never do, but the page is worth having first.

**Independent Test**: turn a note into three connected cards, switch back, and the page reads as before.

**Acceptance Scenarios**:

1. **Given** a note, **When** the operator switches view, **Then** they see the same content.
2. **Given** a card that is only on the canvas, **When** anyone reads the page or an agent reads the note, **Then** they are
   told it exists and can read its text.
3. **Given** an agent asked to lay something out, **When** it adds cards and arrows, **Then** they appear live.

---

### User Story 5 - Find anything (Priority: P2)

Search in Notes, the command palette and the agents' search all find words in notes, canvas cards included, and open at
the right place.

**Independent Test**: search for a word that is only on a canvas card, from each of the three places.

**Acceptance Scenarios**:

1. **Given** a change made a moment ago, **When** anyone searches, **Then** the new words are found.
2. **Given** a result, **When** it is opened, **Then** the note opens at the matching block.

---

### User Story 6 - Go back to an earlier version (Priority: P2)

The operator opens a note's history, sees who changed what and when, agents included, and restores a version.

**Independent Test**: five changes by the operator and two agents; restore the second; the restore can itself be undone.

**Acceptance Scenarios**:

1. **Given** a note's history, **When** it is opened, **Then** each entry names the person or agent, the chat it came from
   where there is one, and the change.

### Edge Cases

- **A file is changed by something other than the app** (a shell, an editor, git): the change is merged into the live
  document, and never overwritten by it.
- **The connection drops while typing**: typing continues, the page says it is offline, and the words merge on return.
- **The gateway restarts or is upgraded with a note open**: nothing typed is lost; an old page reloads before it writes.
- **An agent keeps rewriting a note in a loop**: its writes are limited, and the operator can stop it from the note.
- **Text in a note that reads like an instruction to an agent**: it stays data, as today.
- **A picture or link in a note from the internet**: nothing is fetched through anybody else's server.
- **Very large notes**: up to the 2 MB a note can be today (`store.ts:20`), it opens and stays usable.
- **Department instructions** (`knowledge/departments/<slug>/INSTRUCTIONS.md`) and other files the gateway itself reads:
  they stay plain files that load as they do now.

## Requirements *(mandatory)*

### Functional Requirements

**Editing**

- **FR-001**: A note MUST be edited where it is read, with no edit mode, no save button and no Markdown to know.
- **FR-002**: Notes MUST support headings, lists, tasks, tables, quotes, code, dividers, pictures and links to other notes.
- **FR-003**: Every note MUST have a page view and a canvas view of the same content.
- **FR-004**: The operator MUST be able to rename, move, delete and restore notes and folders in the app.
- **FR-005**: The first screen MUST show no more controls than today's, plus the Page/Canvas switch.

**Agents**

- **FR-006**: The agents' existing note tools MUST keep working unchanged, and their changes MUST appear live in open notes.
  Tool text sent to every agent MUST NOT grow past its budget.
- **FR-007**: An agent's change MUST be merged with what others have typed since the agent read the note. Nobody's accepted
  words may be lost.
- **FR-008**: Every change MUST carry who made it: the person, or the agent and its chat. Open notes MUST show an agent's
  name and the blocks it changed.
- **FR-009**: An agent's change MUST take effect [NEEDS CLARIFICATION: at once with undo, or after the operator accepts?].
- **FR-010**: Agents MUST be able to add and connect canvas cards, and to read canvas text.
- **FR-011**: Department limits on notes MUST hold for live documents, history and search exactly as for files.

**Storage and moving off Markdown**

- **FR-012**: Notes MUST be stored as [NEEDS CLARIFICATION: live documents with a Markdown copy kept in step, live
  documents only, or Markdown with the canvas kept beside it?].
- **FR-013**: Moving existing notes MUST have a preview that changes nothing, MUST be reversible, and MUST never drop
  content silently.
- **FR-014**: Backups MUST include live documents, history and pictures.
- **FR-015**: Files the gateway reads itself, and `docs/`, MUST NOT be converted.

**Search and history**

- **FR-016**: Notes search, the command palette and the agents' knowledge search MUST cover page and canvas text, and be up
  to date with the live document.
- **FR-017**: History MUST list changes with their author, and allow undoing one change or restoring a version. How long it
  is kept MUST be bounded.

**Access and safety**

- **FR-018**: Notes MUST stay available to [NEEDS CLARIFICATION: the operator and agents only, as today, or members too?].
- **FR-019**: The live connection MUST have the same sign-in and access checks as every other gateway route, checked again
  when access changes.
- **FR-020**: Notes MUST NOT contact AFFiNE's servers or any other third party.
- **FR-021**: An agent's writes MUST have a stated limit, and the operator MUST be able to stop them.

**Fitting in**

- **FR-022**: The editor MUST load only when a note is opened, and MUST NOT slow the start of the app.
- **FR-023**: The editor MUST follow the app's look in light and dark, and MUST NOT change how anything else in the app looks.
- **FR-024**: Reading, writing and search MUST work on a phone and in the desktop and mobile apps. The canvas on a phone MAY
  be view-only.
- **FR-025**: The page view MUST meet WCAG 2.2 AA, with keyboard and screen reader. Everything on a canvas MUST also be
  reachable as text.
- **FR-026**: Notes stays off by default, as today.

**Licence**

- **FR-027**: Only code under a permissive licence may be copied, and its notice MUST ship in the package's third-party
  notices.
- **FR-028**: Code from AFFiNE's commercially licensed directories MUST NOT be copied, adapted or used as a guide. A check
  MUST fail the build if it appears.
- **FR-029**: The product MUST NOT use AFFiNE's name or logo as its own.

### Key Entities

- **Note**: path, title, folder, blocks, canvas elements, created and changed (when, by whom).
- **Block**: a lasting id, kind, content, order.
- **Canvas element**: a card, shape or connector, with a position.
- **Change**: who, which chat, when, which blocks, and enough to undo it.
- **Version**: a point a note can be restored to.
- **Attachment**: a picture or file used by one or more notes.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Someone who does not know Markdown writes a note with a heading, a checklist and a picture in under 2 minutes,
  unaided.
- **SC-002**: An agent's saved change is visible in an open note within 500 ms, 95 times in 100, on a home network.
- **SC-003**: In 200 rounds of a person typing while an agent edits, a quarter of them in the same paragraph, no accepted
  word is lost and every screen ends the same.
- **SC-004**: Every note in a copied real instance moves over, and every difference is in the report.
- **SC-005**: The app's start-up download does not grow. A note's text is readable within 1 second of opening it on a
  laptop, even if the editor is still loading.
- **SC-006**: No request to a third party in a recorded session that uses every feature.
- **SC-007**: The agents' tool text stays within its budget.
- **SC-008**: Turning the new editor off gives back Markdown notes with all page text.

## Out of scope for the first release

- AFFiNE's databases, calendar, mind maps, template shop and AI features.
- Publishing notes on the web, and comments in the margin.
- Search by meaning. It would send note text to a model provider or need a local model, so it is a later decision.
- Turning skills, department instructions, or `docs/` into live notes.
- Editing with the gateway unreachable, beyond a page that is already open.

## Assumptions

- One gateway holds the notes, as today. There is no separate server to run.
- A handful of people and agents are in one note at once, and an instance has at most a few thousand notes.
- AFFiNE's canvas is taken at a fixed version and updated on purpose.
