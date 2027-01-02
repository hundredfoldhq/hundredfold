# Contract: routes and the live connection

For the app. Every route asks `notes/human/access.ts` first, and a note the caller may not read answers 404 with the body of
an unknown id. "Person" means a signed-in person in the app, or the operator with sign-in off: never a chat, an app or the
remote connector.

## Routes

| Route | Who | What |
| --- | --- | --- |
| `GET /api/human-notes` | person | own notes, and those shared with them |
| `POST /api/human-notes` | person | make one: `{ title?, folder? }`, or a copy of an agent note, `{ fromNote, revision }`. See Copy of an agent note |
| `POST /api/human-notes/preview` | person who may read agent notes | `{ fromNote }`: the note as the copy would be, and what will look different (FR-013) |
| `GET /api/human-notes/:id` | who may read; a person | details, the caller's role, and the text for the first draw. `apps` is the size of each custom app on the page, `{ width, height }`, in the order of their `app` blocks in the text and without those on the canvas, so that its box is drawn at its size (plan.md, P12). `appStarts` is what the caller alone pressed Start for, `{ app, path }`. `audience` is who can open the note (below). The owner is also told who has it: `people` |
| `PATCH /api/human-notes/:id` | title: who may edit. `folder`: owner. A person | |
| `DELETE /api/human-notes/:id`, `POST .../restore` | owner, person | `?forever=1` purges a note that is in Deleted, and is answered 409 for one that is not |
| `GET /api/human-notes/:id/people` | owner, person | `{ people, others }`: who has the note, `[{ id, name, role }]`, and who it could be given to, `[{ id, name }]`, each with `hint` and `alike` where Sharing says. See Sharing |
| `PUT` and `DELETE /api/human-notes/:id/people/:userId` | owner, person | `{ role }`, `read` or `edit`, answered `{ note, people }`. See Sharing |
| `PUT /api/human-notes/:id/access` | owner, person | `{ locked?, openToCompany?, departments? }`. The last two only for an instance owner |
| `GET .../changes`, `POST .../changes/:changeId/undo` | who may read; who may edit; a person | cut at the caller's `since`. See History |
| `GET .../versions`, `POST .../versions/:versionId/restore` | who may read; who may edit; a person | cut at the caller's `since`. See History |
| `GET .../versions/:versionId` | who may read; a person | one version as text, cut at the caller's `since`. See History |
| `POST .../copy` | who may read; a person | a note of the caller's own with what this one holds now, its files, and nothing of its history. See Copy |
| `PUT .../app-starts` | who may read and may use custom apps; a person | `{ app, path }`: keeps the caller's own press on Start, answered 204. 400 for an app or path that is not plain, and for `/`, which needs no press. Nothing in the note changes |
| `DELETE .../unplaced/:item` | who typed the words; a person | dismisses late words that could not be placed. To everybody else it is an id that names nothing |
| `PUT` and `DELETE .../stops/:employee` | who may edit, person | stop an agent here, and let it back |
| `POST .../files`, `GET .../files/:source` | who may edit; who may read; a person | a multipart field `file`, 25 MB each, answered `{ file: { source, name, type, size } }`. Given: a file that is in the note now, or in a version the caller may see, or that the caller uploaded and the note has not been stored with yet. `source` is the block's `prop:sourceId`. Anything but a plain picture is sent as a download. With sign-in off the page fetches a file and does not link to it. One person may have 200 files and 500 MB uploaded that no note has been stored with; past that an upload is answered 429 with the reason, and a full disk 507, leaving nothing behind. What one note holds in all has no limit for now, and neither does how often a note is copied, or how much |
| `GET .../export` | who may read; a person | a zip: Markdown, and the pictures and files in the note now. A deleted note is answered 409. See Export |
| `GET /api/instruction-authors` | operator, person | jobs and hooks whose author is unrecorded or somebody else, with their names, prompts and each text's fingerprint |
| `GET /api/instruction-authors/todo/:id` | operator, person | for the Todo's page: `clear`, `unrecorded` or `somebody_else`, and for `unrecorded` the text it covers and its fingerprint |
| `POST /api/instruction-authors/:kind/:ref/own` | operator, person | `{ fingerprint }`: take one on. 409 with the text as it is now if it has changed. 409 for a Todo that somebody else is known to have written on |

Board members get the same routes, apart from `preview` and `app-starts`, through their own router's list. `GET /api/features` tells them the
real Notes setting.

**Refused to every agent**, whatever it can read: every route marked "person". A test sends each of them as every kind of
chat.

## Taking on

All three are for the operator at their own app. Anybody else, and any request with a chat's identity or the gateway's
token, is answered 404. A board member is answered 403, as on every route that is not a member's.

- The list answers `{ items }`, each `{ kind, ref, name, prompt, fingerprint, stops, unrecorded, writers }`. `kind` is
  `cron`, `board_hook` or `calendar_hook`, and a hook that is both is listed once: taking it on covers both. `writers` are
  the names of anybody else known to have written it, and `stops` says whether that keeps its agents out today. `prompt` is
  `null` for a job or hook with none of its own, whose agent starts on the standard opening line. It is listed and taken on
  like any other, for its name and no prompt.
- A Todo answers `{ state }`, and for `unrecorded` also `{ texts, fingerprint }`, each text `{ kind, name?, text }` with
  `kind` `todo`, `comment` or `project`.
- Taking one on answers `{ taken: true }`, also where there was nothing left to take. The 409 carries `{ error, item }` or
  `{ error, todo }`, as the two above.
- The account that asked is recorded, and `@operator` only where the request has none.

## Sharing

`userId` is an account's id, and `people` is `[{ id, name, role }]`. Access is given only through the note's `cut`, so
somebody new sees history from then on. Changing a role keeps that point; taking access back and giving it again does not.
Taking it back waits for nothing, and a share that is still waiting for the note is then not given. Such a share, and one
whose note was deleted or whose account was disabled while it waited, is answered 409, saying it was not shared. An account that is not
there, or is not offered to the owner, is answered 404, the owner 409, a deleted note 409, and a note that cannot be opened just now 422
with `refused: "closed"` and what to do about it. Who loses a note is sent its id once with `action: "gone"`.

A note is shared whole, with the ids and paths of the custom apps in it. Somebody who may use no apps is shown no name, and
their page is still sent the ids, as they are in the document. That is accepted.

Who the owner is offered, `others` in the list and the only accounts the `PUT` gives a note to, is one rule. An instance
owner is offered every active account. A member is offered the accounts on the boards they are on, whoever shares a note
with them now, and the operator, which until the operator's account is confirmed is every instance owner. Never a disabled
account, the note's owner, or, in the list, anybody who has the note already. What somebody who has it may do can always
be changed, and it can always be taken back, whoever they are.

Where two names in the list, among those who have the note and those offered, look the same (compared without capitals,
outer spaces, unseen characters, or the difference between one kind or number of spaces and another, or between the ways a
letter can be stored), each of them is sent with a `hint`, and no other name is. It holds only what the owner can see already: an
instance owner is told the email; a member the boards both are on ("on ops"), never one the member is not on, and
otherwise that it is an owner of this workspace or shares a note with them. Where a member's would be the same for two,
both are sent `alike: true`: the screen shows them and does not let them be picked, and the `PUT` answers 409. What
somebody who has the note may do can still be changed, and it can still be taken back.

## History

- `changes`: `{ changes }`, oldest first, each `{ id, by, agent, sessionId?, startedAt, endedAt, kind, blocks, undoneBy,
  undoable, version }`. `by` is a name, and `you: true` is added where it is the reader's own change; it is
  left off a change made as the operator while more than one account stands for the operator. `sessionId` is
  the agent's chat, given only to somebody who may open it. `removedOnly: true` is added to an edit all it did was take
  away: words, lines, blocks, shapes, a table's rows. One that also put in, set or moved anything does not have it.
  `things` are those of `blocks` that are no line of the note's, as each was when the change was made, whether or not it
  is still there: the canvas, a card, what stands straight on the canvas, and an empty line that came or went with its
  card, where that card is on the canvas alone. A line with words is never one, and one typed into leaves the list. A
  change recorded before they were told apart has no `things`, which is not an empty list.
- `versions`: `{ versions: [{ id, at }] }`.
- One version: `{ id, at, title, markdown, apps, canvas, omitted }`, sent `no-store`, with nothing of the note changed.
  `markdown` and `apps` are as the first draw's. `canvas`: something is on its canvas, whose words are in `markdown` and
  whose layout is not. `omitted`: it holds a block the text cannot show as it is. It is drawn in the helper, under the
  limits of its other work and counted to who asked. One that cannot be drawn is answered
  `{ id, at, markdown: null, problem }`, where `problem` is `unreadable`, `busy` or `spent`, and may still be restored.
  One that is not there, one from before the caller's point and a note they may not read are answered alike.
- Undo and restore answer `{ changeId, left, exact }`. A change or version from before the caller's point is answered as
  one that does not exist. A deleted note is answered 409.
- An undo that cannot be done is answered 409 `{ error, refused, version }`, where `refused` is `large` or `unrecorded`
  and `version` is the way back, null where there is none for this caller.

## Copy

The answer is 201 `{ note }`. The copy is the caller's, in the same folder if they own the original and at the top if
not. It is shared with nobody, unlocked, opened to no department, and open to the company's agents only where the
original was and the copy is the operator's. A file whose bytes are not all on disk is left out. Its files are the originals' bytes under a second name, so a copy takes no new space for them, except where the disk cannot link. A copy the gateway stopped part way through is cleared when it next starts, unless its document had been stored, which makes it whole. Copies have no limit. A deleted note is answered 409.

## Copy of an agent note

For a person at the app who may read agent notes: the operator's gateway, and not the board members' router, which has no
`preview` and answers `fromNote` 404. `fromNote` is the path `list_notes` and `GET /api/notes` give, `knowledge/….md`.

- `GET /api/notes/read` adds `note.copy: true` where this reader may copy the file. An agent is answered as before, to the
  byte.
- `preview` answers `{ title, folder, revision, markdown, apps, pictures, differences }`. `markdown` and `apps` are the first draw's,
  of the note as it would be made: built in the helper and stored nowhere. A picture the copy will hold is at
  the address it has now, and `pictures` lists those. `folder` is where it will go. `differences` is
  plain sentences from a fixed list, each once, `[]` where nothing will look different; none quotes the note. `revision`
  stands for what was seen, the file and which pictures are taken in, and is sent back as it is.
- `POST /api/human-notes` with `fromNote` and that `revision` answers 201 `{ note }`. A `title` or `folder` beside them is
  400. Where the file, or which pictures may be taken, is no longer what was seen: 409 `{ error, refused: "changed" }` and
  nothing is made.
- The copy is the presser's, shared with nobody, unlocked, opened to no department, and open to the company's agents as a
  new note of theirs is. Its folder is the file's where the presser has a note of their own in a folder of that name, and
  the top otherwise. The file is only read. The note keeps the path it was made from and tells nobody it.
- Not offered (FR-015): each department's `INSTRUCTIONS.md` and what `context.alwaysInclude` names, by the file itself
  and not its name. `docs/` holds no agent note.
- A picture at a stored file's address (`/api/files/<id>`) becomes the note's own where the company's agents and the
  presser could each open that file as it is, asked at the preview and again at the press: 200 files and 500 MB at most.
  One that is not taken, and every other address, stays as it is in `create_note` (agent-notes.md): a picture on the internet loads when clicked, and
  a path stays its characters. Nothing is fetched.
- Refused, both routes: 404 for an unknown path and a file not offered, alike; 413 with the reason where the note would
  pass what a note may hold, or is longer than three of an agent's saves, and nothing is cut; 429, 422 and 503 as
  elsewhere. The helper's time counts against the presser as their other work does.

## Export

A zip holding one Markdown file, named for the note, the note's pictures under `pictures/` and its attached files under
`files/`. The Markdown is the note's title and then what an agent reads of it, canvas block included, with each address
of one of the note's files replaced by its place in the zip. An attached file is written as a link. A file whose bytes are
not on disk is named (`Missing picture: ...`), by its caption or else the name it was stored under, and a link to it keeps
its words and says `(missing file)`. Where the canvas holds anything, or a block has no form in text, a line under the title
says so, in the words history uses. A picture on the internet keeps its address. A picture or file in a card,
or straight on the canvas, is linked once more under "Pictures and files on the canvas", since no link works inside the
canvas block. Names are plain, safe on Windows and macOS, and never a path. Nothing of the history is in it, and no file
the note does not hold now, and one added while the export waits its turn is in it. The zip is made as it is sent, one
file open at a time. Who may read is asked for as long as it is being sent, and it is cut off where that ends.

## Who can open a note

`audience`, on `GET /api/human-notes/:id`, is what the line under the title is told from (FR-035). Every reader gets it,
since whoever may read a note may know who else may. It holds names and no ids, and nobody who cannot open the note now: no
disabled or removed account, and no person, department or note beyond that.

```
{ owner: { name, you? } | null,          // null where the account it was no longer opens it
  people: [{ name, role: "edit" | "read", you? }],
  operators?: [name],                    // other instance owners, before the operator's account is confirmed (FR-033)
  accounts?: [name],                     // the owner accounts, to a reader signed in to none, until that confirmation
  noAccount?: "edit" | "read",           // what a browser signed in to no account has, where one gets in, until then
  signInOff?: true,                      // with `noAccount`: sign-in is off, so that is anyone at the computer it runs on
  agents: "edit" | "read" | "theirs",
  departments?: { count, names? } }
```

- Before the operator's account is confirmed, several instance owners own the operator's note. Each is named once, by
  their account: `owner` is the reader, or else the oldest of those accounts without `you`, and `operators` the others.
- Until that confirmation, and once an owner account exists, the line never says a note is the reader's alone where it
  may not be. A reader signed in to no account is never said to be one: of the operator's note, `owner` is the reader and
  `accounts` names the owner accounts. An owner account, or the note's owner, is told in `noAccount` that a browser
  paired without an account can open it too, where there is one and the note is open to it. With sign-in off the line
  says so, to them and to a reader signed in to no account: anyone at the computer the gateway runs on can open it.
- A deleted note comes with no `audience`: no agent reads it, and its page offers only to restore it.
- `agents` is what the company's agents have: `edit`, or `read` for a locked note. `theirs` means they have nothing of
  their own, and only an agent working for one of the people who can open the note has anything: that person's right,
  and `read` while the note is locked. A note of a board member's shared with the operator is `theirs`, so the
  operator's agents reach it while they work for the operator and for nobody else.
- `departments` is the closed departments the note is opened to, whose agents have what `agents` says. It is left out for
  `theirs`. Only an instance owner is given the names; anybody else gets the count.
- Agents somebody stopped are not here: whoever may edit is told them apart, in `stopped`.

The page asks again on `human-notes:changed`, and, since an account can change with no event for a note, when its window
gets the focus back or it reconnects.

## Events

`human-notes:changed` `{ id, action }` goes to people who may read the note, through the feeds that already sort by reader. A
person who has just lost access is sent the note's id once, with `action: "gone"`.

## Live connection

`GET /ws/human-notes/:id`, checked for sign-in, origin and access as it opens. A person only.

- **Frames**: binary, one byte for the kind and then `y-protocols` sync, a marked update or a notice, holding an update of
  8 MB at most. The gateway sends the document's state, never stored changes. The frames, the notices and the close codes
  are written once, in `packages/gateway-events/src/human-note-frames.ts`, which both ends build on.
- **One action**: the page marks an update that holds what one input event did, or on the canvas one press from down to
  up, as what is drawn by dragging is written on the way, and only that (P5). The updates it kept
  while offline go each with its mark. The usual sync that follows them is never marked.
- **Saved**: the gateway says how many of the connection's updates are committed. Sync alone cannot say it, since a deletion
  moves no state vector. Before a close of its own it commits what it had accepted and says so.
- **Words with no place**: told in `unplaced` before the `saved` that covers the update they came in. The page offers
  nothing of a saved update by itself, so that no word is offered twice. The exception is a caption or a name, which
  `unplaced` does not carry: the page offers one the note does not hold when its `saved` arrives.
- **Words that found a place**: some or all of an `unplaced` item can turn out to be in the note, as where its typist's
  own split was on its way, or an undo brings it back. Their open pages are told in `placed`, by the item's id, what is
  still unplaced of it, and "" where that is nothing. The `unplaced` items sent on connecting are all that the gateway
  holds for the person: a page drops the others it was handed, and keeps those it made itself.
- **Who is here**: no awareness goes over. The gateway knows who is connected, and sends the whole list when the page opens
  and at each change. An agent's save shows there with the agent's name and the blocks it touched, for 6 seconds. The marks
  in the note come from the change itself.
- **Viewers**: their changes to the document are dropped, and answered with a notice. A page whose person gains or loses
  the right to edit is told.
- **Too large**: a change that makes a note bigger, past 2 MB of text or 8 MB stored, is refused with a notice, and the page
  says so.
- **Too deep**: a note's blocks go only so deep under one another. An update that takes one further is refused as too large.
  A note stored with one further down is mended as a broken tree is: the block comes up, and nothing is deleted.
- **Unreadable**: an update past what one may be made of (plan.md, P4) is refused like any other: the connection is closed
  (4400) and the page reloads. An update past 8 MB, as much as a note may be stored, is refused as too large.
- **Busy**: the database or the notes helper failed as the note was read or written. The connection is closed, and the page
  keeps its document, connects again and sends what the note lacks.
- **Worn**: a note takes 20,000 writers, one for each time a page loads it and types. The next is refused, though reading,
  restoring and the pages already writing go on. Only a copy of the note, which starts afresh, takes new ones.

| Close code | Meaning | The page |
| --- | --- | --- |
| 1009 | an update too large for the socket to read | as 4400, and says the change was too large |
| 4400 | an update was refused | loads the note afresh before it writes |
| 4401 | signed out | as everywhere in the app |
| 4403 | access was taken back | closes the note, and offers the person's own unsent words to copy |
| 4404 | deleted | the owner is told so and offered Restore. Everybody else is told what 4403 tells them |
| 4409 | the gateway speaks another version, or the note's document was replaced | reloads the app, or the note, before it writes |
| 4420 | this person, or this note, is past the time the helper gives in a minute, or this person past what it gives in ten, or their changes keep ending it | keeps the unsent words, and connects again after a minute, as often as it takes |
| 4422 | the note cannot be opened just now | says so. The saved words can still be read by search, and an earlier version restored |
| 4429 | the note can take no new writer | keeps showing it, offers a copy of the note (`POST /api/human-notes/:id/copy`) and the person's unsent words to copy |

Access is asked again for every open page of a note when its people, lock or owner change, when an account is disabled or
removed, and every 5 seconds besides (SC-010).

An upgrade that passes the origin check is taken up, and whoever may not have the note is then closed with the reason's
code, since a browser shows a page nothing of a refused upgrade. A chat, a token and a person without the note are
answered as for a note that is not there.

One person may have 32 pages open and one note 64, and one more is closed with 4420. A frame much past the largest update
ends the connection (1009) before it is read. A person is read no further while their pages together have too much
unanswered, and those of theirs furthest behind are dropped while together they hold too much unread. A connection turned
away at the upgrade is read next to nothing of.

A page is one person's from its opening and holds one document. One that has become somebody else's is closed to begin
again, and one whose document a restore has replaced is closed with 4409, before anything more is sent or taken.

An `unplaced` item is an id, a block's id where it is known, and letters its person typed, and nothing else of the note:
a person is sent their own waiting items whatever `since` they now have, and as a page of theirs closes. Letters whose
typist the records no longer name are told to whoever sent the update that found them, and kept as of no known typist:
such an item from before that person's `since` is not listed to them and cannot be dismissed by them, and no route or
notice says that anything was left out.
