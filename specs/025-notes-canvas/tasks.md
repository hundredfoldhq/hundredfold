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
- [x] T002 [P] The editor in the web build: `@blocksuite/affine` 0.22.4 pinned, our workspace and container, only the blocks
      in P1. Record the size of its chunks and that the start-up download is the same (FR-022, SC-005).
- [x] T003 [P] Our theme module in place of `@toeverything/theme`, from the names the editor asks for, light and dark (P2).
- [x] T004 Styles held inside the editor (P3). A page with the editor open and one without look the same everywhere else, in
      Chromium, Firefox and Safari (FR-023). After T002. The editor's browser tests pass every time in all three: two could fail
      by chance when T002 landed (moving a block by its handle, typing in a canvas card).
- [x] T005 [P] Licences: `Zlib` on the list; read the editor's packages file by file for code from others, starting from
      research section 2, and write their notices where the script finds them; check every font; a check that fails the build
      if a package or file from AFFiNE's commercial directories is present (FR-027, FR-028); no AFFiNE name or logo in the
      build (FR-029).
- [x] T006 [P] Read AFFiNE's changes since 0.22.4 in the packages we use for security fixes, and carry them with `pnpm patch`.
- [ ] T007 Type, select, paste and use an input method on a real Android phone, an iPhone, and the desktop app on Linux,
      macOS and Windows. Write down what fails before stage 4 starts (FR-024). After T004. Try a phone closing the page in the
      background with words typed offline: they are lost (FR-032), and the help says so (T075).
- [x] T008 Once the left-out parts are cut from the build, make the function list of research section 8 again and read what is new.

## Stage 2: who may reach a note (US7; FR-011, 018, 030–036)

Nothing shows a note until this stage is reviewed.

- [x] T010 Tables (`G/notes/human/schema.ts`), made at boot on a new and an existing database, on Windows too. Windows was not run.
- [x] T011 `G/notes/human/authors.ts` and `text_authors`: Todos, comments, projects, repeating Todos, cron jobs and both kinds of
      hook, by every route that writes one: the app, tools, members, members' own agents, the command line, custom apps and
      Google Calendar. Todos the gateway makes take the writers their source has now. Tests: an edit after an unknown writer keeps the unknown;
      a job switched off and on, or changed on disk; a project described by a member; a comment edited by another owner; an
      agent that repeats a member's words. Existing Todo, cron and hook tests stay as they are.
- [x] T012 `session_note_people`, as a required argument of every function that writes `session_people`, and the one function in
      P7 that joins it with the Todo's writers. Tests: each start with the gateway's own words says `nobody`; a chat from
      before the upgrade reaches nothing once the operator is confirmed; a personal agent's chat after a reply that carries
      a member's words; a chat let go by its Todo, or whose Todo
      changes project; a hook whose link to its Todo was refused; a wake that quotes a child.
      Personal agents are judged exactly as before.
- [x] T013 `G/notes/human/access.ts` (P7): people, then each row of the FR-031 table, then closed departments. One test for each
      cell, and for: another person commenting on the Todo after the chat started; a deleted comment; an unrecorded author
      before and after the operator is confirmed; a disabled account; an owner made a board member.
- [x] T014 `session_note_marks` in `G/calendar/privacy/marks.ts`, and "is anything marked" in `readable.ts` and `detect.ts`, asked
      in each place in the first column of the P8 table: `session-access.ts`, `feed.ts`, `private-mark-recorder.ts`,
      `private-read-filter.ts`, and the four that give a run's words. The notice for a note. Tests with **no private board on
      the instance**: another owner's socket gets no live frame of the chat; a message, a spawn and a delegation hand the
      mark on; a chat that reads a marked chat is marked; lists, copies and a purged note. A remote connector's hand-on ends
      after an hour.
- [x] T015 Memory stores, if they are on `main` by then: a marked chat does not save to one that people who cannot read the
      note can read (FR-032).
- [x] T016 FR-032 for files and for what a chat writes, with the access test (T070).

## Stage 3: the live document (US2; FR-007, 008, 009, 012, 017, 019, 021)

- [x] T020 `live.ts`: load, write within 250 ms, fold through a document with `gc` on, let go; kill the gateway mid-typing and lose nothing an open page has.
      Runs the tree repair and applies undos as in P4 and P5; a read, a save, a version and a fold wait for a sound tree.
- [x] T021 `changes.ts`: people's changes grouped, agents' single, versions, what is dropped when, and nothing from before a
      person's `since`. A test searches every byte sent to a new reader for text removed before. Gives an undo every record
      made since, the change still being typed included, and closes a person's change only once the tree is sound (P5).
- [x] T022 `socket.ts` as in the contract: names set by the gateway, viewers' changes dropped, 2 MB, close codes, access asked
      again within 5 seconds (SC-010). Members through `addGuarded`. The gateway confirms what it has applied, so that the
      page knows which words are still at risk. Check whether the plain `y-protocols` sync gives the page that, for example by
      comparing state vectors, before adding a message of its own. The mark for one action (P5)
      reaches the recorder (`add(tr, { oneAction: true })`) only if the transaction holds that update and nothing else.
      `live.ts` applies each update by itself, and one that has to wait is held there and applied later with its own mark
      (T020), so the socket passes the mark to `apply`. Test that. With it go `from`, the connection's listener, and `may`,
      which asks whether its person may still edit: it is asked once the helper has applied an update, right before it is
      stored or told, and also before one that waited. A waiting update past 4 MB of one connection's is answered
      `waiting` and not kept: the page has it still, and its sync brings it. Ask for the document only after `listen`, so
      nothing is missed, and ask access again when the answer comes. After a refused update nothing more is taken from
      that connection, which is closed, with 4429 if the refusal is `worn`, 4420 for `spent`, 4422 for `closed` and 4403
      for `denied`. `stopped` on the listener closes it too. After `busy` the page keeps its document and connects
      again. A connection's largest message is set to what `live.ts` takes
      of one update (8 MB), with room for what frames it. Words that could not be placed (T026) go to whoever typed them
      alone, and a discarded note closes its connections (`gone`). The recorder watches the document from a change's first
      transaction, to see whether anybody else writes where the change did: give it each transaction from
      `afterTransaction`, and `close` it when the change ends (T001).
- [x] T023 `markdown/`: to and from Markdown, every row of the table in the contract (FR-041, SC-012), and merging against
      the text the agent read. Tests: a body sent back unchanged changes nothing, on a page whose first heading is its title
      too; quotes and list items with lists, code and tables in them. Write down which of those the editor can hold: if whole
      quotes and items often end up as code, bring it to the plan. Everything Markdown cannot say is
      kept when its block is not touched. Random rounds as in SC-003, then with two agents. An agent's save is never marked
      as one action: it states the copies it makes (`ChangeRecorder`), or has none.
      An agent's save edits a block's text in place and never puts a new text object in a block, except in a block it
      makes.
- [x] T024 `routes.ts` for a person's own notes: make, read, title, folder, delete, restore, purge, lock, undo, stop.
      `human-notes:changed` in the feeds. A chat with no agent's name can be stopped too, which `human_note_stops` has no key for yet.
      A list needs a helper in `access.ts` that works out the chat once and then answers as `noteAccess` does: one answer for a
      chat on a long Todo takes tens of milliseconds. Not `markedNoteReader`, which still answers for deleted and purged notes.
- [x] T025 [P] `files.ts`: pictures and files, away from the shared store; one taken out of the note is refused to
      who may not see a version with it; the backup row (FR-014); a restored backup opens with
      its pictures.
- [x] T026 Words that arrive for a block that has since been replaced (FR-007). A change of kind and a join make a new block and
      copy the text, and the record says which character became which (T001). So when an update puts text beside characters
      that were copied, the gateway puts that text beside their copies, under the name of whoever typed it. Before T022.
      It forwards words only along the links of the record. Words typed offline are not forwarded across a copy the record
      missed (P5, Limits): the page offers them back instead.
      The same for what arrives from somebody who had not seen an undo, for something it took away: words in a table cell
      whose row or column is gone, and a connector ending on, or a group or mind map listing, a shape that is gone. None of
      it is lost from the note, but it is not seen, and `repair` mends only the block tree (T001).
      First a trial on its own: if it is not exact in random rounds, bring it to the plan. What it cannot place, and words in
      a block that was simply removed, are offered by the page (T031). Tests: an agent turns a paragraph into a task while a
      person types in it, online and ten minutes offline; two replacements in a row; nothing is ever put in twice.
- [x] T022a The notes helper, and a time budget. Its own pull request after T020 and T026, before T021. T022 is not merged
      without it.
      **The helper** is one process beside the gateway, with limits on memory and on the time one thing may take, and the only
      place where a note's document is ever open. `live.ts` moves into it, with the check, the repair, the recorder, late
      words, undo, and turning a note into Markdown and back. The gateway keeps what is its own: who may do what, the
      connections, the database, and the notes' stored bytes, which it hands over and never reads itself.
      For each note one thing is done at a time, in one queue: an update, a save, an undo, a repair, a version, a load. The
      helper does it and answers with the bytes to store and send on, the record, the words for search, and the state vector.
      The gateway asks `may` again, then stores it as today (what code wrote before anybody hears of it, an update with its
      record and the words carried over in one transaction) and tells the pages; if the answer is no, or the database refuses
      it for good, the helper is told to load the note again from what is stored. Work is named in a message, with its data,
      since a function cannot be handed to another process.
      If the helper ends or takes too long, what it was at is refused, a new one is started and is given the open notes again
      from what the gateway holds (stored, and accepted but not yet written), and what was waiting goes on. A note it cannot
      load within its limits stays closed with a clear message; its saved text can still be read and an earlier version
      restored, and other notes are not touched. An update that would bring a note near those limits is refused, unless it
      makes the note quicker to load: that is looked at in quiet moments by loading it afresh. The helper holds no secret,
      opens no database, stops when no note is open, and works from the built package on Windows too.
      Measured: a key press takes 7 ms there and back at the 95th percentile with one person typing and 12 ms with five, with 20
      notes of 1,000 blocks open. Reading a note's words for search is what costs most, so the helper gives them only when
      asked, at most once a second for a note and when it goes quiet; the database keeps up to which change a note is indexed,
      and a note whose index is behind is read again when it is next loaded. Taking everything out of a long
      note is an ordinary act, so the recorder has to be quick itself, and T022 waits for that too.
      **A time budget.** The time the helper spends on what a person's pages send and ask for, and each time it has to be started again for it, is counted
      for each person over all their notes, and for each note, which is allowed as much for each person spending on it, so
      that many writing together are not taken for one. Whoever, or whichever note, is past it (start at 10 seconds in
      a minute, and measure) has their connections closed and is turned away for a while, with a close code of its own, so
      that the page keeps the unsent words and does not come straight back. Text already saved can still be read. New writers
      are counted for each person too, not only for each connection. The log says which account and which note. Tests: one
      person past the budget does not stop anybody else's notes; an innocent reader of a slow note is not shut out of
      their other notes; the largest ordinary paste, and ten people typing in one note, stay well inside it.
- [x] T022b Recording a very large change in under a second of processor time (a 1 MB paste; everything taken out of a note of
      10,000 blocks), with the same records to the byte. Before T022. Then a limit on the recorder's own work: a change past it
      is kept without a record, history says it cannot be undone by itself, and a version from just before it is kept (T021).
      Also before T022. Then two cases an undo gets wrong without saying so:
      put right, or reported.

## Stage 4: the page and the agents (US1, US2, US3)

- [x] T030 The sidebar's one list and its filter, the overview, and an agent note's frame, as in
      [screens.md](contracts/screens.md) (FR-037, FR-038, FR-039). Deleted, private and locked marks. It follows today's one
      setting (FR-026). A member sees no agent notes and no Agents filter (FR-018).
- [x] T037 The note's bar, the line that says who can read and edit it, and who else is here (FR-005, FR-035, FR-040). Tests:
      every row of the line's table, the operator not yet confirmed included; pressing it says what is not stopped; the reader
      is never shown to themselves, with the note open in two of their own windows too; an agent goes when it stops.
- [x] T038 A tab for each note, as in [screens.md](contracts/screens.md), "Tabs", and one icon for a note everywhere (FR-043,
      FR-044). Tests: a preview never replaces a chat; one tab for each note; a stored layout holds no title; on
      `action: "gone"` the tab, the sidebar and the overview drop the title they hold in memory too, and the owner of a
      deleted note gets Restore; an old `/notes/...` link and a `/notes/people/<id>` one each open the right tab. `docs/workspace.md` says notes are tabs.
- [x] T031 The page: text first, then the editor (P9); offline, reconnected, too large, closed and deleted as in the contract;
      no draft in the browser's storage, unlike today's editor (`W/routes/notes/note-content.ts:21`), and a warning before
      a page with unsent words closes (FR-032). At phone width what it says about saving or a conflict has room of its own and
      never covers the title, as today's editor does. **New** comes back under the filter All once a note can be made (T024).
      On Android a word still being typed at its end reaches the note only at the
      space, so it counts as unsent too, and leaving the page or the note ends it first. On a phone the page places the Undo and Redo
      buttons (`W/routes/notes/undo-redo.tsx`), since the editor has keys only.
      Markdown habits (`# `, `- `, `[] `); dictation (FR-001 to FR-005). A picture somebody else has just put in may be refused for a second or so, until the gateway has it on
      the note's list: the page tries again. A picture from the internet loads when clicked, and
      directly (FR-020). The page marks as one action what one input event did (a key, a paste, a drop, a menu choice), and
      not what two events left in one bundle, and sends it as one update (`Y.mergeUpdates`), because many actions are several
      writes. An exact undo relies on this, keeping others' words does not (P5). The offline queue keeps each update with its
      mark. A one-line paste over a selection across blocks stays two updates: the selection is deleted and joined, then the
      text arrives. A browser test holds that every split, join, change of kind, paste over a selection and drag arrives as
      one update, and that its record names the copy the editor made: Enter (in a paragraph, a list item, over selected
      text, in a collapsed heading), Backspace and Delete between blocks, a selection over two blocks deleted, and the `1. `,
      `- ` and `[] ` habits. Two shapes are read from the editor's source and not yet run in it, and the same test checks
      them: after the ``` habit a code block stands where the paragraph was and a new paragraph after it holds the rest; a
      paste of several blocks at the cursor moves the text after the cursor to the end of the last block pasted (it adds
      its blocks after a wait, so it may arrive as two updates, which only misses the copy).
      Also from T001: `# ` or `> ` on a list item keeps its words since the patch for it, and the recorder follows them
      (`change-match.ts`). The page's browser test holds this shape with the others.
      The editor's store does not notice a block that is
      removed and put back in one update, so the page reloads that block.
      Before the page applies what arrives, it keeps the text of blocks changed here that the gateway has not confirmed. If
      one of them is removed by what arrives, the page shows the offer (spec.md, Edge Cases). It is held in the open page's
      memory only, never in the browser's storage (FR-032). Tests: online at the same moment; ten minutes offline; the block
      replaced by a change of kind and not removed.
      Mended ahead of the page, and the long-open page measured ([research.md](research.md) section 10, "Mended before
      the note page"): the list item that lost its text, words being typed with an input method, table words in copied
      plain text, Undo and Redo as buttons and `pnpm dev`. The page offers back what the editor's `onUnplaced` hands it:
      a word that was being typed when its block was removed or turned into another, or the note locked.
      Mend before the page is used: an undo or redo that makes or removes a block (Enter, then Ctrl+Z) leaves no caret until
      a click, so the next letters typed go nowhere. The caret goes to where the change was, as it does for text. Test with
      real keys: Enter, Ctrl+Z, then type; the same for Backspace that joins, and for redo.
      After a refused update (too large, a bad id; not `busy`) the page reloads before it writes again, since nothing later
      of the old one is taken. What the gateway never confirmed is offered to copy. A note that can take no new writer (4429) is
      still shown, and the page offers a copy of it, made with `copyContent` into a new note (T020).
- [x] T032 An agent's changes marked in the margin, and one notice with its name, Show and Undo, one-click undo, stop, lock (FR-008, FR-009, FR-021).
      The notice says when part of a change could not be undone, and when text is back that somebody may have deleted since.
- [x] T033 The four tools and `search_knowledge` as in [agent-notes.md](contracts/agent-notes.md), with the tool text the same
      to the byte (FR-006, SC-007), and the shipped `notes` skill
      with the text in [notes-skill.md](contracts/notes-skill.md) (FR-042), with its migration. Closed departments through their own gate (FR-011).
      A read and a save wait for a sound tree as in P4.
- [x] T034 The warnings in FR-035: before the operator's first note, on open notes, and on a Todo somebody else wrote on. A
      Todo whose writer was not recorded says that instead, and can be taken on (FR-031).
- [x] T035 Cron jobs and hooks whose author is unrecorded or somebody else, listed with their prompts, and taken on by the
      operator (FR-031). Tests: the prompt changes between showing it and the click; another owner clicks before the
      operator is confirmed; `cron/jobs.json` is changed on disk afterwards; an agent tries it. And
      from end to end: a job that was taken on runs, works on the Todo made for that run, and reads the note.
- [x] T036 Playwright: two browsers and an agent on one note; SC-002 measured.

## Stage 5: the canvas (US4; FR-010)

- [x] T040 Page and canvas of one note, cards, shapes, arrows, pen, frames; view-only on a phone. Deleting a frame takes
      out the connectors on what was in it, which the editor leaves pointing at nothing. Test: delete such a frame, undo,
      redo: the note is as after the delete.
- [x] T041 The `canvas` block for agents: read, add, connect, reword, remove; a bad line changes nothing;
      `append` with a block only adds, refuses a `text` line, and leaves one arrow where the same one is there. The block never shows on the page as code.
- [x] T042 Everything on a canvas readable as text, in reading order (FR-025).

## Stage 5b: custom apps in a note (US9; FR-045 to FR-052)

How each part works is in plan.md, P12, and how it looks in [screens.md](contracts/screens.md), "A custom app in a note". A
trial of all of it but the canvas line has run (research.md, section 11). It is a guide and not a base to build on.

- [x] T043 [P] What a plain app, path and part are, and the line that names them, in one module of
      `packages/gateway-events`. The gateway's check asks it for `prop:app`, `prop:path` and `prop:part`
      (`G/notes/human/live-check.ts`), and for an app block's `width` and `height`. The whole block is judged whenever
      its flavour, app, path, part, width or height is written. Tests: each thing the rule leaves out, sent by a page,
      saved by code and found in a stored note; the flavour and a bad size in two updates, in either order, where the
      second is refused; a stored note with a bad app block opens, can be written in, and the block can be removed; the
      app id rule is the one in `W/apps/types.ts` and the gateway's own, which now ask this module, and an id that starts
      with a hyphen is refused. Also where a press on Start is kept: the table
      `human_note_app_starts` (data-model.md), `PUT .../app-starts`, and `appStarts` in the note's details
      (contracts/gateway.md). Tests: each kind of chat, an app's server code and frame, and the remote connector are
      refused; somebody who may not read the note gets the answer for one that does not exist; nobody is told of
      another's press, the owner included; one owner's press is not another's before the operator is confirmed; a
      copy has none; a press that crosses with taking access back leaves no row. A press is judged as it
      is read, by how its person has the note now and since when, in one function beside `noteAccess`; nothing is added to
      the code that changes accounts. Purging a note clears the table (`HELD` in `G/notes/human/purge.ts`). Tests: take
      the note away, give it back, and the app waits for Start again: deleted and restored, a share taken back or left,
      and an account removed. For the operator's notes, with two owner accounts and a paired browser: confirmed, handed
      over, handed back, recovered, unset, and an owner made a board member and an owner again while nobody is
      confirmed. An owner the note is also shared with keeps their press, as does a disabled account that is enabled
      again, in its own and shared notes.
- [x] T044 [P] The frame in a browser (`W/apps/frame/`, `G/gateway/server.ts`). The gateway serves `app-frame.html` by
      the table in P12, "The frame, in a browser", and the fonts for a page with no origin. The app's frame stands in
      the holder. The frame's two files are in the web build, the npm package and `pnpm dev`, and the service worker
      does not fetch them at start. No referrer, the dashboard's styles alone, a list of the `<html>` attributes it is given
      and no events about people's notes. For a frame in a note, all of P12, "What is
      different for a frame in a note", with the messages `leave` and `gone`. Who has the keyboard (FR-049) is settled
      for every frame in `person.ts`, and is made to hold for one in a holder and beside the editor. It can be two pull
      requests: the page, its policy and the holder, then the keyboard. Each
      row and each rule is a test in Chromium, Firefox and WebKit, with a test app that does not keep to the rules:
      - it finds no referrer, no style, attribute or event of a note, and nothing of the page around it, and cannot
        fetch;
      - nothing it asks for draws it or another app in the page;
      - no other site is asked for anything, and the frame is taken down when its page goes, and not when its block is
        moved or it reloads itself;
      - a web link opens a new tab, and the note is still there;
      - a page that comes to stand where the app's was is given nothing, whatever it says of itself;
      - what is typed in the note arrives in the note, as an app beside it starts and later, with the pointer over the
        app; one press on the page gives the app the keyboard;
      - a line is indented with Tab, the app takes the keyboard at that moment, and what is typed next is in the note;
      - Escape twice comes out of an app that stops every key;
      - the page is always served with its policy, however its address is written, and its script runs nothing in a page that has an origin, each tested
        without the other; the policy is right behind a proxy with `https`, and one that changes the `Host`;
      - a frame that is never ready ends in the box within 10 seconds.
      An app in a tab of its own still shows other sites in frames, and file and document previews still open. The
      installed apps' own frame tests still pass, and `docs/internals/app-frames.md` no longer says that the web UI is
      unchanged.
- [x] T045 The Markdown of an app: the `app` block and the `app` line of the canvas block, every row of the tables in
      [agent-notes.md](contracts/agent-notes.md) (`G/notes/human/markdown/`). After T033, T041 and T043. An app straight
      on the canvas counts for `has_canvas`. `GET /api/human-notes/:id` gives the sizes, which come back from the helper
      with the text, in its `markdown` read (`G/notes/human/helper-works.ts`). Tests: saved back unchanged,
      nothing changes; a move keeps the block and its size; a removal, a move and a new size are undone exactly; random
      rounds with apps among the blocks; a canvas line changed to another app keeps its name, place, size and arrows; an
      appended `app` line with a name already there refuses the save; a block with no path or part is read as P12 says;
      one whose app, path or part is not plain is in neither the text nor the sizes, and is still in the note after a save.
- [x] T046 The block in the editor (`W/lib/notes-editor/app-block/`): its model, how it stands on the page and on the
      canvas, resizing, going in and out by keyboard, and the `NoteApps` interface. Going in puts the focus back where
      it was in the app. The editor hears no keys from the moment an app is in use until the person is back in the note, by a
      press, by Tab or by Escape. It hears them again when the app is taken down or moved, or its note is closed, and never
      stays without. After T031, T040 and T043. On the page it need not wait for T040. No patch to the editor. An app on the page is stored
      with `xywh` `[0,0,0,0]`, one put in from the sidebar or the menu and one dragged back from the canvas alike. Test: one
      whose place in the page is lost is put back on the page by the gateway's repair. A pasted block whose app, path,
      part or size is not plain is left out before it is in the document. A resize is one step to undo and is sent as one action: it
      has to be written in a transaction of the editor's store, or the history never hears of it. What is copied as text
      is its Markdown. A new block is written with its app in one transaction, so nobody sees one without. A test each: on the canvas the first press selects and the second uses; in use it is in front of
      everything; its use ends when somebody else moves it, resizes it, opens it elsewhere or covers it, with a card and
      with a shape; it is never smaller than 240 by 160. Also: what is typed in an app changes nothing in the note, on
      the canvas too, where single letters pick tools; a Tab after the person has gone past an app, with nothing focused,
      changes nothing in the note, and the note's keys work again after each way out of an app and after it is taken down or
      moved, on the page and on the canvas, in Chromium, Firefox and WebKit; the editor's own handle moves it; the drag's picture of it runs
      no second app; a read-only note offers no edge and no menu; a size far outside the limits, or that is no number,
      is drawn within them; a pasted block that is not plain is left out, and the rest of the paste is there.
- [x] T047 What the note's screen draws in the block (`W/routes/notes/human/`): the bar, the menu, every row of the "not
      running" table, Start, and which apps run (FR-048, FR-051). After T043 to T046. The bar's class names are none of
      the editor's: its stylesheet has a `truncate` of its own. The first draw shows each app's box at its size. Tests:
      each row of the table; the name shows at the smallest size, and while it is in use; an app that was started starts
      by itself in a second browser of the same person, and waits at another path, in a copy and for somebody else;
      **Always open here** counts as a press and a pasted block does not, and it is not offered at an address a block
      may not hold; nothing of it is in the browser's storage, and a press the gateway could not keep still starts the
      app; twelve apps scrolled past, never more than four running; the one in use is never stopped; a board member sees
      no name.
- [x] T048 Putting one in: the drag from the sidebar onto the page and the canvas, the edges that still split the pane,
      and the `/` menu (`W/routes/chat/layout/use-split-grid-add.ts`). After T047, which says which apps there are.
      Tests: a drop between two lines, on an empty note, on the canvas when it is zoomed, at each edge, on the tabs, on
      a note that can only be read, and on a chat's composer as before; an app dragged from the page out onto the
      canvas, and undone.
- [ ] T049 The whole of it: US9 from start to end with two browsers and an agent; SC-013 and SC-014; on a real phone and
      in the desktop app on Linux, and the box in the Mac and Windows apps. Its parts of T070, T071 and T072.
      `docs/apps.md` and `docs/notes.md` say how to put an app in a note, that it starts again when moved, what an app
      cannot do in a frame, in a note as in the Linux and phone apps, and that sharing a note shows which apps are in
      it. `docs/notes.md` also says: "A custom app that is turned on can do whatever the person using it can. It can
      follow every chat they can open as it is written, and that includes a chat that has just read one of your notes."
      The `create-app` skill says that an app's page may be drawn as small as 240 by 120: the smallest block, less its
      bar.
      Done: all of it but the real phone, the built app on Linux and the box in the Mac and Windows apps. US9 with two browsers and
      an agent, and SC-013, are `e2e/notes-page/app-whole.spec.ts`. SC-014 is in `app-block.spec.ts`. SC-013 in Chromium: 844 ms
      without apps, 894 ms with twelve.

## Stage 6: find, keep, take away (US5, US6; FR-013, 015, 016, 017)

- [x] T050 [P] The index, Notes search, the command palette, and `people:` for agents. A result opens at its block. The
      palette's recent items keep a title in the browser today (`W/components/global-search/rows.ts:57`): for a human note
      they keep the address, and ask for the title (FR-032). Test: open a shared note from the palette, take access back,
      and neither the palette nor the browser's storage has its title. The same for a deleted note.
- [x] T051 [P] History: changes and versions, restoring one.
- [ ] T052 [P] An agent note into a human note: preview, nothing dropped silently, the original untouched; files the gateway
      reads and `docs/` not offered.
- [x] T053 [P] Export with pictures; the whole test set exports with all of its text (SC-008).
- [ ] T054 Links between notes that follow a rename, and "Private note" for a reader who cannot open one.

## Stage 7: other people (US7)

- [x] T060 Sharing: read, edit, change, take back; the warning that the person's agents come too. For a note that holds custom
      apps, one line more: "They will be able to tell which apps are in it."
- [ ] T061 Notes in the board members' app, through their own router and socket lists; the four tools for their own agents, for
      human notes only.
- [ ] T062 Removing, disabling and demoting an account, and handing the operator over (data-model.md, last section).
      Each of these, and confirming the operator, tells open pages of the notes it touches, so that the line under the title
      and the sidebar are right at once in both directions: who has lost a note, and who can read it now. It goes by the one
      watch of account changes there is (`G/accounts/board-members.ts`), not a second. Removing an account also deletes its
      presses on Start (`human_note_app_starts`, FR-048).
- [ ] T063 The remote connector: its person's notes, and the private notice. Tests: a reply that carries a member's words closes
      notes to it, and an hour later they open again; a chat it started within that hour stays closed; a second reply starts
      the hour again (FR-031).

## Stage 8: before it reaches `main`

- [ ] T070 The access test (SC-009): every route, socket, event and tool there is, as each kind of person and chat. It reads the
      routes from the tables the gateway uses. Prove it fails by opening one route on purpose.
      Done so far (stage 2): `G/notes/human/__tests__/private-note-access.test.ts`, over every path the source names, the
      sockets, events and agent tools, as each kind of person and chat, for a private note, an open one and one opened to a
      closed department, and through the calls that hand a note mark on, which the compiler finds (`access-calls.ts`), each
      listed with what would show it missing; `G/calendar/__tests__/note-marks-calendar.test.ts` asks the calendar's replies
      for what a run that read a note wrote. A chat's writes are
      asked on the paths listed in `CHAT_WRITES`; a write not on the list is not asked as a chat. Left: each later stage puts its paths in
      `access-routes.ts` and plants what they hand over; custom apps' own routes, the remote connector's own door, and the
      other paths that file lists as not asked.
- [ ] T071 A security review of its own, by somebody who built none of it: access, marks, the socket, pasted and stored HTML,
      `javascript:` links, SVG files, picture addresses, what a hostile editor can put in a document, and what a false mark for
      one action can do (P5), and the known way an undo after others' edits can put words back inside a word (P5: words erased, a
      line broken before them, the letter before the gap erased by somebody else and the lines joined). It judges the two
      limits of P7 on who is behind a chat: what a chat reads with its own tools, and a note in its prompt that an agent wrote.
- [ ] T072 WCAG 2.2 AA on the page, with a keyboard and two screen readers (FR-025).
- [ ] T073 Upgrade a copied instance: every file in `knowledge/` the same, and today's tools and routes answer the same
      (SC-004). A year of made-up notes: size of the database, time to start, time to open.
- [ ] T074 Record the requests of a session that uses everything: none to a third party but the pictures clicked (SC-006).
- [ ] T075 Documentation: `docs/notes.md`, private boards (both pages), search, backups, remote MCP; the comments in both hook
      files that say an author is never behind a hook; pictures of the new pages. The page on Notes says that whoever may
      message the operator's connector can reach what the operator can, notes included. It also says that a note which many
      thousands of page loads have written to takes no new writer, and that a copy of it does.
- [ ] T076 [quickstart.md](quickstart.md) from start to end, with SC-001 and SC-011 done by people who have not seen it before.

## Order

Stage 1 first, except that stage 2 needs nothing from it. Stage 3 waits for T001, and can run beside stage 2; T022 and T024 wait for T013, and T022 for T026. Stage 4 needs both. Stages 5, 6 and 7
need stage 4 and not each other. Stage 5b comes straight after stage 5 and is in the first release. T043 and T044 need nothing and can be done at any time. Stage 8 is last, and T070 is started in stage 2 and grows with each stage.
