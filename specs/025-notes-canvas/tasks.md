# Tasks: Notes as live pages with a canvas

**Input**: [plan.md](plan.md), [spec.md](spec.md), [data-model.md](data-model.md), [contracts/](contracts/).

Each stage is one or more pull requests into the feature branch, which reaches `main` once, after stage 8. `G/` =
`packages/hundredfold/src/`, `W/` = `packages/web/src/`. **[P]** can run beside the others in its stage. Tests ship with the
task they test. No task changes a contract by itself: it goes back to the plan.

**First useful version**: stages 1 to 4. The operator writes a private note and sees an agent change it.

## Stage 1: prove what the rest stands on

- [x] T001 Changes and undo for whole blocks (`G/notes/human/changes.ts`): add, move, nest, split, join and delete a block,
      and change its kind, undone after somebody else edited. Random rounds against a plain model, with a seed printed on
      failure. If deleting or moving cannot be undone exactly, stop and bring it to the plan (P5).
- [ ] T002 [P] The editor in the web build: `@blocksuite/affine` 0.22.4 pinned, our workspace and container, only the blocks
      in P1. Record the size of its chunks and that the start-up download is the same (FR-022, SC-005).
- [ ] T003 [P] Our theme module in place of `@toeverything/theme`, from the names the editor asks for, light and dark (P2).
- [ ] T004 Styles held inside the editor (P3). A page with the editor open and one without look the same everywhere else, in
      Chromium, Firefox and Safari (FR-023). After T002.
- [ ] T005 [P] Licences: `Zlib` on the list; read the editor's packages file by file for code from others, starting from
      research section 2, and write their notices where the script finds them; check every font; a check that fails the build
      if a package or file from AFFiNE's commercial directories is present (FR-027, FR-028); no AFFiNE name or logo in the
      build (FR-029).
- [ ] T006 [P] Read AFFiNE's changes since 0.22.4 in the packages we use for security fixes, and carry them with `pnpm patch`.
- [ ] T007 Type, select, paste and use an input method on a real Android phone, an iPhone, and the desktop app on Linux,
      macOS and Windows. Write down what fails before stage 4 starts (FR-024). After T004. Try a phone closing the page in the
      background with words typed offline: they are lost (FR-032), and the help says so (T075).

## Stage 2: who may reach a note (US7; FR-011, 018, 030–036)

Nothing shows a note until this stage is reviewed.

- [ ] T010 Tables (`G/notes/human/schema.ts`), made at boot on a new and an existing database, on Windows too.
- [ ] T011 `G/notes/human/authors.ts` and `text_authors`: Todos, comments, projects, repeating Todos, cron jobs and both kinds of
      hook, by every route that writes one: the app, tools, members, members' own agents, the command line, custom apps and
      Google Calendar. Todos the gateway makes take the writers their source has now. Tests: an edit after an unknown writer keeps the unknown;
      a job switched off and on, or changed on disk; a project described by a member; a comment edited by another owner; an
      agent that repeats a member's words. Existing Todo, cron and hook tests stay as they are.
- [ ] T012 `session_note_people`, as a required argument of every function that writes `session_people`, and the one function in
      P7 that joins it with the Todo's writers. Tests: each start with the gateway's own words says `nobody`; a chat from
      before the upgrade reaches nothing once the operator is confirmed; a personal agent's chat after a reply that carries
      a member's words; a chat let go by its Todo, or whose Todo
      changes project; a hook whose link to its Todo was refused; a wake that quotes a child.
      Personal agents are judged exactly as before.
- [ ] T013 `G/notes/human/access.ts` (P7): people, then each row of the FR-031 table, then closed departments. One test for each
      cell, and for: another person commenting on the Todo after the chat started; a deleted comment; an unrecorded author
      before and after the operator is confirmed; a disabled account; an owner made a board member.
- [ ] T014 `session_note_marks` in `G/calendar/privacy/marks.ts`, and "is anything marked" in `readable.ts` and `detect.ts`, asked
      in each place in the first column of the P8 table: `session-access.ts`, `feed.ts`, `private-mark-recorder.ts`,
      `private-read-filter.ts`, and the four that give a run's words. The notice for a note. Tests with **no private board on
      the instance**: another owner's socket gets no live frame of the chat; a message, a spawn and a delegation hand the
      mark on; a chat that reads a marked chat is marked; lists, copies and a purged note. A remote connector's hand-on ends
      after an hour.
- [ ] T015 Memory stores, if they are on `main` by then: a marked chat does not save to one that people who cannot read the
      note can read (FR-032).

## Stage 3: the live document (US2; FR-007, 008, 009, 012, 017, 019, 021)

- [ ] T020 `live.ts`: load, write within 250 ms, fold through a document with `gc` on, let go; kill the gateway mid-typing and lose nothing an open page has.
      Runs the tree repair and applies undos as in P4 and P5; a read, a save, a version and a fold wait for a sound tree.
- [ ] T021 `changes.ts`: people's changes grouped, agents' single, versions, what is dropped when, and nothing from before a
      person's `since`. A test searches every byte sent to a new reader for text removed before. Gives an undo every record
      made since, the change still being typed included, and closes a person's change only once the tree is sound (P5).
- [ ] T022 `socket.ts` as in the contract: names set by the gateway, viewers' changes dropped, 2 MB, close codes, access asked
      again within 5 seconds (SC-010). Members through `addGuarded`. The gateway confirms what it has applied, so that the
      page knows which words are still at risk. Check whether the plain `y-protocols` sync gives the page that, for example by
      comparing state vectors, before adding a message of its own.
- [ ] T023 `markdown/`: to and from Markdown, every row of the table in the contract (FR-041, SC-012), and merging against
      the text the agent read. Tests: a body sent back unchanged changes nothing, on a page whose first heading is its title
      too; quotes and list items with lists, code and tables in them. Write down which of those the editor can hold: if whole
      quotes and items often end up as code, bring it to the plan. Everything Markdown cannot say is
      kept when its block is not touched. Random rounds as in SC-003, then with two agents.
- [ ] T024 `routes.ts` for a person's own notes: make, read, title, folder, delete, restore, purge, lock, undo, stop.
      `human-notes:changed` in the feeds.
- [ ] T025 [P] `files.ts`: pictures and files, away from the shared store; one taken out of the note is refused to
      who may not see a version with it; the backup row (FR-014); a restored backup opens with
      its pictures.

## Stage 4: the page and the agents (US1, US2, US3)

- [ ] T030 The sidebar's one list and its filter, the overview, and an agent note's frame, as in
      [screens.md](contracts/screens.md) (FR-037, FR-038, FR-039). Deleted, private and locked marks. It follows today's one
      setting (FR-026). A member sees no agent notes and no Agents filter (FR-018).
- [ ] T037 The note's bar, the line that says who can read and edit it, and who else is here (FR-005, FR-035, FR-040). Tests:
      every row of the line's table, the operator not yet confirmed included; pressing it says what is not stopped; the reader
      is never shown to themselves, with the note open in two of their own windows too; an agent goes when it stops.
- [ ] T038 A tab for each note, as in [screens.md](contracts/screens.md), "Tabs", and one icon for a note everywhere (FR-043,
      FR-044). Tests: a preview never replaces a chat; one tab for each note; a stored layout holds no title; on
      `action: "gone"` the tab, the sidebar and the overview drop the title they hold in memory too, and the owner of a
      deleted note gets Restore; an old `/notes/...` link and a `/notes/people/<id>` one each open the right tab. `docs/workspace.md` says notes are tabs.
- [ ] T031 The page: text first, then the editor (P9); offline, reconnected, too large, closed and deleted as in the contract;
      no draft in the browser's storage, unlike today's editor (`W/routes/notes/note-content.ts:21`), and a warning before
      a page with unsent words closes (FR-032);
      Markdown habits (`# `, `- `, `[] `); dictation (FR-001 to FR-005). A picture from the internet loads when clicked, and
      directly (FR-020). The page sends what one task of the browser changed as one update (`Y.mergeUpdates`), because a
      change of kind is two writes; the gateway does not rely on it. The editor's store does not notice a block that is
      removed and put back in one update, so the page reloads that block.
      Before the page applies what arrives, it keeps the text of blocks changed here that the gateway has not confirmed. If
      one of them is removed by what arrives, the page shows the offer (spec.md, Edge Cases). It is held in the open page's
      memory only, never in the browser's storage (FR-032). Tests: online at the same moment; ten minutes offline; the block
      replaced by a change of kind and not removed.
- [ ] T032 An agent's changes marked in the margin, and one notice with its name, Show and Undo, one-click undo, stop, lock (FR-008, FR-009, FR-021).
      The notice says when part of a change could not be undone.
- [ ] T033 The four tools and `search_knowledge` as in [agent-notes.md](contracts/agent-notes.md), with the tool text the same
      to the byte (FR-006, SC-007), and the shipped `notes` skill
      with the text in [notes-skill.md](contracts/notes-skill.md) (FR-042), with its migration. Closed departments through their own gate (FR-011).
      A read and a save wait for a sound tree as in P4.
- [ ] T034 The warnings in FR-035: before the operator's first note, on open notes, and on a Todo somebody else wrote on. A
      Todo whose writer was not recorded says that instead, and can be taken on (FR-031).
- [ ] T035 Cron jobs and hooks whose author is unrecorded or somebody else, listed with their prompts, and taken on by the
      operator (FR-031). Tests: the prompt changes between showing it and the click; another owner clicks before the
      operator is confirmed; `cron/jobs.json` is changed on disk afterwards; an agent tries it. And
      from end to end: a job that was taken on runs, works on the Todo made for that run, and reads the note.
- [ ] T036 Playwright: two browsers and an agent on one note; SC-002 measured.

## Stage 5: the canvas (US4; FR-010)

- [ ] T040 Page and canvas of one note, cards, shapes, arrows, pen, frames; view-only on a phone.
- [ ] T041 The `canvas` block for agents: read, add, connect, reword, remove; a bad line changes nothing;
      `append` with a block only adds, refuses a `text` line, and leaves one arrow where the same one is there. The block never shows on the page as code.
- [ ] T042 Everything on a canvas readable as text, in reading order (FR-025).

## Stage 6: find, keep, take away (US5, US6; FR-013, 015, 016, 017)

- [ ] T050 [P] The index, Notes search, the command palette, and `people:` for agents. A result opens at its block. The
      palette's recent items keep a title in the browser today (`W/components/global-search/rows.ts:57`): for a human note
      they keep the address, and ask for the title (FR-032). Test: open a shared note from the palette, take access back,
      and neither the palette nor the browser's storage has its title. The same for a deleted note.
- [ ] T051 [P] History: changes and versions, restoring one.
- [ ] T052 [P] An agent note into a human note: preview, nothing dropped silently, the original untouched; files the gateway
      reads and `docs/` not offered.
- [ ] T053 [P] Export with pictures; the whole test set exports with all of its text (SC-008).
- [ ] T054 Links between notes that follow a rename, and "Private note" for a reader who cannot open one.

## Stage 7: other people (US7)

- [ ] T060 Sharing: read, edit, change, take back; the warning that the person's agents come too.
- [ ] T061 Notes in the board members' app, through their own router and socket lists; the four tools for their own agents, for
      human notes only.
- [ ] T062 Removing, disabling and demoting an account, and handing the operator over (data-model.md, last section).
- [ ] T063 The remote connector: its person's notes, and the private notice. Tests: a reply that carries a member's words closes
      notes to it, and an hour later they open again; a chat it started within that hour stays closed; a second reply starts
      the hour again (FR-031).

## Stage 8: before it reaches `main`

- [ ] T070 The access test (SC-009): every route, socket, event and tool there is, as each kind of person and chat. It reads the
      routes from the tables the gateway uses. Prove it fails by opening one route on purpose.
- [ ] T071 A security review of its own, by somebody who built none of it: access, marks, the socket, pasted and stored HTML,
      `javascript:` links, SVG files, picture addresses, and what a hostile editor can put in a document.
- [ ] T072 WCAG 2.2 AA on the page, with a keyboard and two screen readers (FR-025).
- [ ] T073 Upgrade a copied instance: every file in `knowledge/` the same, and today's tools and routes answer the same
      (SC-004). A year of made-up notes: size of the database, time to start, time to open.
- [ ] T074 Record the requests of a session that uses everything: none to a third party but the pictures clicked (SC-006).
- [ ] T075 Documentation: `docs/notes.md`, private boards (both pages), search, backups, remote MCP; the comments in both hook
      files that say an author is never behind a hook; pictures of the new pages.
- [ ] T076 [quickstart.md](quickstart.md) from start to end, with SC-001 and SC-011 done by people who have not seen it before.

## Order

Stage 1 first. Stages 2 and 3 can then run side by side; T022 and T024 wait for T013. Stage 4 needs both. Stages 5, 6 and 7
need stage 4 and not each other. Stage 8 is last, and T070 is started in stage 2 and grows with each stage.
