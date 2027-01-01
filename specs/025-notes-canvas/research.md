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
| Downloaded to open the editor | 3.48 MB | 1.02 MB |
| Of that, the editor's one main file and its styles | 3.35 MB | 0.98 MB |
| Fetched only when used: code languages, PDF export and copy-as-picture | 3.06 MB | 0.53 MB |
| `packages/web/out` without the editor | 11.0 MB | 4.7 MB |
| `packages/web/out` with it | 17.4 MB | 6.2 MB |

Opening it took 4.53 MB (1.25 MB gzip) while the parts a note does not have were still in the build. The published
package grows by the last two rows' difference, 6.4 MB unpacked. It was 12.6 MB while the editor brought
every language and theme of its highlighter: `shiki` now resolves to a module of ours (`shiki.ts`) with the languages
the app highlights elsewhere, and the two themes the code block uses. A block in another language is plain text and
keeps its name.

**Left out of the build.** A part that is not registered still ships while anything imports it. `LEFT_OUT` in
`packages/hundredfold/scripts/swap-functions.mjs` puts a small module of ours in place of the entry file of each:
databases, the data views (the largest, about 1 MB before minifying), embeds, link cards, loose canvas text and the
renderers of linked documents, and takes the maths and footnote parsers out of the Markdown adapter, whose pasted text
is now kept as written instead of dropped. The web build fails if a deeper file of one of them is bundled
(`shipped-code-check.mjs`). PDF export is still in, fetched only when used.

What stays of the parts left out, sizes before minifying:

| Stays | Size | Why |
| --- | --- | --- |
| The mind map's data model | 35 KB | One of the canvas's element models, which the canvas, its keys and its root block ask about by class |
| Formats for maths, links to documents, mentions and footnotes | 9 KB | The text formatting imports each; stand-ins are registered under their names |
| Data schemas of databases, link cards, callouts, frame references, loose text and linked documents | 6 KB | The model package exports them all in one list |
| Helpers for pasting a callout or a frame reference, and for links to documents | 8 KB | Each is imported among others that are used, and is inert without its block |

Three pieces of code that stay were checked for a way to reach them from a note:

- **The mind map's keys and helpers** (1 KB). A stored or pasted note can hold a mind map, though nothing here draws it
  as one. Its shapes answered Tab, Enter and two buttons by adding another node. All are now off. The arrow keys still
  move between its nodes, which changes nothing in the note.
- **`insertLinkedNode`** (under 1 KB). Brackets typed twice around selected words call it only when the linked-document
  widget is there, and it is not: the words stay, in brackets.
- **The maths shortcut of typed Markdown** (5 KB, with its format) is replaced by one that never fires.

The browser test holds each.

The largest things in the download that are no part of P1's list: the code highlighter's pattern engine (640 KB), the
HTML parser for pasting (270 KB), the icon set (200 KB).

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
  arrow. No file is shown embedded, whatever a note says of it. The browser test lists what the slash menu, the card menu, the
  dragged-out panel, the shape and connector tool menus, and the toolbars of a link, text, a picture, a file, a shape, a
  connector and a frame offer, so a new entry in those fails it. It does not list the toolbars of a card, of several
  things, of a pen stroke, a table or a code block, or the block menu.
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

**Why the editor's styles are not held with `@scope`** (T004). The plan first wrapped them in `@scope (.human-note)`.

- Browsers we support that have no `@scope`: Firefox 128 to 140 (ESR 140 among them), Chrome and Edge 111 to 117, Safari and
  iOS 16.4 to 17.3. About 2.2% of use (caniuse-lite 1.0.30001809, from Tailwind 4's floor: Safari 16.4, Chrome 111, Firefox
  128). The editor would be wholly unstyled there.
- Safari and iOS 26.0 to 26.3 have it, but no scoped rule reaches an `input` or a `textarea`
  ([WebKit bug 305369](https://bugs.webkit.org/show_bug.cgi?id=305369), fixed in 26.4). About 1.25%. Seen on WebKit 26.0,
  and not on 26.6.
- In Chromium, Firefox and WebKit a bare selector inside `@scope` no longer matches the scope's own element, nor can it use an
  ancestor outside, so the editor's selectors would have needed rewriting all the same.

Instead each rule's subject gets `:where(<roots>, <roots> *)` (`styles/hold.ts`). All three engines apply it to inputs, and it
adds nothing to a rule's weight. What `@scope` alone gives, the nearer scope winning a tie, the editor has no use for. The cost
is a CSS parser in the editor's download (postcss for the rules, css-tree for the selectors): opening the editor now takes
3.56 MB, 1.05 MB compressed, about 23 kB of that more than the table above.

A root must not select by part of a `class` value. `[class*="..."]` among the roots made Chromium style everything under any
element whose class changed again, the app's elements too: 100 ms on a note of 1,000 blocks. The one element that had nothing
else to be found by is given a class of ours.

**For later tasks**

- T004: one of the app's utility classes, `.border`, matched a class of the editor's and framed its cards. One rule undoes
  it. Holding the editor's styles does not stop the app's from reaching in, so a browser test compares the editor with the
  app's global rules and without, and lists what they are meant to change.
- The editor loads under `pnpm dev` since T031's mends: its packages are left out of pre-bundling and what they import
  that was written for `require` is found by walking their dependencies (`vite.notes-editor-dev.ts`).
- T025: pictures and files stay in memory, with the document, until the gateway stores them.
- The editor is opened for tests and pictures by a page of its own: `pnpm --filter @hundredfold/web run notes-editor`,
  then `/dev/notes-editor.html`. It is in no shipped build.

## 8. The licence audit of the editor's packages

**What was looked at.** The published `@blocksuite/*` 0.22.4 packages (69 editor packages and `@blocksuite/icons` 2.2.17),
installed with `--ignore-scripts` into an empty directory. The web build compiles each package's `src/`, so that is what was
read: 2,458 TypeScript files, about 236,000 lines.

**How, so that it can be repeated.** Over every `*/src`:

1. Search for `copyright`, `licen`, `MIT`, `BSD`, `Apache`, `@author`, `adapted`, `ported`, `copied`, `taken`, `based on`,
   `inspired`, `credit`, `derived`, `inlined`, `source:`, and for links to GitHub, gists, Stack Overflow and blogs.
2. List every URL, and read each one that could be where code came from.
3. List the directories that hold a whole library (`perfect-freehand`, `rough`, `points-on-curve`, `points-on-path`,
   `path-data-parser`, `figma-squircle`) and their licence files.
4. Search for fonts, pictures, WASM and base64 data among the files.
5. Check each project's own licence file, and for tldraw the licence at the commit the file names.

This finds code that says where it came from. Code copied without a word about it would not show.

**What was found.** The search above, the sweep below and the reading after it each found what the one before had missed.
Code from others that may be shipped is credited, with its holder and licence, in
`packages/web/src/lib/notes-editor-notices/NOTICE.md`, which the notices script copies into the shipped notices. The
`@blocksuite/*` npm packages carry no licence file, so the same file holds AFFiNE's MIT notice. `@blocksuite/icons` has its
own. Not everything borrowed is MIT, BSD or Apache: the following is not shipped.

| What | In | Why not |
| --- | --- | --- |
| The hand-drawn style: rough.js, with points-on-curve, points-on-path and path-data-parser | `affine-block-surface/src/utils/` | rough.js is published as MIT, and its README says core algorithms were adapted from [Handy](https://github.com/gicentre/handy), which is LGPL-3.0-or-later. Seven functions match Handy's. We make no claim about whether rough.js's licence is valid; we ship none of it |
| `getBezierCurveBoundingBox` | `global/src/gfx/curve.ts` | [Stack Overflow answer 14429749](https://stackoverflow.com/a/14429749), CC BY-SA 4.0 |
| `hasIntersection` | `affine-components/src/hover/middlewares/safe-area.ts` | [answer 24392281](https://stackoverflow.com/a/24392281), CC BY-SA 4.0 |
| `htmlToElement` | `affine-components/src/toast/html-to-element.ts` | [answer 35385518](https://stackoverflow.com/a/35385518), an earlier revision, CC BY-SA |
| `distToSegment` and its helpers | `global/src/gfx/math.ts` | [answer 1501725](https://stackoverflow.com/a/1501725), CC BY-SA 4.0, with no comment naming it |
| `lineEllipseIntersects` | `global/src/gfx/math.ts` | [an article](https://raw.org/math/computer-graphics/line-segment-ellipse-intersection/) with no licence, which the code calls its reference |
| `number2roman` | `affine-block-list/src/utils/get-number-prefix.ts` | [a gist](https://gist.github.com/imilu/00f32c61e50b7ca296f91e9d96d8e976) with no licence |
| `number2letter` | the same file | [Stack Overflow answer 8241071](https://stackoverflow.com/a/8241071), CC BY-SA 3.0, with no comment naming it |
| `Polyline.pointAt` and `pointAtLen` | `global/src/gfx/polyline.ts` | From AntV X6, whose file follows JointJS, which is MPL-2.0 |
| `PriorityQueue` | `affine-block-surface/src/utils/priority-queue.ts` | Course code, found in [a copy](https://gist.github.com/Prottoy2938/5bf843aedf613c1ea38f352a62bd5752) with no licence |
| `getFilenameFromContentDisposition` | `affine-shared/src/utils/file/header-value-parser.ts` | Source not found, but written unlike the code around it |

Ours are in `packages/web/src/lib/notes-editor-patches/`, each written from a description of what it must do, by somebody
who had seen neither the package nor the source. A Vite plugin (`packages/hundredfold/scripts/swap-functions.mjs`) puts
them in the old ones' places as the files are loaded, in the app's build and its web workers', because a patch would quote
what it removes. The build fails if something is not where the plugin looks, or if a copy of its file is bundled
unswapped. Nothing specific to most of them survives minifying, so the check is on the swap. The toast's parser is given
only its own constant markup: a toast's message is set as text.

The hand-drawn style is the only loss a person could notice. A shape or connector stored as hand-drawn is drawn plain, and
the stored value is kept. It is compared in pictures of every shape and connector end, light and dark, at three zooms.

- **The other Stack Overflow links** were each compared with the answer or, for a question, its answers. They point at a
  browser quirk or a single standard call (`offsetParent`, `matches(':hover')`, an Android `beforeinput` workaround, a CSS
  `overflow` rule, a TypeScript typing trick), with no code of the answer's beyond that. The wheel function that links
  answer 13650579 is Excalidraw's, not the answer's.
- **tldraw's vector maths** (`global/src/gfx/model/vec.ts`) names commit
  [`24cad6959f59`](https://github.com/tldraw/tldraw/tree/24cad6959f59f93e20e556d018c391fd89d4ecca) of 3 December 2022. At that
  commit `LICENSE.md` is the MIT licence, and `packages/vec/package.json` (version 1.8.0) declares `MIT`. tldraw's later
  licence does not reach that copy.
- **No fonts are in the packages.** The font list in `affine-shared/src/services/font-loader/config.ts` points at AFFiNE's
  server and at cdnfonts.com. Inter, Kalam, Lora, Poppins, Bebas Neue and Orelega One are under the SIL Open Font License.
  Satoshi is under Fontshare's own licence, which does not allow passing the files on. The editor is not to load this list
  (FR-020), and none of these files may be added to the build.
- **AFFiNE's logo is in `@blocksuite/icons`**, as `Logo1Icon` to `Logo4Icon`. No editor package names them, but `data-view`
  and `affine-components` look icons up by name, which brings the whole set into the build. A Vite plugin empties the four
  as the file is loaded.
- **AFFiNE's name is in a few strings** (preview pictures of the slash menu, and the import dialog). None of those parts is
  registered, and none of the strings is in the build.
- **The editor's proxy and link preview defaults** were addresses on AFFiNE's workers. Both are now empty (a patch), and a
  link preview with no service asks nobody, `api.fxtwitter.com` included. No address of AFFiNE's or of a font host is left in
  the build. With no proxy, the package gives a card or a footnote the picture's own address, so the browser would load it
  from that site. Neither is registered; loading from other sites has to be dealt with before either is.

**The check** (`packages/hundredfold/scripts/shipped-code-check.mjs`) is a Vite plugin. It fails the build when a chunk or a
stylesheet comes from AFFiNE's commercial directories, an `@affine/*` package or `@toeverything/theme`, and when a built file
holds AFFiNE's name, a logo file or one of those logo drawings, or an address of AFFiNE's servers or of a font host. It reads names and text, so a logo redrawn as a picture
under another name would pass. Proven on 2026-12-30 by planting in the real build a file under `packages/backend/server`, a
`@toeverything/theme` file, a logo file and AFFiNE's name: each failed it, and the first real build failed on the logo
drawings and the worker address.

### The sweep of every comment

The reading above missed copies, so every comment was also listed by a script, to be run again when the version changes. It
takes every `@blocksuite/*` package in the lockfile, parses each source file under `src/`, and keeps each comment that holds
a web address or one of the words in `WORDS`, including comments inside stylesheets written as template strings. No other
package by the editor's authors is installed: their theme is replaced by ours and was not opened.

On 0.22.4: 70 packages, 2,460 files, 3,227 comments, 326 hits, 112 of them with an address. 28 hits point at somebody
else's code. The other 298 are documentation, standards and issue links, or the words used in their ordinary sense.

Looked at and not counted as copies: a CSS triangle's generated values (apps.eky.hk), a two-line scribble workaround
(mikepk.com), the constant from a paper in `shape/rect.ts`, a top-level-domain list and pattern, and links beside single
standard calls.

**What it cannot find**: code copied without a comment, or whose comment has neither an address nor one of the words. A
copy that dropped its source cannot be told from the authors' own work by searching.

To run it: `node sweep.mjs <repository> <directory with typescript@5 installed>`, after `pnpm install`. The repository's own
TypeScript has no parser to call.

```js
// node sweep.mjs <repository root> <directory with typescript@5 installed>: every comment in the editor packages' sources holding an address or a word of attribution.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const root = path.resolve(process.argv[2])
// TypeScript 5, for its parser: the repository's own version has none to call.
const ts = createRequire(path.resolve(process.argv[3], 'package.json'))('typescript')
const store = path.join(root, 'node_modules/.pnpm')
const lock = fs.readFileSync(path.join(root, 'pnpm-lock.yaml'), 'utf8')
const names = [...new Set([...lock.matchAll(/^  '(@blocksuite\/[^@']+)@([^'(]+)':/gm)].map((m) => `${m[1]}@${m[2]}`))]
const WORDS = /\b(from|based on|adapted|copied|copy of|borrowed|stolen|taken|inspired|credits?|port(ed)? (of|from)|see|ref|licen[cs]ed?|copyright|author)\b|©/i
const ADDRESS = /\b(https?:\/\/|www\.|github\.com|stackoverflow\.com)[^\s)>\]'"`]*/gi

function comments(file, text) {
  if (file.endsWith('.css')) return [...text.matchAll(/\/\*[\s\S]*?\*\//g)].map((m) => [m.index, m[0]])
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const found = new Map()
  const add = (ranges) => ranges?.forEach((r) => found.set(r.pos, text.slice(r.pos, r.end)))
  const walk = (node) => {
    add(ts.getLeadingCommentRanges(text, node.pos))
    add(ts.getTrailingCommentRanges(text, node.end))
    // A stylesheet written as a template string has comments of its own.
    if (ts.isTemplateLiteral(node)) for (const m of node.getText().matchAll(/\/\*[\s\S]*?\*\//g)) found.set(node.getStart() + m.index, m[0])
    node.getChildren().forEach(walk)
  }
  walk(source)
  // Neighbouring line comments are one comment.
  const merged = []
  for (const [pos, body] of [...found].sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1)
    if (last && body.startsWith('//') && last[1].startsWith('//') && /^\s*$/.test(text.slice(last[0] + last[1].length, pos))) last[1] = text.slice(last[0], pos + body.length)
    else merged.push([pos, body])
  }
  return merged
}

let files = 0
let total = 0
const hits = []
for (const id of names) {
  const [, name, version] = id.match(/^(.+)@([^@]+)$/)
  const dir = fs.readdirSync(store).filter((d) => d === `${name.replace('/', '+')}@${version}` || d.startsWith(`${name.replace('/', '+')}@${version}_`)).sort()[0]
  if (!dir) throw new Error(`not installed: ${id}`)
  const source = path.join(store, dir, 'node_modules', name, 'src')
  for (const entry of fs.readdirSync(source, { recursive: true })) {
    if (!/\.(ts|tsx|js|mjs|css)$/.test(entry)) continue
    const file = path.join(source, entry)
    const text = fs.readFileSync(file, 'utf8')
    files++
    for (const [pos, body] of comments(file, text)) {
      total++
      const addresses = body.match(ADDRESS) ?? []
      if (!addresses.length && !WORDS.test(body)) continue
      hits.push({ file: `${name.replace('@blocksuite/', '')}/src/${entry}`, line: text.slice(0, pos).split('\n').length, addresses, body: body.replace(/\s*\n\s*(\*|\/\/)?\s*/g, ' ').slice(0, 300) })
    }
  }
}
console.log(JSON.stringify({ packages: names.length, files, comments: total, hits }))
```

### Reading the functions

A search cannot see a copy without a comment, so functions were then read.

**The list.** Every `.ts` file of an `@blocksuite/*` package that the bundler puts in the build or a worker, parsed with
TypeScript 5. From them, every function still in the bundler's output after it drops unused code, that uses nothing of the
editor's own: no `this`, and nothing imported or declared beside it but values and functions that pass the same test. Added
whatever that test says: `global/src/gfx`, `affine-block-surface/src/utils`, `affine-gfx-connector/src` and
`affine-components/src/color-picker/utils.ts`. Outside those four, functions of four lines or fewer are skipped. Features
that are left out (databases, data views, maths, mentions, links to documents, footnotes, mind maps, templates, embeds,
bookmarks, callouts) were not on the first one.
So outside the four places, a function that uses `this` or the editor's state was never on the list: it has not been
read, and it is not counted among the unread below.

**Read**, each function given one of: own work, a known source with its licence, or cannot tell.

| Group | Functions | Found borrowed and not already dealt with | Of those, not shipped |
| --- | --- | --- | --- |
| `global/src/gfx` | 255 | 27 | 2 |
| The rest of the four places | 281 | 23 | 12 |
| `affine-shared` and `std` | 265 | 6 | 0 |
| The other packages, first half | 164 | 7 | 1 |
| The other packages, second half | 170 | 6 | 0 |

**Checked again.** A second reviewer drew 40 of the 655 functions marked own work at random (33 of them shipped), and
read the 21 shipped ones with the most algorithm in them. No copy found. Of the last two groups it drew 40 of the 319 marked own work, and read them and the 24 others with the
most algorithm in them. No copy found. A sample that size would most likely miss a
handful of wrong verdicts, so this finds no fault with the reading and does not show the list is clean.

All 1,135 functions on the list have been read. The list was made again once the parts we leave out had been cut from
the build, this time skipping nothing for the feature it belongs to. It holds 1,036 functions. 16 were not on the first
list, which had skipped them by file path although they still ship (mind map, callout, database and embed code among
them). A second reviewer read the 16 and found no copy.

Besides those since replaced or dropped, two were left as **cannot tell**, both with a small suspicion: the download through a temporary link in
`file-exporter.ts`, which is how [a Stack Overflow answer](https://stackoverflow.com/a/18197341) does it and is hardly
anybody's, and the drawing of the rotate and resize cursors in `affine-widget-edgeless-selected-rect/src/utils.ts`, for
which no source was found.

**What is left over, an open risk.** Code copied without credit can still be in what was not on the list, or among the
functions read and taken for the authors' own. A reader cannot prove that anything is original. The editor's authors often leave a
source unnamed, so what was not read, and any new version, should be assumed to hold some.

## 9. Security fixes in `blocksuite/` since 0.22.4

**What was looked at.** `toeverything/AFFiNE` at `216fe12f2701`, a sparse checkout of `blocksuite/` only:
`git log -p v0.22.4..HEAD -- blocksuite`, leaving out tests, docs and the playground (281 commits). The added and removed
lines were searched for sanitising, HTML and SVG writing, `window.open`, links, URL schemes, frames, proxies and messages.
The link, clipboard, adapter, attachment, resource and paragraph files were also compared with the 0.22.4 packages.

**Carried**

| Commit | What it fixes | How it reaches us |
| --- | --- | --- |
| [`c5d622531`](https://github.com/toeverything/AFFiNE/commit/c5d622531) | A link's scheme was not checked: `normalizeUrl` returned `javascript:` and `data:` addresses as they were, and a card opened its address with `window.open`, without `noopener`. Link previews and footnotes did the same | A link in a stored or pasted note: text links. Bookmark cards and footnotes run the same code, but are not registered yet |
| [`233004f86`](https://github.com/toeverything/AFFiNE/commit/233004f86) | A collapsed heading put block ids through `unsafeHTML`, so an id holding markup became elements in the page. Ours writes the id with `CSS.escape` | Block ids come from the shared document, which anybody who may edit can write |

**Carried since, for typing on phones** (section 10, fault B)

| Commit | What it fixes | What ours adds |
| --- | --- | --- |
| [`890c440d1`](https://github.com/toeverything/AFFiNE/commit/890c440d1) | A composition is written over the range its first step says it replaces, not at the caret | Nothing is written when nothing was composed; a selection made meanwhile is heard; the range follows what others type; only the letters that differ are written; the note is written before anything is waited for; the caret stays where the keyboard left it |

Their later change to the same file (`6fbc24ec4` and the ones before it) rewrites it around the input bridge of their own
Android app, and was not carried.

**Left out**

| Commit | What it is | Why |
| --- | --- | --- |
| `4eed92ceb`, `bcbde16c0`, `93d43f3c0` | Tighter frames for embeds of other sites | No embed is registered (P1) |
| `d500e472f`, `154d9e975`, `49dbee612`, `a0eeed0cd` | SVG sanitising for PDF export and diagrams | Neither is in 0.22.4 or registered |
| `233004f86` (outline, templates) | Sanitising in the outline panel and templates | Neither is registered |
| `4e5ed5af8`, `5fb1c11a9` | The image and link proxy of a self-hosted AFFiNE | We use no proxy, and the default that pointed at AFFiNE's own is emptied (FR-020) |
| `d74087fdc` | Quoting of the clipboard's snapshot attribute | The value's alphabet has no quote in it, so nothing can break out |
| `17ec76540`, `0b1a44863`, `ac37d07e7`, `8d72e4dc2`, `fe5d6c0c0` | Sanitising inside new importers | New features, not in 0.22.4 |

**Advisories** (`pnpm audit` over the repository's whole tree, 2026-12-30, compared with the same over the branch without the
editor). These are the ones the editor adds; the rest were there already.

| Package | Severity | Why it stays |
| --- | --- | --- |
| `vitest`, `@vitest/mocker`, `tinypool` | critical, moderate | A test runner that `data-view` and others list as a dependency. No editor source imports it, so it is not built in |
| `zod` below 4 | high | Memory use on a very large pasted structure, in the reader's own page only. The editor needs version 3 |
| `minimatch` | moderate | Matches block names that the code defines |
| `css-what` | moderate | Used by the build's style compiler, on our own styles |
| `katex`, `remark-math`, `micromark-extension-math` | low | Needs a page that is already open to prototype pollution |

## 10. On phones and in the desktop app (T007)

Tried on the editor's development page (`?try=1` adds Undo, Redo, Page and Canvas, room for the keyboard, and a notice
when a phone has closed the page). **No real phone, Mac or Windows machine has been used yet.**

| Stand-in | What it is | What it does not show |
| --- | --- | --- |
| Android emulator | Android 14, its web view (Chrome 113, the oldest the app is tested on) and a current Chromium, the AOSP keyboard and an open-source Pinyin keyboard, typed by touching their keys | Gboard and other makers' keyboards, Chrome for Android, a real phone's speed and memory, dictation |
| Emulated touch | Playwright: an iPhone in WebKit, a Pixel in Chromium | Any keyboard, the on-screen menus, Safari itself |
| WebKitGTK 2.50 and 2.52 | The Linux app's web view under the app's content security policy, with real X keys and pointer; input methods (Mozc, Pinyin) on 2.52 | The app around it, which could not be built here |
| Desktop Chromium | Playwright's, with a window of its own, Mozc, Pinyin and dead keys through fcitx5 | Another system's input methods |

| Tried | Android emulator | Emulated iPhone and Pixel | WebKitGTK |
| --- | --- | --- | --- |
| Typing, autocorrect, suggestions | Works, in both browsers, with the fixes of rows A and B | Typing works; no keyboard to correct or suggest | Typing works |
| Chinese through Pinyin | Works | Not tried | Works |
| Japanese | Not tried | Not tried | Works |
| Dead keys, dictation | Not tried | Not tried | Neither could be tried |
| Select with handles | Works with B; after typing, the first press may show the editor's bar without Android's menu, a second press shows it | Not tried | Double click selects |
| Copy, cut, paste | Fixed (D) | Words, and a selection running across two tasks, are cut; Pixel pastes them back whole, the iPhone's paste cannot be driven. Whole blocks on the iPhone: see below | Works |
| Undo, redo | The editor offers no control for them: fixed (C) | Works | Works, by keys |
| Slash menu, a table from it | Fixed (E) | Works | Works |
| Lists and tasks | Work, by typed shortcuts | Work | Work |
| Typing in a table | Works; a wide table scrolls sideways | Scrolls sideways | Works |
| Keyboard over the line typed | The web view shrinks and the line stays in view | No keyboard | None |
| Scrolling | Works | Not tried by finger | Works |
| Canvas | Cards were missing (F). Two fingers pan and pinch zooms; one finger draws a selection box and does not pan | Draws; two fingers pan and pinch zooms (real touch points on the Pixel, made-up pointer events on the iPhone) | Draws; wheel pans, Control and wheel zooms |
| Page closed in the background | Kept after 2 minutes away; a page the system closed said so on return | Not tried | Not a phone |

**How soon a phone closes a page** is not known. It depends on the phone's memory and what else is opened, so the help
(T075) should say "a phone may close it as soon as you leave", and not give a time.

### Input methods on a desktop

Japanese (Mozc), Chinese (Pinyin) and `´` then `e`, on an empty line, inside a word, over selected words, in a list item,
a heading, a table cell, a code block and a canvas card, inside a partly bold word and part of a link. In Chromium every
one wrote the words once and kept bold and links, and a cancelled composition left the text as it was. In WebKitGTK the
same held for Japanese and Chinese, except that cancelling over selected words deletes them: WebKit removes the selection
itself before it composes, as it does in a plain editable box. The dead key could not be typed there, in a plain box
either. Firefox was not tried with a real input method, as the one Playwright drives ignores it; the composition tests
pass in it. macOS, Windows and dictation were not tried.

### Faults

| | Fault | Cause, and whose | Fix |
| --- | --- | --- | --- |
| A | A space at the end of a line was lost while a keyboard composed, and words ran together or doubled | The editor keeps spaces with `white-space-collapse`, unknown before Chrome 114 and Safari 17.4. Editor's | One rule in `editor.css` |
| B | On Android, moving the caret into a word doubled it, typing into one doubled it, Backspace did not delete, and a long-press selection was lost; in a current Chromium as in the old one | The keyboard composes over words already there. The editor inserts the composed word at the caret, redraws when nothing was typed, hears no selection meanwhile, and reads where to write only after a wait, by when the next composition has begun (`std`, `inline/services/event.ts`). Editor's | A patch to that one file, after AFFiNE's own (section 9). Tested by `composition.spec.ts` |
| C | No way to undo on a phone | The editor has keys only. Editor's | `undo()` and `redo()` on the editor's handle; the screen (T031) needs buttons |
| D | Cut and Copy did nothing in the Android app; over plain http a cut took the words and paste put nothing back | The web view refuses `navigator.clipboard.write`; over http there is none and the editor then handles no copy or paste; Android drops the selection before the editor deletes. Editor's | `copy-fallback.ts` puts what the editor would have written, snapshot and all, so blocks, pictures and files come back whole; a picture with no snapshot is not put, and is then not cut. The snapshot's wrapper is repeated there, which the tests that compare blocks after Cut and Paste would catch changing |
| E | The slash menu never opened on Android | It listens for the key, and the keyboard names none. Editor's | `phone-keys.ts` |
| F | The canvas drew no cards before Chrome 119 | `Promise.withResolvers`. Editor's | The app's own stand-in for it |
| G | Code was not coloured in the desktop and mobile apps | The highlighter is WebAssembly, which the apps' policy refuses. Editor's | The highlighter's JavaScript engine |

Left in the fixes of rows B and D:

- A picture selected on its own on the canvas is neither copied nor cut over plain http, or where the write is refused,
  and nothing says so. Nothing is lost. The editor gives the older way no snapshot to bring it back from.

Also seen, and left: the editor's formatting bar and Android's own Cut and Copy menu sit in the same place, Android's
on top. A word the keyboard is still composing is not in the note until it is finished (a space, a stop, a tap
elsewhere), so the warning before a page closes (FR-032) has to count it.

The caret after adding letters to a word was tried on the Android emulator's own keyboard (web view, over plain
http): two letters and then a space at the start, in the middle and at the end of a word each landed once, and the
caret stayed after the last. At the end of a word the keyboard keeps composing, so the note has the letters only from
the space on.

### Mended before the note page (T031)

Changes of ours to the editor, or parts of ours around it, each with a browser test that fails without it, run in
Chromium, Firefox and WebKit (composition through a real input-method call in Chromium only).

- A list item made a heading or a quote by typing keeps its words and the items under it.
- A word being typed with an input method is kept when somebody else edits the same line.
- A note copied as plain text has the words of its tables, a row to a line, a tab between cells.
- The undo keys undo and redo (the editor was never told to listen to its own history), and the caret goes with the
  change.
- Undo and Redo are buttons where there is no keyboard (`routes/notes/undo-redo.tsx`), for the page to place. Either
  ends a composition first, so that it takes back the word being typed and typing goes on.

The input method was tried with Mozc in Chromium, not on a phone. A click elsewhere, another tab or window, or focus
taken away mid-word puts the word in where it was being typed, as in a plain text field. Still to try on the phone
check: a composing keyboard in Firefox, and Android's own keyboard, its Done key among the ways of leaving.

**A page left open for long** (Chromium, scripted: 360 tables of 12 cells and code blocks made, typed in and removed,
about an hour of heavy editing): their 2,160 undo managers stay on the note and hold about **2.4 MB**, and a change to
the note takes 1.3 ms where it took 0.4. Left as it is.

**Nobody has tried:**

- Cutting whole blocks (selected as blocks, not as text) on an iPhone. Emulated WebKit raises no cut when nothing is
  selected in the page itself, which is so for selected blocks, over https or plain http: nothing is cut and nothing
  lost. Today's Notes editor is a plain text area with no such selection, so it has nothing to compare.

### Long notes

Time from a key to the frame after the letter, median of 20 keys, desktop engines on a fast machine shared with other work.

| Blocks | Chromium | WebKit | Firefox |
| --- | --- | --- | --- |
| 100 | 20 ms | 33 ms | 46 ms |
| 300 | 42 ms | 61 ms | 130 ms |
| 1,000 | 88 ms | 168 ms | 444 ms |

A person feels about 100 ms: from roughly **250 blocks in Firefox, 500 in WebKit and past 1,000 in Chromium**. No phone
has been timed. In Firefox at 1,000 blocks, changing one letter by script, with no editor code running, took 310 ms in
an editable page and 7 ms with nothing marked editable: most of the time is Firefox's own, on a large editable area.
Removing every stylesheet, spell checking, or the drawing of blocks off screen changed little. The editor adds a
`beforeinput` handler for each line of the note, all of which run on every key (about 30 ms of the 1,000-block time).
No small fix was found. Recommendation: none for the first release; say in the help that very long notes are slow in
Firefox.

## 11. A custom app in a note, tried

Throwaway code over the note page of T031, on a branch that is not to be merged: the example app `examples/apps/meal-prep`,
run by a real sandbox gateway, in a note whose live connection was the page's own test stand-in. What plan.md P12 says was
decided from this. The journeys on the page and on the canvas passed in Chromium, Firefox and WebKit; the rest ran in
Chromium.

| Check | Result |
| --- | --- |
| Dragged from the sidebar between two lines, and onto the canvas; picked from the `/` menu | works, with the editor's own line to show where it goes |
| Moved by the editor's handle, resized at its corner, each undone and done again | works, one step each |
| Selected, moved, resized and used on the canvas | works |
| Typing in the app, with Backspace, Delete and Ctrl+Z, and letters that pick tools on a canvas | the note's document is the same to the byte |
| Escape comes out, Enter goes back in | works, also for an app that stops both keys from going further |
| An app that reports what it can see of the page it is in | nothing of the note, and no request gets out |
| Twelve apps scrolled past | never more than four run |
| The note opened to read only; an app that is not there; a reader with no apps | as in screens.md |
| The Markdown block: read, saved back, moved, removed, another page, another app | nothing changes that was not asked for; a move keeps the block and its size |
| A removal, a move and a new size undone by the recorder | exact, with no change to it |
| A note with twelve apps and the same note with none, six openings each, until it can be typed in | medians 2.8 s and 3.0 s, on a machine busy with other work |
| Somebody else moves, resizes, covers or opens it elsewhere while it is in use on the canvas | it is no longer in use |
| Start pressed, and the note opened again; then the block opened at another path by somebody else | starts by itself; waits again. The trial kept the press in the browser; on the gateway (P12) it is not tried |
| The frame's page against the table in P12: its policy, in a tab, and framed from elsewhere | as the table says |
| The app's frame in an empty holder that may frame nothing but its page, tried by itself in all three browsers | the app runs, and no other site is asked for anything |
| Typing in a text while an app starts beside it, by the rule of P12, tried by itself | nothing typed goes to the app, in all three. In Firefox T044 has still to see that it all reaches the text |
| Patches to the editor | none |

**Found on the way**

- The gateway serves no page for a frame today: only the shell has it. It is one page and a script of 602 kB, 193 kB packed,
  fetched when the first app in a note starts.
- A block the editor moves is taken out of the page and put back, and a browser starts its frame again. So a frame that goes
  is not always one that left.
- A size written outside a transaction of the editor's store is in no step of its history: the next undo then took out the app.
- Firefox keeps the focus in a frame that is only told to let go of it, so something outside has to take it. And it moves no
  focus into a frame during a key press, only after it.
- The editor's stylesheet has a class `truncate`, which moved the app's name in its bar.
- While a block is dragged the editor scrolls the page by itself, so where the pointer was aimed is not where it ends.
- A block that is selected on the canvas gets a grey tint from the editor, over the app too. The ring is enough.

**Not tried:** a real phone and the installed apps; the `app` line of the canvas block; the box before the editor has
loaded, and the one on a phone's canvas; a size outside the limits; copying an app as text.
