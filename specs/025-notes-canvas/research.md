# Research: Notes as live pages with a canvas

Sections 1 to 4 were checked on 2026-12-30 against `main` at e146adfb8. Section 5 was added while planning.

## 1. What exists

| `path:line` | What it is |
| --- | --- |
| `packages/web/src/routes/notes/note-editor.tsx:332` | The editor: a plain text box over Markdown |
| `packages/web/src/routes/notes/note-editor.tsx:94`, `:365` | The conflict, and its "Reload" / "Overwrite" choice |
| `packages/hundredfold/src/notes/store.ts:373`, `:460`, `:573` | List, create and update. One file per note, whole-body writes, a SHA-256 revision |
| `packages/hundredfold/src/notes/store.ts:617`, `:681`, `:730` | Agents' knowledge search and read, over the files in `knowledge/` and `docs/` |
| `packages/hundredfold/src/gateway/api.ts:2184`, `:2192`, `:2203`, `:2222` | The notes routes |
| `packages/hundredfold/src/mcp/note-tools.ts` | The agents' four tools. `update_note` takes the revision it read, and a body or an append |
| `packages/hundredfold/src/mcp/server.ts:128` | The tools ship only when Notes is on |
| `packages/hundredfold/src/mcp/__tests__/tool-manifest-budget.test.ts:11`, `:390` | The tool text budget: 4960, with the largest form at 4959 |
| `packages/hundredfold/src/gateway/department-scope/knowledge-routes.ts:129` | A closed department's own notes |
| `packages/hundredfold/src/gateway/watcher.ts:97` | Department instructions are read from `knowledge/` and watched |
| `packages/hundredfold/src/apps/host/notes.ts:32` | Custom apps list, read and create notes |
| `packages/hundredfold/src/accounts/member-calendar-routes.ts:234` | Members do not get Notes |
| `packages/hundredfold/src/calendar/privacy/readable.ts:25` | Who is reading: a person, a chat through the person it acts for, or nobody |
| `packages/hundredfold/src/calendar/privacy/detect.ts:130` | Which private boards a chat has read from. By board only: a note has no such mark yet |
| `packages/hundredfold/src/calendar/privacy/session-access.ts:34` | A chat is closed to people who cannot read what it carries |
| `docs/internals/private-boards.md` | The rules private boards enforce, and those they cannot |
| `packages/web/src/hooks/use-query-invalidation.ts:229` | An agent's change arrives as a refetch |
| `packages/hundredfold/src/voice/runtime.ts:157` | A second WebSocket server beside the gateway's own: the pattern for a live connection |
| `packages/hundredfold/scripts/third-party-notices.mjs:30` | Notices are generated, and a licence that is not on the permissive list fails the run |
| `packages/web/src/routes/todos/task-page/live-body-editor.tsx:2` | A TipTap editor already used for Todo bodies. Page only: no canvas |

**The main finding.** `knowledge/*.md` is not only the Notes page's storage. Agents' search, department instructions, custom
apps, backups, git, and any agent with a shell all read or write those files directly. Dropping the files breaks every one
of them; ignoring them loses their edits. The operator's answer settles it: those files are the agents' notes and stay.

**Changed on 2026-12-30.** Two changes the plan has to follow:

- https://github.com/hundredfoldhq/hundredfold/pull/1190 is merged. It moved the note list into the shared sidebar and turned
  Notes on by default. Human notes need a place in that sidebar (section 6), and reach every instance whose config does not say
  `notesEnabled: false`. Setup used to write that line, so many older instances stay off although nobody chose it.
- https://github.com/hundredfoldhq/hundredfold/pull/1141 and the changes after it add memory stores: short facts that agents
  save and recall. They are neither agent notes nor human notes. https://github.com/hundredfoldhq/hundredfold/pull/1187 stops a
  chat that has read a private board from saving memories elsewhere. It goes by board, so notes need the same rule (FR-032).

## 2. AFFiNE's licences

`toeverything/AFFiNE` at `216fe12f2701`. An engineering reading, not legal advice.

| Part | Licence | Use |
| --- | --- | --- |
| `blocksuite/framework/*`, `blocksuite/affine/*` (70 packages: the editor and canvas) | MIT, declared in each package | Copy, with notice |
| `packages/common/*` except `native`, `packages/frontend/*` | MIT by the root licence | May copy; little is useful here |
| `packages/frontend/native` | MIT, but links to the commercial `common/native` | Do not use |
| `packages/backend/server`, `packages/backend/native`, `packages/common/native` | AFFiNE Enterprise Edition: production use needs a paid subscription, copying and distributing are forbidden | Never copy, adapt or read as a guide |
| `blocksuite/docs`, `blocksuite/docs-site` | Declared MPL-2.0 | Do not copy |

- **Take it from the AFFiNE repository only.** The separate `toeverything/blocksuite` repository, and the npm releases up to
  0.19.5, are MPL-2.0. The MIT npm releases run from 0.20.0 (March 2025) to 0.22.4 (July 2025) and then stop; the repository
  is at 0.27.5.
- **Code inside it from others**, whose notices must be kept: perfect-freehand, rough, points-on-curve, points-on-path and
  path-data-parser (MIT), and a Lit helper (BSD-3-Clause).
- **`@toeverything/theme` is MPL-2.0**, and declares no licence in its `package.json`. Our notices script would fail on it.
  Hundredfold ships its web build to npm, so this needs a decision in the plan: allow it unmodified with its notice, or
  replace it with our own colours. The plan replaces it (P2). `dompurify` is a choice of MPL-2.0 or Apache-2.0: take Apache-2.0.
- **Defaults that call out**: fonts from `cdn.affine.pro`, and pictures through an image proxy
  (`blocksuite/affine/shared/src/consts/index.ts:75`). Both must be replaced.
- **Code vendored inside packages.** Also seen: `stable-hash`, `figma-squircle`, a `gfm.ts` by Titus Wormer, and ports from
  floating-ui, estree-walker and jQuery. Our notices script reads each package's own licence file, so it misses these. Auditing
  the pinned commit file by file is a task in the plan.
- **Other hosts in the source**: `fonts.cdnfonts.com`, `api.github.com`, Loom, YouTube, Miro and Spotify. All are removed or
  replaced. Each font needs its own licence check.
- **The commercial licence calls its client-side parts MPL-2.0.** It covers the commercial directories only, so that does not
  reach `blocksuite/`.
- AFFiNE's name and logo are not covered by the MIT licence.

## 3. Proof of concept

Throwaway code, not in this repository: AFFiNE's MIT editor (npm 0.22.4) drawn inside this app's real Notes page in a
sandbox instance, with a live-document service of under 100 lines written from scratch on Yjs (MIT).

| Check | Result |
| --- | --- |
| Today: an agent saves while the operator's own save is on its way (delayed 1.5 s to catch the moment) | "Changed elsewhere": Reload or Overwrite |
| New: the agent uses the same read and update requests on a live note, the operator is typing | Both kept, two browsers identical |
| 40 rounds of typing while the agent edits, 10 of them in the same paragraph | Nothing lost. Save to visible: median about 100 ms, worst 180 ms, one machine |
| A line added to the file from a shell | Appeared in the open note |
| Today's knowledge search, right after typing | Found the new words |
| Canvas cards and arrows added from outside the page | Appeared live. Not in the Markdown copy |

The proof of concept kept a live document and a Markdown file in step, which was the plan at the time. The spec no longer
does that. The live editing and merging results still apply to human notes; the shell and file rows no longer matter.

**What went wrong first, and is now a requirement**

- The first version lost words when both edited one paragraph: it compared the agent's text with the current text instead of
  the text the agent had read. FR-007 and SC-003 come from this.
- It could also write its Markdown copy over an agent's save made a moment earlier. With no second file (FR-012) this cannot
  happen: agents' writes to a human note go through the live document in the gateway.
- The editor's styles are not contained. Bare rules for `input` and `.truncate` changed the folder list and the search box
  (FR-023).
- The editor is about 2.0 MB compressed, before trimming. Opening a note took 6.0 s to first content against 2.1 s today,
  measured once on a busy machine (FR-022, SC-005).

**Not tested**: lost connections, large notes, phones, the desktop and mobile apps, screen readers, Windows, history,
department limits, a real language model. The agent was a script, and its name was supplied by the test.

## 4. Decisions

- **D1. AFFiNE's editor and canvas.** Asked for, MIT, and the only candidate where page and canvas are one document. tldraw
  is not open source; Excalidraw is canvas only; TipTap is page only. The cost is a large dependency with a look of its own.
- **D2. Taken from npm at 0.22.4.** *Settled in the plan (P1, section 5).* The first idea was to build it outside this
  repository from a pinned AFFiNE commit, because npm's copy is 18 months old. The parts we use have changed too little
  since for that to pay.
- **D3. Our own live-document service, inside the gateway.** Yjs has no native parts, so it runs wherever the gateway does.
- **D4. Agents keep their four tools, for both kinds of note.** For a human note the gateway makes Markdown to read, works out
  what an agent changed from the text it read, and merges that. This is rung 1 of the Footprint Ladder. The tool text has one
  token to spare, so none is added: agents learn the rest from replies (P6).
- **D5. Two kinds of note, not one note in two formats.** *The operator's decision.* Agent notes stay files in `knowledge/`.
  A human note is a live document with no Markdown file beside it.
  - *Gained*: no bulk move, no keeping two copies in step, and nothing that reads `knowledge/` changes.
  - *Given up*: an agent with only a shell cannot search human notes. It has to use the note tools or knowledge search.
  - *Rejected*: a Markdown copy of each human note in `knowledge/`. It would look like an agent note, and shell edits to it
    would have to be merged back.
- **D6. Exact-word search first.** It works on files today. Human notes, canvas text included, have to be added to it.

- **D7. Private notes use the private-board rules.** *The operator's decision to have sharing; the rules are ours.* The gateway
  already knows whom a chat acts for, and closes a chat that has read something private. Notes reuse both.
  - *New work*: today's marks are kept by board (`packages/hundredfold/src/calendar/privacy/marks.ts:25`), and stop counting when
    the board's private row goes. A note needs a mark of its own, in the same module, that outlives the note. Board members' app
    and their agents' closed tool list have no Notes today.
  - *Consequence*: cron jobs, hooks and the board walk act for nobody, and a dispatched Todo acts for its person on that board
    only (`packages/hundredfold/src/calendar/privacy/requesters.ts:65`). So acting for a person is not
    enough. The operator chose to open their notes to all the company's agents, and FR-034 does that by note.
  - *What that gives up*: an agent can repeat a note of the operator's in a comment, or be misled by a page it reads. Nothing
    checks.
  - *What stays strict*: nobody else can instruct an agent to read an open note. Today's record of who is behind a chat
    (`session_people`) is not enough for that. It has who started or woke a chat, not who wrote its instructions. Cron jobs
    (`packages/hundredfold/src/cron/scheduler.ts:143`), hooks (`packages/hundredfold/src/calendar/hooks/actions.ts:36`,
    `packages/hundredfold/src/board-hooks/actions.ts:23`), scheduler runs (`packages/hundredfold/src/calendar/runs/session.ts:67`)
    and restarted Todos (`packages/hundredfold/src/gateway/todo-redispatch.ts:23`) all start with nobody recorded, and a cron job
    does not keep its author. FR-031 adds those.
  - *Rejected*: opening a note by linking it in a Todo. Narrower, but the operator preferred no extra step.
  - *Cost*: this is the largest addition to the first release, and the one a mistake in leaks somebody's notes. It needs a
    security review of its own.

**Principle II.** This reaches rung 3: agents and the operator stop resolving conflicts by hand. It does not start work by
itself, and does not need to.

## 5. Found while planning

**The npm release against AFFiNE's source.** `@blocksuite/*` 0.22.4 (July 2025) compared with `216fe12f2701` (December 2026),
tests left out. Lines are those added and removed.

| Package | Changed lines | Its size |
| --- | --- | --- |
| Document store | 134 | 8,342 |
| Block model | 197 | 6,349 |
| Rich text | 42 | 997 |
| Page and canvas root | 259 | 6,382 |
| Connectors | 174 | 4,614 |
| Paragraph | 530 | 2,806 |
| Shared code | 1,639 | 15,625 |
| Drawing surface | 1,605 | 7,872 |
| View framework | 3,206 | 19,356 |

What those changes fix was not read. Reading them for security fixes is a task.

**Licences of what would ship.** Our own notices script, run over the editor and the Markdown and live-document packages: 362
packages, all on the permissive list but two. `pako` is "MIT AND Zlib". `@toeverything/theme` declares nothing in its
`package.json`, and its repository says MPL-2.0. AFFiNE patches `yjs` to use longer client ids; we do not need the patch.

**Deleted text.** A Yjs document with `gc` on, sent whole, held none of the text, properties or blocks deleted from it. The
stored changes did, so they must never be sent. With `gc` off the deleted text was in the document too, so the check can
fail.

**Undoing one change.** A change was recorded as ranges put in and pieces taken out, written to JSON, and undone after
somebody else had typed in the same paragraph, before and after it arrived. 2,000 random rounds: the change was gone, the
taken-out text was back in place, and every character the other person typed was there. Text in one block only.

**Size.** The proof of concept's 2.0 MB was one file with every block, database and diagram. Code highlighting is in some 300
files of its own, loaded one language at a time. The service worker downloads named files only
(`packages/web/vite.config.ts:157`), so none of this reaches the app's start.

## 6. The screens, tried

Throwaway code in the real app at `9dd89364e`, and for tabs at `f993af87d`, with 17 made-up notes. Which kind a note is, who owns it and who it is shared
with came from the sample data. Two browsers and the scripted agent were live. Undo, Share and most of the menu did nothing.

**What was wrong**

- *Today's sidebar* has two lists, each scrolling by itself: folders on top, then notes. Ten folders push the notes down to
  half the height. A person's notes and `departments/` sit side by side.
- *The first proof of concept's bar* gave the reader their own name, every other name in full, and a pair of tabs.

**Three sidebars**

| | Good at | Poor at |
| --- | --- | --- |
| **A. Shelves**: one list. Mine, shared, then agents' folded; folders open in place | Finding a note where you put it. Agents' notes are near, and out of the way | What changed last is not at the top; the overview has that |
| **B. Latest first**: no folders, all kinds by when they changed | Picking up where you left off | Agents write often, so their notes bury a person's |
| **C. Two rooms**: a switch between people's notes and agents' | Never mixing them | An agent's note is a switch away, and search covers one room or has to say why not |

- **D8. A, with the filter.** *The operator's decision.* One place for everything, and each kind by itself.

**A tab for each note**

- **D9. A new kind of tab, not several Notes pages.** The app's tabs already preview, pin, split, restore and drag. A note gets
  all of it by being one more kind. About 65 lines changed in the shared tab code.
- Driven with a real mouse: a click opened a preview and the next click replaced it; a double-click kept it; a note dragged to
  the row of tabs and one dragged to a pane's edge opened there; one opened beside a chat; the same tabs came back after a
  reload.
- Before this, every note was drawn in one tab with the Notes icon, so the tab never matched the row in the sidebar.
- In a narrow pane the editor adds its own side margin, and the text no longer lines up with the title. Its margin is turned
  off (P3).
- Not wired: typing in a note keeps its tab.

**Markdown in, rich note out**

- A note made with the agents' own create request, holding a table, tasks, a quote and a `canvas` block, opened as a real
  table, tasks that tick, and two cards with arrows.
- A second note with every common kind of Markdown was converted, edited in the page, and turned back into Markdown. No word
  was lost. Two things came back differently: the blank line between two lists next to each other, and `js`, which became
  `javascript`. So the text an agent sent cannot stand for the note's revision; the text it is given can.
- The first attempt also left the `canvas` block on the page as code. The block has to be taken out before the page is
  compared or merged, and that is a test in T041.

**Not tried**: phones, a name that is too long, more than three people, HTML, footnotes, maths, pictures, labels on arrows.

## 7. The editor in the web build

Built and measured on the branch that added it (T002, T003).

**Size**, gzip at level 6:

| | Raw | Gzip |
| --- | --- | --- |
| Downloaded to open the editor | 4.56 MB | 1.27 MB |
| Of that, the editor's one main file and its styles | 4.43 MB | 1.22 MB |
| Fetched only when used: code languages, PDF export and copy-as-picture | 2.94 MB | 0.49 MB |
| `packages/web/out` without the editor | 11.0 MB | 4.7 MB |
| `packages/web/out` with it | 18.5 MB | 6.5 MB |

The published package grows by the last two rows' difference, 7.5 MB unpacked. It was 12.6 MB while the editor brought
every language and theme of its highlighter: `shiki` now resolves to a module of ours (`shiki.ts`) with the languages
the app highlights elsewhere, and the two themes the code block uses. A block in another language is plain text and
keeps its name. Databases, data views and PDF export are not registered, but the editor's own imports still bring their
code.

**Start-up download** (FR-022, SC-005), the build before the editor against the build with it:

| | Before | After |
| --- | --- | --- |
| Service worker list | 18 entries | the same 18 |
| Preloaded by `index.html` | the same files | |
| Main script | 244,944 bytes (82,315 gzip) | 244,996 bytes (82,345 gzip) |
| Stylesheet, vendor scripts, fonts, icons, manifest | | the same size, byte for byte |

The 52 bytes are one more file name in the bundler's table of files to fetch for a lazy screen: code highlighting that
the app and the editor share now has a file of its own. No code was added to the start.

`pnpm --filter @hundredfold/web perf:budget`, which CI runs on every build, holds this: it compares the names of the
files fetched at start with the list in `perf-budgets.json`, taken from the build before the editor, and fails if one
of them holds editor code or style.

Getting there took three things in `vite.config.ts`: the editor is told to the bundler as loading after the app, so
that what both use stays in the app's files; its files that would be called `index-*`, which the service worker
downloads, are named `editor-index-*`; and three small lodash packages it brings no longer pull a `global` shim into the
React file.

**What it needed besides**

- `@toeverything/theme` is overridden to a module of ours (`packages/web/src/lib/notes-editor/theme`). A test reads the
  installed editor's sources and fails on a name the module does not define. The canvas stores plain colours, so it
  gets hex values that mirror the app's tokens; the stylesheet names the tokens themselves.
- `engine-strict` is off: `@blocksuite/icons` declares `node <23` in every release, and pnpm checks that before any
  hook can change it. It is the only package this adds whose range excludes Node 24. pnpm 10.6.4 only warns about the
  root's own `engines` when it is not strict, so a `preinstall` script stops an install under another Node.
- The packages are TypeScript source. Their files are compiled with class fields assigned as they expect, and
  `pnpm typecheck` drops the errors tsc reports inside them, keeping every error reported anywhere else.
- Parts that are left out are still named by parts that are in: formats for maths, references, footnotes and mentions,
  the canvas text tool's shortcut, and toolbar actions for groups, linked documents, databases and link cards. Each has a
  stand-in or an override in `left-out.ts`.
- Some are offered whether or not they are registered, and are taken off there too: the card tool's link card (on its
  button and in its menu, both inside shadow roots), the slash menu's `PDF` entry, a file card's embedded view and the
  picture's turn into a file card, a frame's "Insert into Page", and the loose text offered at the end of a dragged
  arrow. No file is shown embedded, whatever a note says of it. The browser test lists what these menus and toolbars
  offer, so a new entry fails it.
- A group could still be made by a key, and by locking two things at once. The canvas is now given a create service
  that refuses a group, so each thing is locked by itself.
- A web address pasted on a canvas would become a link card, and so nothing was pasted. It becomes a card holding the
  address as a link (`pasted-address.ts`).
- The editor only logs much of what goes wrong inside it, so the browser test fails on console errors too.
- Pasting HTML or Markdown that names a web picture made the editor fetch it at once, first through an image proxy run by
  the editor's authors. It now fetches nothing from another site, and the picture is left out until T031 adds loading
  on a click. The package's image proxy and link preview service are not used either, and a note that already holds a
  link or a web picture asks nobody for anything when opened.
- The package's list of canvas faces is fetched from two other hosts. Every face name it can ask for is given the app's
  own Inter instead, and the choice of face is taken off the shape and connector toolbars.
- An unmounted editor left undo managers on the note (the store's, and one for each table cell and code block). They are
  destroyed from outside. One belonging to text that was removed while the editor was open is not found, and stays with
  the document until the document goes; a patch to `affine-rich-text` would close that.
- Read-only is patchy: the store is marked and the text fields heed it, but key bindings delete selected text, a
  frame's title opens to be typed over and a dropped file is written. `read-only.ts` refuses the events that lead to
  an edit. It holds the editor still; who may change a note is for the gateway to decide.

**For later tasks**

- T004: one of the app's utility classes, `.border`, matched a class of the editor's and framed its cards. One rule undoes
  it. Scoping the editor's styles does not stop the app's from reaching in, so the pages need looking at both ways.
- T031: under `pnpm dev` the editor does not load (the app itself does). Vite pre-bundles the editor's packages
  without the two steps their sources need. It takes leaving them out of pre-bundling, listing the CommonJS packages
  under them, and running their compile step before React's. A production build is not affected.
- T025: pictures and files stay in memory, with the document, until the gateway stores them.
- The editor is opened for tests and pictures by a page of its own: `pnpm --filter @hundredfold/web run notes-editor`,
  then `/dev/notes-editor.html`. It is in no shipped build.
