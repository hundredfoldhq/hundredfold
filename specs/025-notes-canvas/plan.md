# Implementation Plan: Notes as live pages with a canvas

**Branch**: `spec/notes-canvas` | **Date**: 2026-12-30 | **Spec**: [spec.md](spec.md)

**Input**: [spec.md](spec.md). Findings and measurements are in [research.md](research.md), the tables in
[data-model.md](data-model.md), what agents see in [contracts/agent-notes.md](contracts/agent-notes.md), the routes and live
connection in [contracts/gateway.md](contracts/gateway.md), and the screens in [contracts/screens.md](contracts/screens.md).

## Summary

A human note is one Yjs document, held by the gateway and stored in `registry.db`. The page and the canvas are AFFiNE's
editor, taken from npm at a pinned version and loaded only when a note is opened. Agents keep their four note tools: the
gateway turns a human note into Markdown to read, and merges what an agent changed back into the live document. Every way to
a note asks one access module, which reuses who a chat acts for and who is behind it, and chats that read a note are marked
as chats that read a private board are. Agent notes and their code do not change.

## What already exists (Principle VII)

Lines verified against `origin/main` at `f993af87d`. `G/` = `packages/hundredfold/src/`, `W/` = `packages/web/src/`.

### Notes, search and tools

| `path:line` | What it is | Used / rejected |
| --- | --- | --- |
| `G/gateway/api.ts:2184` | the notes routes, over files | agent notes: **unchanged**. They gain one branch for a human note's address |
| `G/notes/store.ts:373`, `:573` | list and update of files, whole body against a revision | **unchanged**. Rejected for human notes: it replaces, and cannot merge |
| `G/notes/store.ts:681` | knowledge search over files | **unchanged**; human notes are searched beside it |
| `G/mcp/note-tools.ts:31` | `validatePath`: a path must be in `knowledge/` | **extended** to accept a human note's address |
| `G/mcp/note-tools.ts:117` | the `hint` a list answers with | **pattern**: teaching goes in replies, which cost nothing per session |
| `G/mcp/__tests__/tool-manifest-budget.test.ts:11`, `:390` | the budget 4960, and the largest form at 4959 | no tool text changes |
| `G/mcp/held-chat-tools.ts:22`, `G/gateway/held-router.ts:60` | the closed list of tools and routes for a member's own agents | gain the four note tools, for human notes only |
| `G/gateway/remote-mcp/profile.ts:16` | the remote connector's tools, with the note tools | reach human notes by the same rules |
| `G/gateway/department-scope/knowledge-routes.ts:129` | a closed department's notes | gains the check of a per-note grant (FR-011) |
| `G/search/entity-results.ts:147` | notes in global search | gains human notes beside them |
| `G/work-items/search-index.ts:20` | FTS5 over Todos, kept current by triggers | **pattern** for the human notes index |
| `G/apps/host/notes.ts:32` | custom apps' notes | **unchanged**: apps reach no human note |

### Who may read, and who is behind a chat

| `path:line` | What it is | Used / rejected |
| --- | --- | --- |
| `G/calendar/privacy/readable.ts:25`, `:180` | `Reader`, and the reader behind a request | **reused** as the input of the access module |
| `G/calendar/privacy/readable.ts:205` | `Visibility`, which does nothing while no board is private (`:224`) | that shortcut must also ask about note marks (P8) |
| `G/calendar/privacy/requesters.ts:119` | who a chat acts for, with `scopeBoard` for a dispatched Todo | **reused** for "through its person" |
| `G/calendar/privacy/personal-employees.ts:92` | `onlyPersonBehind`: everybody behind is this person, or nobody | **reused** as the one test both ways ask |
| `G/calendar/privacy/session-people.ts:75` | who is behind a chat. It leaves out who wrote its instructions, on purpose | **unchanged**. Its module gains a list of its own for notes |
| `G/calendar/privacy/people-writes.ts:18` | `recordWriters`, which adds nobody to a personal agent's chat | the notes list is written before that early return |
| `G/gateway/remote-mcp/principal.ts:17`, `G/calendar/privacy/marks.ts:15` | the connector's one chat for each email, and the hour it hands marks on for | the same hour for who is behind it |
| `G/calendar/privacy/marks.ts:17`, `:98`, `:109` | a chat's private marks, copied and handed on. By board | gains marks by note, in the same functions |
| `G/calendar/privacy/session-access.ts:34`, `:55` | who may open or list a chat; 42 uses across the gateway | **extended** here, so these callers follow |
| `G/calendar/privacy/detect.ts:130` | `privateBoardsCarried`: what a reply, frame or message carries, by board | gains the notes carried, for the three rows below |
| `G/calendar/privacy/feed.ts:57` | which sockets get a live frame, with a shortcut of its own | asks about note marks too |
| `G/gateway/private-mark-recorder.ts:140` | marks a chat with what it read, and whoever it hands on to | asks about note marks too |
| `G/calendar/privacy/notice.ts:37` | the notice a chat gets with private content | says it for a note |
| `G/gateway/starter.ts:70` | `behindOfComment`: an agent's comment carries everybody behind its chat | **pattern** for all text. It reads `session_people` alone, so notes ask their own list |
| `G/work-items/store.ts:1016` | the Todo edit. Its event has a name, not an account | takes who is behind the write, and records it |
| `G/work-items/comments.ts:82` | who edited a comment, left out for an owner's own | not enough: comment writers and editors get author rows |
| `G/work-items/store.ts:1172` | giving a Todo to somebody else lets go of its chat | the chat keeps the Todo's writers, where `keepLinkMark` is called |
| `G/gateway/project-brief.ts:20` | a project's description goes into every brief on its Todos | its writers are recorded and counted |
| `G/cron/runner.ts:132`, `G/calendar/series.ts:317` | Todos the gateway makes from a job or a repeating Todo | take the writers of their source |
| `G/calendar/google/links.ts:79`, `G/apps/host/todos.ts:46` | Todos made from a calendar event or by an app | writer not recorded |
| `G/cron/jobs.ts:38`, `G/cron/scheduler.ts:143` | jobs in a file, with no author; runs start with nobody behind | authors are kept beside the file, not in it |
| `G/board-hooks/actions.ts:23`, `G/calendar/hooks/actions.ts:36` | hooks start with nobody behind, "the documentation says so" | that stays true for personal agents; notes ask their own list |

### Live connection, storage and the app

| `path:line` | What it is | Used / rejected |
| --- | --- | --- |
| `G/gateway/server.ts:1245` | the upgrade switch, with the sign-in and origin checks | gains one path |
| `G/gateway/apps-shared-ws.ts:79` | a WebSocket channel beside the gateway's own | **pattern** |
| `G/accounts/member-sockets.ts:26` | `addGuarded`: a member's socket that closes when a permission goes | **reused** as it is |
| `G/accounts/member-router.ts:32` | the only sockets a member may open | gains the note socket |
| `G/accounts/member-calendar-routes.ts:234` | members are told Notes is off | answers with the real setting |
| `G/sessions/file-registry.ts:66` | the shared file store | **rejected** for a note's pictures (FR-032) |
| `G/backup/coverage.ts:23`, `:85` | what a backup saves; `registry.db` is in it | one new row, for pictures |
| `G/accounts/users.ts:144` | removing an account | also settles its notes |
| `W/routes/notes/note-editor.tsx:332` | today's editor | **unchanged**, for agent notes. Its reading view shows a human note while the editor loads |
| `W/routes/todos/task-page/live-body-editor.tsx:2` | TipTap, used for Todo bodies | rejected: page only, and a second document model beside the canvas |
| `packages/web/vite.config.ts:157` | what the service worker downloads at start: named files only | the editor's chunks are not named, so start-up does not grow |
| `packages/hundredfold/scripts/third-party-notices.mjs:30` | the licences the web build may carry | gains `Zlib`; the rest already passes |

## Technical Context

**Language/Version**: TypeScript, Node 24, React 19. The editor is Lit web components inside one React component.

**New dependencies**: web: `@blocksuite/affine` 0.22.4 exactly (MIT), `@vanilla-extract/vite-plugin` to build it. Gateway:
`yjs`, `y-protocols`, `lib0`, `mdast-util-from-markdown`, `mdast-util-gfm`, `micromark-extension-gfm` (all MIT, no native
parts). For export, `yazl` 3.3.1 exactly, with its one dependency `buffer-crc32` (both MIT).

**Storage**: new tables in `registry.db`; pictures as files in `<home>/human-notes/`.

**Testing**: vitest for the gateway and the web units, Playwright for two browsers and an agent on one note.

**Target Platform**: gateway on Linux, macOS and Windows; Chromium, Firefox and Safari; the desktop and mobile apps.

**Performance Goals**: an agent's change seen in 500 ms, 95 in 100 (SC-002); text readable in 1 s (SC-005).

**Constraints**: no new tool text (SC-007); nothing sent to a third party (FR-020); start-up download unchanged.

**Scale/Scope**: a handful of people and agents in a note, a few thousand notes, 2 MB of text in one.

## Constitution Check

| Principle | Check |
| --- | --- |
| I | Nothing goes to the upstream project, or to AFFiNE. |
| II | Rung 3: the system closes a loop the operator closes by hand today, choosing between "Reload" and "Overwrite". It stops there because a note is something to work on, and does not say when to work. It starts no work and spends no model capacity. Agents' writes have a ceiling (FR-021), and every change says who made it and can be undone. |
| III | The conflict was reproduced, and the proposed merge run against it ([research.md](research.md), section 3). |
| IV | **Rung 1.** Four existing tools, three existing places for replies, one shipped skill. No tool is added, and no description or schema changes, so the cost is 0 tokens against a budget with 1 to spare. |
| V | No new setting (FR-026), no plug point for other editors, and no storage layer. The access module has six callers on the day it lands: routes, socket, tools, search, files, chats. |
| VI | Merging, undo, access and marks are state machines and get real tests. The access test goes over every route that exists instead of a list of them. |
| VII | The tables above. |
| VIII | Comments and pages this makes false are in the tasks: `docs/notes.md`, `docs/internals/private-boards.md`, and the two "nobody behind" comments in the hooks. |

**After design**: no violation, so there is no Complexity Tracking section.

## Decisions

### P1. The editor comes from npm, pinned (settles D2)

`@blocksuite/affine` 0.22.4, a normal dependency of `packages/web`. The research expected to build it from AFFiNE's
repository, because npm stopped in July 2025. Compared with the source of 29 December 2026, the parts we depend on have
moved little: 134 changed lines in the document store of about 8,300, and 197 in the block model of about 6,300. A second
repository, a build of 256,000 lines and a package to publish would buy little.

- A fix we need is carried with `pnpm patch`. Building from source comes back only if that stops being enough.
- Before release, the changes since 0.22.4 are read for security fixes, and those are carried.
- We register only the blocks the spec needs: text, headings, lists, tasks, quotes, code, dividers, tables, pictures, files,
  cards, shapes, connectors, frames and pen. Databases, mind maps, templates and every embed that calls another site stay
  out. A link to a video stays a link.
- The proof of concept leaned on AFFiNE's test helpers. The product has its own workspace and editor container.

### P2. Colours are ours, which also settles the licence

Of 362 packages, two fail our licence check. `pako` is "MIT AND Zlib", and Zlib is permissive, so it joins the list.
`@toeverything/theme` is MPL-2.0 and is not shipped. A small module of ours takes its place, with the same exported names and
our own values from the app's design tokens. We need that mapping anyway, so that the editor looks like the app (FR-023). It
is written from the names the editor asks for (about 200), and no value is copied.

### P3. The editor's styles are held inside it

The editor has bare rules such as `input`, which changed our own search box. Each rule's subject is narrowed to the
editor's roots, `input:where(<roots>, <roots> *)`, which keeps its specificity. One function does it, in the build for the
editor's style files and in the browser for the styles its packages add as they run, and those are on the page only while an
editor is open. The roots are the editor's own element and the few places its packages put things elsewhere. CSS `@scope` was
planned and is not used: research section 7 has why. A shadow root was considered: selection inside one still differs between
browsers. An iframe would cut off menus, shortcuts and dictation.

### P4. One live document, in a helper process

A note's document is open in one place: a helper process beside the gateway, with a limit on its heap and on the
processor time one message may take. The check, the repair, the recorder, late words and undo run there. The gateway keeps
who may do what, the connections, the database and each note's stored bytes, which it hands over and never reads itself.

The first thing asked of an open note loads it; the last page to close it, and a quiet minute, let it go. One thing is done
to a note at a time, in one queue. The helper answers with what to store and send on, the state vector, what is broken in
the tree and, when asked, the words for search; words are asked for at most once a second for a note and once it goes
quiet, and the note's row says while the index is behind. The gateway asks `may` again after the answer, then stores and
tells. Changes are written within 250 ms. After a crash, an open page sends again whatever the gateway lacks.

- **A helper that ends costs no accepted word.** The next one is given each note, when it is next needed, from what is
  stored and what was accepted and not yet written. What the helper was at is refused or tried once more, and what was
  only waiting goes on. Each helper has a number, and nothing from an earlier one counts. A stop of the gateway does not
  wait for a busy one: it is given a moment, then ended, and what it had not answered counts against nobody.
- **A time budget.** The helper's time, and each time it has to be started again, is counted for each person over all their
  notes and for each note: past what a minute allows, connections are closed and turned away for a while. What one
  message and one minute are allowed fits large accepted work on slower machines and on Node 22. A person is also held
  to what ten minutes allow: past it they change nothing until there is room again, and can read meanwhile. A note that
  ends the helper again and again, or cannot be loaded within its limits, is closed for a while; its saved words can still
  be read by search. Somebody whose changes keep ending the helper waits longer each time before they can change
  anything, and can read meanwhile. An agent counts as its chat.

Every write goes through one place (the helper's `helper-note.ts`):

- **Checked.** What an update added is read before anybody hears of it: block and canvas element ids are letters, digits,
  `-` and `_`, and so is every reference to one, in a group, a frame, a database, a connector or a link. The only shared
  types are maps, lists and texts, none inside a text, and there are no bytes or big integers. Each type holds only what
  it is written with, and every value can be written again, as a copy or an undo does. Nothing later work could not do is
  taken: lists and objects, and shared types in one another, stop 64 deep, no writer's number or count passes 2^32, and a
  note takes 20,000 writers, one for each time a page loads it and types. One update from a page is 8 MB at most, as much
  as a note may be stored, so that bringing back all a note held is not refused for its size. It brings at most 32 new
  writers for one connection, and no update brings more than 5,000 pieces of lists that each go on from the last. A log
  row merges little, so that loading keeps to the same. A repair takes time in line with the size of the note. A note's
  words stop at 2 MB and the stored document at 8 MB. Only what makes a note bigger is refused, and an undo, a restore, a
  repair and forwarded words pass. A refused update is taken out by dropping the document and loading it afresh. Nothing more is taken from
  its connection, as a later update can build on it or delete what it was to replace: the connection is closed and the
  page reloads before it writes.
- **A database that fails costs nothing.** A note is discarded only when its row is gone or purged. Otherwise what is not
  written is kept and written when it can be. While a note cannot be read from it, a page is answered `busy` and keeps its
  document.
- **What waits.** An update that needs something the note does not have yet is not handed to Yjs, which would keep it
  uncollected: it waits in memory, is never stored or sent, and is applied by itself, with its own mark, when it fits. Only
  so much waits for one connection, and none that lacks what more than 256 writers wrote. What waits is dropped with its connection, or when its person may no longer edit.
- **What the document made of it.** The log and every listener get what the document emitted, never the bytes that came in.
  An update sent again can hold words that have been removed since, and that somebody given access since must not get.
- **Code is committed before anybody hears it.** An agent's save, an undo, a restore, a repair and forwarded words are
  committed first. A commit outlives the gateway being killed, not the machine losing power. Otherwise, after a crash, another page would send them back in under its person's name. For typing that
  gap stays, up to 250 ms: a stated limit.
- **One writer for code.** Code writes under one client id for as long as the note is loaded, and a new one at each load.

A page keeps the updates the gateway has not confirmed, in memory only, and on return sends them one by one in the order they
were made. The usual Yjs sync follows, for anything still missing. That sync alone would send a long offline run as one
update, which does not say what was copied from where, so an undo could bring back text others had deleted (P5). An update
sent twice changes nothing. Tests (T022, T031): ten minutes offline with splits, joins and changes of kind reaches the
gateway as separate updates and undoes exactly; the connection drops half way through the resend.

- The document keeps no deleted text (`gc` on). Folding changes in and keeping a version go through a loaded document, because
  joining stored changes directly keeps deleted text. A page is always sent the document, never the log of changes. So text
  removed before somebody had access is never sent to them (FR-017). Tested, with `gc` off as the control.
- Who made a change is decided by the connection it came in on, never by what the page says. The gateway says who has
  the note open, from the connections it has. No awareness goes over, and nobody's cursor is shown.
- A viewer's connection can read only: anything it sends to the document is dropped, and the page is told.
- Changes merged from several people can leave the tree broken: a block listed twice or nowhere, a loop, a child that is
  gone. Only the gateway repairs it. After a change to the tree it looks (`findBreaks`), looks again 2 seconds later, and
  repairs only the blocks broken both times in the same way (`stillBroken`, `repairTree`), because one person's action can
  arrive in two halves. Nothing reads or keeps a half-done note: an agent's read, an agent's save, a version and a fold wait
  until the tree is sound or repaired, 2 seconds at most. If it is still broken then, a read and a version take a mended
  copy, a fold waits for another time, and a save is turned away as busy, because a save of a mended copy would carry the
  mending as part of the agent's change. An agent asks `access.ts` again after the wait. Pages get every update at once. The
  repair writes nothing on a sound tree, is its own transaction, and is not in the history.

### P5. One record of a change does undo, for people and agents

Each change stores which characters it put in, what it took out and from where, and the old values of what it set.
`changes.ts` undoes one in either of two ways, the same one for the whole change.

- **Put back.** Where everything the change altered is still as it left it (the same characters, not only the same words;
  other people may have edited everything else, down to the next cell of a table or the next shape of the canvas), undo
  writes what was there before, into the same text objects. It is exact, needs no mark, and so is the undo of that undo.
  So one person alone on a note gets exactly the note back, as long as its block tree is sound and nothing they altered
  holds a list of maps or texts. On a canvas that needs our page to take the connectors on the shapes
  of a frame it deletes, which the editor leaves, and with which such a shape would stay, reported.
- **By the rules.** Where somebody else has touched any of it, undo removes the characters that are still there, puts back
  what was taken out, and restores a value only if it is still the one that change set. Others' later typing is untouched.
  The rules are written at the top of `changes.ts`, and checked against a plain model, 2,000 random rounds for each kind.

For the first, the record also holds what the change altered as it was, and a short print of how it left those same
things. The recorder
watches the whole document from a change's first transaction until the change is closed, so that it sees anybody else
writing in the same block meanwhile: anywhere the change wrote, also in what it has since taken out again. Every sequence of up to four edits by one person, and 8,000 random rounds each with
one person and with others editing beside, are exact.

By either way, a thing the change added goes only if nothing of anybody else's hangs on it, and otherwise stays and is
reported as `kept`: a table's row or column while a cell of it has words, a shape while a connector ends on it or a group
or mind map lists it, a mind map's node while another hangs under it. What stays keeps the size and colour the change left
it with. If the change took such a thing out again itself, others' words in it come back, and the thing with them. A colour or a width alone goes with its row. A
frame takes in what lies inside it by itself, so it is no reason to keep anything: what goes is taken off its list.

A person's typing is grouped: one change ends after 5 quiet minutes, or when they leave. Somebody who types for hours never
has 5 quiet minutes, and one undo would then take out all of it, so a change also ends after 30 minutes, at the next pause
of 3 seconds, and at once when its records pass 8 MB, about 30,000 keys, which is undone in a second or so of processor
time. An agent's save is always one change. A person's change closes only once the tree is sound, or after the repair.
Giving access ends it too, after 2 seconds of waiting for a sound tree at most, and it ends before the gateway has the
helper let the note go or stops, as the tree stands then.

**What is kept, and when** (data-model.md "History"). The gateway decides when a change ends and writes its records; the
helper makes them. Writing the whole record of an open change with every update would cost more with every key, so each
update leaves a small record of its own, in its transaction, and the whole record replaces them when the change ends. Words
and record are in the database together or neither is, and a stop in the middle of a change costs that change its exact
undo, never a word. The records such a change is left as are taken back together where they can be (data-model.md).

The helper is given at load only what late words read of the records kept, not the words in them: 90 days of whole records
of a busy note could be more than a gateway has memory for, and every restart would read them again. An undo brings the
records it needs with its own message. If they are more than one message may take, it is refused as `large` before it is
sent, and the page points to the versions, as it does when an undo or a restore runs past the helper's time.

Where no record of something can be made, it is accepted all the same: its change cannot be undone, a version of the note
as it was before is kept from the stored bytes, and no undo goes past the gap, as it could only guess what became of the
words.

What follows about copies matters only for the second way.

Text that a split, a join or a change of kind copies to another block is followed to where it was copied, so that others'
typing in it is kept. A copy is looked for only in an update marked as one action, and only in the shapes the editor makes,
character for character (`change-match.ts`); nothing is guessed from likeness. So an exact undo by this way relies on one
marked update for each thing a person does, and keeping what others wrote does not: with no mark nothing is taken for a
copy, which at worst brings deleted text back or leaves the change's own standing. Only a page sets the mark, for what one input event did
(T031), and the gateway passes it on only for that update alone (T022). An agent's save and whatever else arrives are never
marked. What the gateway writes itself states what it copied.

The gateway takes a mark as given, since it cannot see what one input event did. A mark on an update that holds more than
one action costs the text written in that update, with one exception: if the same update also moves another person's words
onto a spot where they spell a copy of a third text, an undo of that third text takes them. Whoever can send such an update
could delete those words outright. The undo that takes them can itself be undone, and a version kept since they were
written holds them.

So an undo is given `later`: everything recorded after the change, which is other changes, undos, restores, repairs and a
change still being typed. It says what it could not take back: a block kept or moved because others used it, one that is
gone, a setting somebody else has changed since, and text that is back although somebody has deleted it since from what may
have been a copy. The rules are written at the top of `changes.ts`.

Two limits, both of the second way:

- What was taken out goes back after the character that stood before it. If that was copied elsewhere and erased there, the
  words can come back inside a word, and the undo reports the block as `kept`.
- Typing over a selection that spans blocks, and pasting several paragraphs over one, say nothing of where the rest of the
  last block went. Undo brings that block back whole and others' words stay, but what they deleted from it since comes
  back too. A page could state the copy itself if this turns out to matter.

An undo repairs the tree at once only if it was sound before it. If it was broken, the undo leaves the break alone, and
The gateway holds the undo until the tree is sound or repaired, 2 seconds at most, then goes ahead either way. Whether the
caller may still undo is asked after the wait, right before it writes.

The record of a change still being typed is written in the same transaction as its updates, so that a gateway that stops
keeps both or neither.

### P6. Agents: same tools, a different address

A human note's address is `people/<id>.md`, beside `knowledge/` and never inside it. Agents learn this from replies:

- `list_notes` and `search_knowledge` add one fixed line that people's notes were left out, and that starting the query with
  `people:` includes the ones the agent may read. The line is the same for everybody.
- `read_note` answers Markdown, with a revision that stands for exactly the text it returned. `update_note` finds that text,
  works out what the agent changed, and merges only that. Blocks it did not touch keep everything Markdown cannot say.
- Canvas cards and arrows are lines in one `canvas` code block at the end. Adding a line adds a card or an arrow.
- `create_note` with the folder `people:` makes a human note for the person the chat acts for.
- What an agent sends is always Markdown, and `markdown/` turns it into blocks as it is saved (FR-041). One table says what
  becomes what, and the same code copies an agent note to a person's notes.
- The shipped skill teaches all of this. Its new text is [contracts/notes-skill.md](contracts/notes-skill.md).

### P7. One module says who may reach a note

`G/notes/human/access.ts` answers `none`, `read`, `edit` or `owner` for a `Reader` and a note, and nothing else decides it.
For a chat it follows FR-031 in order: which kind of chat it is, its person with full access, then whether the note is open;
and for both, that only the right person is behind it. A kind of chat it does not know reaches nothing.

**Who is behind a chat, for notes**, is two things joined, by one function that everything asks:

1. The chat's own list, `session_note_people`: everybody who started it, fed it, or wrote the text it was started or fed with.
2. The writers of the Todo it works on now, and of that Todo's project, looked up each time.

What a chat hands on, to a child, a copy, a message or any text it writes, is both, as they are at that moment.

*The list* is complete by itself and does not lean on `session_people`. That table keeps its meaning, because personal agents
are judged by it, and it leaves people out on purpose: who wrote a hook, and who answered a personal agent.

- Every function that writes `session_people` takes the people for notes as a second, required argument, so a caller that
  forgets does not compile. The gateway's own words say `nobody`, in as many words.
- A chat with no rows is "not recorded". It is never read as nobody.
- When the gateway quotes a Todo, as hooks and the wake for settled children do, that Todo's writers are added, whether or not
  the chat is linked to it.
- When a chat lets go of a Todo, or its Todo moves to another project, the writers it had are copied into its list first.
- The remote connector's one chat lasts for life, so whoever a reply adds to it counts for an hour, as its marks do.
- Who is behind a chat is written before the words reach it, or in the same write, as its marks are. A card counts as words:
  the one in the chat named as a delegation's parent takes the caller and the Todo's writers, and an answered question's card
  takes the answerer into the asking chat, wherever the answer itself is delivered.
- A person's own agent: its person is behind every chat it has, whoever started it.
- What the board walk writes about a Todo, as a comment or in a Dispatcher's brief, sums up that Todo's words, so it takes the
  Todo's writers too.

*A person in the app.* The events of a hook, and of a move of a Todo, call a signed-in owner "the operator", whichever owner it
was. So it is `@operator` only while there is at most one enabled owner account, and `unrecorded` once there are more. Where the
event carries an account (a board member, or `user:<id>` as the writer), that account is used. A change made in an owner's
Google account is judged the same way. Keeping the account on the event would lift this.

A calendar run and a repeating Todo stand for whoever caused them (`calendar/causes.ts`), and are looked up as that. A run nobody
caused counts its own chat's people. A repeating Todo whose setter was not kept is `unrecorded`.

*An actor that names no chat and no person* is `nobody` only if it is one of the gateway's own, listed in `chat-people.ts`: any
other is `unrecorded`, so one nobody thought of closes a note and does not open it. A new Todo's actor is its source (a job, a
connector, a delegation), so the Todo's writers are looked up, and it is `unrecorded` where the Todo is not known. The same way
round for why a start did not happen: it is the gateway's own words only where the code says so.

*Instructions in files* are judged by who can write them. A member can write none that a company agent's chat works from.

| File | Who can write it | Counts as |
| --- | --- | --- |
| `board-walk.md`, `CLAUDE.md` | somebody with a shell | nobody |
| `config.yaml`, a company agent's persona, a skill | an owner, or somebody with a shell; a chat is refused these routes | nobody |
| a calendar's rules (`calendar/<owner>.md`) | that calendar's person, and no chat | that person, behind the run (`@operator` for the operator's) |
| a note that goes into prompts (`context.alwaysInclude`, a department's `INSTRUCTIONS.md`) | an owner, somebody with a shell, **and a company agent with the note tools** (a chat scoped to a department cannot write `INSTRUCTIONS.md`) | nobody |
| the persona of a member's own agent | its member | that member, behind each of its chats |

The fourth row is a limit: an agent can write such a note and nobody is kept as its writer, so what a member led that agent to
write there is not counted. Cron jobs and hooks are not judged this way: their writers are kept (below).

*What a chat reads with its own tools* is not counted (`walk_todo`, a Todo, an attachment, a search, another chat). The walk's
own chat is nobody's for this reason: its first message quotes no Todo.

*Writers of text* are kept with a fingerprint of the text: Todos, comments, projects, repeating Todos, cron jobs and hooks.

- On each write, the text as it was is compared with the last fingerprint. If it does not match, or there is none, "not
  recorded" is added first. So an edit never hides an unknown writer.
- A writer is recorded only if the text changed. Switching a job off and on records nobody.
- The gateway reloads `cron/jobs.json` whenever it changes on disk (`G/gateway/watcher.ts:136`), so a name kept in that file
  would prove nothing.
- A Todo the gateway makes takes the writers its source has now. Without that, a job the operator took on would be refused, because
  each run works on a new Todo.

### P8. Chats that read a note are marked by note

A second table beside the board marks, written and read by the same module. `inheritMarks`, `copyMarks` and `markDelivery` hand a
note on, but they are not the only way a chat's words travel: the second table below has where else notes are asked or
handed on. A note mark always
counts, whatever happens to boards. A deleted note leaves a row with who could read it and nothing else, so the chat stays
closed to everyone but them.

**What reads marks today does nothing while no board is private.** Every such shortcut was read, and falls in one of two
groups:

| Must also ask about note marks | About Todos or boards only, so stays |
| --- | --- |
| `G/calendar/privacy/readable.ts:249` | `G/calendar/privacy/readable.ts:275`, `:315` |
| `G/calendar/privacy/session-access.ts:24`, `:57` | `G/calendar/privacy/calendar-replies.ts:22` |
| `G/calendar/privacy/feed.ts:57`, live frames | `G/gateway/private-todo-gate.ts:83` |
| `G/gateway/private-mark-recorder.ts:140`, handing on | |
| `G/gateway/private-read-filter.ts:60` | |
| `G/calendar/recent-changes.ts:59`, `G/calendar/runs/routes.ts:234`, a run's words | |
| `G/calendar/privacy/calendar-replies.ts:88`, `:212`, a run's words | |
| `G/calendar/runs/routes.ts`, an earlier run's words left in a block's before-image | |
| `G/calendar/runs/earlier-words.ts`, handing an earlier run's words to a later run | `G/calendar/runs/earlier-words.ts`, which Todos a run was shown |

Where else a note is asked or handed on, where the words are:

| Path | What holds there |
| --- | --- |
| `G/accounts/member-chat-access.ts`, `member-chat-routes.ts` | a board member's own chats: open, write, stop, archive, live frames, Todo links and the list close with the note, their own chat included (FR-032) |
| `G/gateway/held/chats.ts` | a member's agent reads or is told of a chat only where it may read the note, and takes the mark; a chat it starts is marked before its first turn |
| `G/gateway/held/todos.ts` | names the chat as the writer of the start, so the chat that takes the task is marked as it is made |
| `G/gateway/todo-employee-session.ts` | a comment a chat wrote, or a task it delegated, marks the chat it wakes, answers or starts, in the write that claims the delivery or makes the chat |
| `G/gateway/api.ts`, `delegation-handoff.ts` | a chat spawned or delegated to is marked in the write that makes it, a live one before the brief is stored there, and the delegate before its manager's notice, which quotes the title, leaves. Every chat that gets a delegation's words takes the calling chat's marks: another chat named as parent too, whose card quotes the title |
| `G/gateway/todo-session-tags.ts` | a comment that tags a chat names the chat it was written from, so the tagged chat takes its marks. A delivery on a Todo cannot leave the writer unsaid |
| `G/decisions/service.ts` | an answer told to a chat other than the asker quotes the question: that chat takes the asker's marks, in the Todo owner's live chat or a new one |
| `G/gateway/private-mark-recorder.ts`, called from the three routes | a message, a file and a message for later are marked as the route takes the words, before they are stored or told of; a refused request marks nothing. Rewriting a queued message or a chat's name is the operator's alone |

Where a chat's words go into another chat, the mark is written before them or in the same write: before they are stored,
queued, shown in a live frame or given to a turn. If it can't be written they are not delivered.

`G/calendar/privacy/__tests__/chat-words-paths.ts` lists every place that gives out or feeds a chat and how it holds, for the
guard test and for the access test over every route (T070).

So the question moves into `Visibility` and `detect.ts`: `active` stays "is any board private", for the second group, and a
new question, `anyMarked`, is asked by the first. `feed.ts` loses its own copy of the shortcut.

Until T012 and T013, a chat reads a note only through the one person it acts for, with nobody else in its `session_people`
(`G/notes/human/access.ts`). A list or search leaves a marked chat out of an agent's unless the request names it, as for a
private board.

### P9. Text first, then the editor

Opening a note first draws its text from a normal request, with the reading view the app has. The editor takes its place
when it has loaded and is in step. That, and dropping the blocks we do not use, is how SC-005 is met; the proof of concept
took 6.0 s because it did neither.

### P10. Nothing ships half-open

There is one setting for Notes (FR-026), so there is no second switch to hide unfinished work behind. The work is merged into
this branch in stages and reaches `main` once, after the security review.

### P11. The screens

[contracts/screens.md](contracts/screens.md) has them. They replace the first proof of concept's bar, which showed the reader
their own name and a pair of tabs.

- The sidebar is the shared one (`W/routes/notes/notes-sidebar.tsx:49`), with one list in place of its two.
- Pictures of people and agents are the app's own (`W/components/ui/human-avatar.tsx:15`,
  `W/components/ui/employee-avatar.tsx:32`), so they look as they do in chats and on Todos.
- A note is a new kind of tab, `note:`, beside the twelve the app has (`W/components/shell/tabs/registry.ts:290`). Today every
  note shares the one Notes page tab (`W/components/shell/tabs/app-tabs.ts:63`), which stays for the overview. Its address does
  not change, so old links open the right tab.
- A human note's link is `/notes/people/<id>`, and `#<block>` after it goes to a block or a card. Today's links start `all`,
  `f` or `n` after `/notes/`, so none can be mistaken for it. It is read before the rule that puts `knowledge/` in front of a
  path (`W/routes/notes/notes-route.ts:40`).
- Dragging uses what chats and consoles use (`W/routes/chat/chat-session-dnd.ts:39`). The layout refuses most tabs dragged in from
  outside (`W/routes/chat/layout/tab-kind.ts:60`), so notes are added to those it takes.
- The preview rule for chats takes chats only (`W/routes/chat/layout/split-layout.ts:683`). Notes get the same rule beside it: a
  note takes the place of a previewed note, never of a chat.
- One function gives a note's icon, and every place that draws one asks it (FR-044).
- An agent note keeps today's editor behind **Edit Markdown**. Only its frame is new.

### P12. A custom app in a note is a block with a frame in it

Tried in the real app, with real custom apps from a sandbox gateway ([research.md](research.md), section 11).

**What exists**

| `path:line` | What it is | Used / rejected |
| --- | --- | --- |
| `W/apps/frame/create-frame.ts:5` | makes the sandboxed frame an installed app runs an app in | **reused**, in a browser too |
| `W/apps/frame/broker.ts:229` | the only way out of that frame, for one app id | **reused**; two messages are added |
| `W/apps/app-view.tsx:100` | draws an app in the page itself in a browser | **rejected** for a note (FR-046) |
| `packages/shell/src-tauri/src/app_frame.rs:20` | the policy the shell serves the frame's page with | **pattern**: the gateway serves one like it |
| `packages/web/vite.app-frame.config.ts:25` | builds the frame's page for the shell only | its output also ships with the web build |
| `W/routes/chat/layout/use-split-grid-add.ts:50` | which drags the panes take | leaves an app over an open note to the note, as it leaves a chat over the composer |
| `G/gateway/server.ts:222` | serves the web build's files | gains the policy for that one page |
| the editor's embed blocks | blocks that hold a web page | **rejected**: each holds an address |

**The block.** Its flavour is `affine:embed-app`. The editor's page card takes any content block and its canvas takes
`affine:embed-*`, so neither list is changed and nothing in the editor is patched.

| Property | What it holds |
| --- | --- |
| `app` | the app's id, by the rule the apps have: 2 to 39 small letters, digits and hyphens, the first a letter or a digit |
| `path` | `/`, or names of letters, digits, `.`, `_`, `~` and `-` parted by `/`. No name starts with a dot. 200 characters at most. No `?`, `#` or `%` |
| `part` | `page` or `panel` |
| `width`, `height` | on the page, in pixels. A width of 0 is as wide as the note |
| `xywh`, `index` and `lockedBySelf` | on the canvas, as for any block there. On the page `xywh` is `[0,0,0,0]`, as a picture's is: a size there is how the repair tells a block of the canvas |

One module in `packages/gateway-events` says what a plain app, path and part are, and reads and writes the Markdown line.
The gateway's check, the converter and the page all ask it, so they cannot come to differ.

**What each part of the gateway needs**

| Part | What changes |
| --- | --- |
| The check (`live-check.ts`) | `prop:app`, `prop:path` and `prop:part` hold only what the module allows, whatever block they are in, and an app block's `width` and `height` are finite numbers from 0 to 10,000. The block is judged whole, as it stands after the update, whenever its flavour or any of these five is written, because its flavour and its size can come in two updates. An update that leaves it otherwise is refused, as for a bad id. A stored note is not: one that holds such a block still opens. With a bad app, path or part the block is drawn as "can't be shown", and a bad size is brought within the limits ("Size", below). A block with no path is at `/`, and one with no part is the page, everywhere they are read |
| The converter (`markdown/`) | one more kind of block, and one more kind of line in the canvas block. A block whose app, path or part is not plain is left out of the text and kept in the note, as a kind it does not know is |
| The change recorder, undo, versions, restore, copy | nothing. They go by blocks and properties, not by kinds. Undo of a removal, a move and a new size is exact in tests |
| The repair | nothing, as long as an app on the page is stored with `xywh` `[0,0,0,0]`. With a size there, one that was cut off would be put back on the canvas |
| The helper | its `markdown` read, which gives the text for the first draw, gives the sizes of the apps with it. Only the helper opens a note |
| The first draw (`routes.ts`) | the note's text comes with the size of each app on the page, in the order of their `app` blocks, since Markdown leaves it out. Both come from one read, so they cannot be of two states of the note. Apps straight on the canvas are not among them, as the first draw shows the page |
| Search | nothing is added to the words. A note counts as having a canvas if an app stands straight on it |
| Tables and routes | one of each, for who pressed Start ("Starting", below) |
| The access rules | nothing. A custom app still reaches no note (FR-031) |

**The frame, in a browser.** The gateway serves one page, `app-frame.html`, with a policy like the shell's:

| What | The rule |
| --- | --- |
| Which page | the policy goes with the file that is served, however its address is written, upper and lower case included |
| Who may have it | anybody, as for the rest of the web build: it holds nothing of the instance |
| Its origin | none of its own, in a frame or in a tab |
| Scripts | `/app-frame.js`, and `blob:` for the app's own code |
| Styles and fonts | `/assets/`, and styles in the page |
| Pictures and media | `data:` and `blob:`. The app's own files reach it as `blob:` |
| Network, frames, forms | no requests, sockets, frames or forms. WebRTC is the exception, as `docs/internals/app-frames.md` says of phones: no browser's policy covers it |
| Where else it may go | nowhere: the page it stands in may frame `/app-frame.html` and nothing else |
| Who may frame it | this gateway's own pages, by the address the reader reached it at (`accounts/origin.ts`) |
| In a tab of its own | it is empty, and runs nothing |
| Whose orders it takes | the top page's, once, and only where it stands directly in that page or in its holder |
| In a page that has an origin | its script does nothing |

**The holder.** In a browser the app's frame stands in an empty frame of the dashboard's own, a `srcdoc` whose policy is
`default-src 'none'`, its own styles, and `frame-src` with the address of `/app-frame.html`. The dashboard makes the app's
frame inside it. Tried by itself in Chromium, Firefox and WebKit: the app runs, and no request leaves for another site. The
rule is on the holder and not on the dashboard's page, because an app in a tab of its own runs in that page and may show
other sites there. The dashboard has the focus on the holder, and the app's frame inside it says what the person does
(`person.ts`). A page is given the app, and anything of the reader's, only if it is the one the dashboard put there.

The policy names the gateway by that address, for `http` and `https`, because `'self'` is nothing to a
sandboxed page in WebKit. An address that is not plain is left out, and then nothing may frame the page. The fonts are served
so that a page with no origin may load them. In a tab of its own an app in a browser runs in the page, as today. That is not
changed here.

FR-046 holds for every frame, whichever app shows it: it gets no referrer, the dashboard's styles but none of the notes
editor's, and no event about people's notes. Of the attributes of the dashboard's `<html>` it gets `lang`, `dir`, `class`,
`style` and `data-theme`, and no others.

What is different for a frame in a note:

- A link to the app's own pages moves that view, for that reader, and is not stored. **Always open here** in the menu
  stores it, and is there only where the address is one a block may hold. The path an app is given has no query, as in a tab.
- Any address is worked out in full first, as the dashboard's router would, and what comes of it is what is judged and
  opened. Another page of the dashboard opens only for somebody who is using the app just then. Another app's page does not
  open from a note: a notice says to open that app from the sidebar.
- A web link opens in a new browser tab that is told nothing of this one (`noopener`, `noreferrer`). The note stays.
- What an app says to its reader about downloads and links names the note, and not "the installed app".
- A press in the app is not passed on to the editor.
- A frame shows the app's own page, and never another site's. It is hidden when that page goes or the frame
  loads again, and taken down with a notice if the page is not ready within 2 seconds. A frame the editor moves loads
  everything again, and has as long as a new one. It is no longer in use until it is pressed in again. In Firefox the browser's own notice can stand in the box until the app is opened again.
- A frame that is not ready 10 seconds after it was made or moved is taken down, and the box says the app could not load,
  with Start. Where the dashboard is open at an IPv6 address, or at a name with an underscore, no browser shows the
  frame: the box says so at once.

**Which view.** The page, or the panel for an app that has only that. Somebody who can edit the note can switch in the
menu. No third export is made for small sizes: the frame is the app's whole window, so ordinary responsive styles and
`100%` go by the size of the block. Light, dark and the accent colour already reach a frame and follow a change. An app
asks for nothing new to be put in a note. What does not work in a frame does not work there either: `fetch` other than
its own server functions, pictures from other sites, downloads, IndexedDB, cookies and the rest of the list in
`docs/apps.md`, "In the Linux and phone apps".

**Starting** (FR-048, FR-051). An app at `/` starts when it comes near the screen. At any other path the box says where it
would open, and has Start. The gateway keeps the press for that person, note, app and exact path (`human_note_app_starts`,
[data-model.md](data-model.md)), so it holds on their other devices and nothing of the note is in the browser (FR-032).

- `PUT /api/human-notes/:id/app-starts` keeps one, for the caller alone and from a person alone. The note's details tell the
  caller their own, so the page knows before it draws the box. Nobody is told of anybody else's, the owner included.
- **Always open here** keeps the press first and then changes the block. Nothing else counts as one: not a paste, an undo, a
  restore or a save by an agent.
- It is asked again for another app or path, in a copy of the note, and after the note was deleted or the person lost it,
  even if they have it back: a press counts only if it is later than when they last came to have the note
  ([data-model.md](data-model.md)).
- If the press cannot be kept, the app starts all the same, and is asked about the next time.

- One small module counts for the whole window. It gives a place first to the app in use, then to those on screen that
  run, then to those that come on screen.
- An app that is scrolled away runs on while there is room, so that scrolling past does not restart it.
- With no place left, the box has Start, which takes the place of the app that has been on screen longest.

**Using it**

- *On the page* a press in the app goes to the app, straight after typing in the note too. Its bar, and the handle the
  editor has for every block, are the note's.
- *The keyboard stays in the note's words* until the reader presses in an app or goes in with Enter, wherever the pointer
  rests. A Tab the editor uses, to indent a line or go to the next cell, is the note's and never counts. One it leaves to
  the browser goes into an app as into any control. A focus an app takes is handed back at once, to the words or to the
  other app that had it, and one that goes on taking it is stopped. This is the rule of the installed apps' frames (`docs/internals/app-frames.md`, "Who has the
  keyboard"), and a note uses the same code.
- *On the canvas* the first press selects the block, to move and resize, and the next one uses the app, as for a card.
  While it is in use it stands in front of everything on the canvas. If somebody else, or an agent, moves, resizes or changes
  the block, or puts anything over it, it is no longer in use and needs a press again. A change to the block ends its use on
  the page too. Its bar and its name always show. An app in a card is used as on the page once the card is being written in, and
  the same ends its use when it happens to the card. Where the note can only be read there is nothing to select, so one press uses an app.
- *By keyboard*, Enter on the selected block goes into the app, to where the focus was in it before. **Escape** comes out
  if the app did not use the key itself, and pressing it twice within a second always does: the frame's own script hears
  it before the app can. The block is then selected, and the note's keys work.
- *Scrolling* over an app scrolls the app, and the note once the app is at its end, as browsers do for any frame. On the
  canvas the wheel is the canvas's until the app is in use.
- *On a phone* the page works the same, with two apps at once. On the canvas, which is only for viewing there, an app is a
  box with its name that opens the app's own tab, in a card too.

**Size.** At least 240 by 160, so that its bar and some of the app always show, and at most 2,400 each way. Dragged to the
edge of the note, the width is kept as 0, so it is as wide as the note on any screen. It is never drawn wider than the
note, and a size outside these limits is brought within them as it is drawn, whatever the note says. A new one is as wide as
the note and 360 high on the page, and 480 by 360 on the canvas. The menu, for somebody who cannot drag, has on the page
Small (320 by 240), Medium (480 by 360) and Large (as wide as the note, by 560). On the canvas it has Small and Medium as
well, and Large is 960 by 640, as there is no edge of the note to reach. Its handles resize it, and the arrow keys move it.

**Where a drag goes.** Over an open note that the person can edit, an app lands in the note. Within 48 pixels of the left,
right or lower edge of the note it opens beside it, and over the tabs it opens a tab, as today. On the canvas it stands where it is let go, over a card as well,
and is never put in one. An app on the page can be
dragged by its handle out onto the canvas, as a paragraph can, and back. It keeps its app, path, view and size.

**The editor does not know apps.** It makes room for one and says which, through an interface the note's screen fills
(`NoteApps`: which apps there are, and "show this one here"). So the editor's code holds nothing of the apps, and the
app's frame is drawn by the same components as everywhere else.

**Installed apps.** On Linux and phones the shell's own frame page is used. The Mac and Windows apps cannot run custom
apps, so there the box offers to open the app in a browser.

## Risks

| Risk | What we do |
| --- | --- |
| A route or feed forgets to ask about notes, and shows one | The access test goes over every route and socket that exists. A new one fails it until somebody says what it shows |
| A way of starting a chat forgets who wrote its instructions | The argument is required, so it does not compile. A chat with no rows counts as "not recorded", which is somebody else |
| The editor is not maintained on npm | It is pinned, patchable, and MIT; building from source stays possible |
| The editor holds code copied from others without credit | What ships was read and replaced or credited ([research.md](research.md)). A read cannot prove there is no more. The version changes only after the same audit is done again |
| Undo of whole blocks is not proven | First task of the live document. If it fails, undo restores a version of the block instead, and the spec says so |
| Typing on phones and in the desktop app on Linux | Tried on real ones in the first web stage, not at the end |
| A frame restarts when its block is moved on the page, as browsers reload a frame that is taken out and put back | Said in the help. A way to move one without that is in new browsers only, and can be taken up later |
| Styles of the editor reach the app's bar, which stands inside it, by a shared class name | The bar's own class names, held by a browser test of its looks |
| `registry.db` grows | Old versions are compressed and dropped after 90 days. Pictures are files. Measured on a year of made-up notes |

## What the operator will notice

- **Existing Todos, cron jobs and hooks.** Nobody recorded who wrote them. Once the operator's account is confirmed, agents
  on them cannot reach the operator's notes until the operator takes them on: jobs and hooks from one list, a Todo from its
  own page. New ones that only the operator writes need nothing.
- **Chats from before the upgrade** have no list either, so once the operator is confirmed they reach no notes. A new chat
  does.
- **An agent that reads a note closes its chat** to other owners. That is the rule private boards have.

## Project Structure

```text
specs/025-notes-canvas/
├── spec.md, plan.md, research.md, data-model.md, quickstart.md, tasks.md
└── contracts/agent-notes.md, gateway.md, notes-skill.md, screens.md

packages/hundredfold/src/notes/human/   # new: everything for human notes
├── schema.ts      # tables
├── access.ts      # P7, the only judge
├── authors.ts     # who wrote a Todo, a cron prompt, a hook prompt
├── live*.ts       # the gateway's side of an open note: its queue, writing, what waits, the time budget
├── helper-*.ts    # the helper process: the documents, and how the gateway speaks to it
├── changes.ts     # P5: record, undo, versions
├── markdown/      # to Markdown, from Markdown, merge, canvas block
├── socket.ts      # the live connection
├── routes.ts      # the app's routes
├── files.ts       # pictures and files
└── search.ts      # index and query

packages/web/src/routes/notes/human/    # new: page, canvas, history, share, who is here
packages/web/src/routes/notes/          # the sidebar's one list, the filter, the overview, an agent note's frame, a note's tab
packages/web/src/lib/notes-editor/      # new: the editor, its CSS, our theme module; loaded on demand
```

**Structure Decision**: new code sits in its own folders beside the agent notes' code, which stays as it is. The privacy
changes go into the existing modules in `G/calendar/privacy/`, because those are the only places every caller passes.
