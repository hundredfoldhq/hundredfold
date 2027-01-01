# Contract: routes and the live connection

For the app. Every route asks `notes/human/access.ts` first, and a note the caller may not read answers 404 with the body of
an unknown id. "Person" means a signed-in person in the app, or the operator with sign-in off: never a chat, an app or the
remote connector.

## Routes

| Route | Who | What |
| --- | --- | --- |
| `GET /api/human-notes` | person | own notes, and those shared with them |
| `POST /api/human-notes` | person | make one: `{ title?, folder?, fromNote? }`. `fromNote` is refused to a person who may not read agent notes, and for a file FR-015 names |
| `POST /api/human-notes/preview` | person who may read agent notes | `{ fromNote }`: what cannot be carried over (FR-013). The same refusals |
| `GET /api/human-notes/:id` | who may read; a person | details, the caller's role, and the text for the first draw |
| `PATCH /api/human-notes/:id` | title: who may edit. `folder`: owner. A person | |
| `DELETE /api/human-notes/:id`, `POST .../restore` | owner, person | `?forever=1` purges a note that is in Deleted, and is answered 409 for one that is not |
| `PUT` and `DELETE /api/human-notes/:id/people/:userId` | owner, person | `{ role }` |
| `PUT /api/human-notes/:id/access` | owner, person | `{ locked?, openToCompany?, departments? }`. The last two only for an instance owner |
| `GET .../changes`, `POST .../changes/:changeId/undo` | who may read; who may edit | cut at the caller's `since` |
| `GET .../versions`, `POST .../versions/:versionId/restore` | who may read; who may edit | cut at the caller's `since` |
| `PUT` and `DELETE .../stops/:employee` | who may edit, person | stop an agent here, and let it back |
| `POST .../files`, `GET .../files/:source` | who may edit; who may read; a person | a multipart field `file`, 25 MB each, answered `{ file: { source, name, type, size } }`. Given: a file that is in the note now, or in a version the caller may see, or that the caller uploaded and the note has not been stored with yet. `source` is the block's `prop:sourceId`. Anything but a plain picture is sent as a download. With sign-in off the page fetches a file and does not link to it. One person may have 200 files and 500 MB uploaded that no note has been stored with; past that an upload is answered 429 with the reason, and a full disk 507, leaving nothing behind. What one note holds in all has no limit for now |
| `GET .../export` | who may read | a zip: Markdown, and the pictures in the note now |
| `GET /api/instruction-authors` | operator, person | jobs and hooks whose author is unrecorded or somebody else, with their names, prompts and each text's fingerprint |
| `GET /api/instruction-authors/todo/:id` | operator, person | for the Todo's page: `clear`, `unrecorded` or `somebody_else`, and for `unrecorded` the text it covers and its fingerprint |
| `POST /api/instruction-authors/:kind/:ref/own` | operator, person | `{ fingerprint }`: take one on. 409 with the text as it is now if it has changed. 409 for a Todo that somebody else is known to have written on |

Board members get the same routes, apart from `preview`, through their own router's list. `GET /api/features` tells them the
real Notes setting.

**Refused to every agent**, whatever it can read: every route marked "person". A test sends each of them as every kind of
chat.

## Events

`human-notes:changed` `{ id, action }` goes to people who may read the note, through the feeds that already sort by reader. A
person who has just lost access is sent the note's id once, with `action: "gone"`.

## Live connection

`GET /ws/human-notes/:id`, checked for sign-in, origin and access as it opens. A person only.

- **Frames**: binary, one byte for the kind and then `y-protocols` sync, a marked update or a notice, holding an update of
  8 MB at most. The gateway sends the document's state, never stored changes. The frames, the notices and the close codes
  are written once, in `packages/gateway-events/src/human-note-frames.ts`, which both ends build on.
- **One action**: the page marks an update that holds what one input event did, and only that (P5). The updates it kept
  while offline go each with its mark. The usual sync that follows them is never marked.
- **Saved**: the gateway says how many of the connection's updates are committed. Sync alone cannot say it, since a deletion
  moves no state vector. Before a close of its own it commits what it had accepted and says so.
- **Words with no place**: told in `unplaced` before the `saved` that covers the update they came in. The page offers
  nothing of a saved update by itself, so that no word is offered twice. The exception is a caption or a name, which
  `unplaced` does not carry: the page offers one the note does not hold when its `saved` arrives.
- **Who is here**: no awareness goes over. The gateway knows who is connected, and sends the whole list when the page opens
  and at each change. An agent's save shows there with the agent's name and the blocks it touched, for 6 seconds. The marks
  in the note come from the change itself.
- **Viewers**: their changes to the document are dropped, and answered with a notice. A page whose person gains or loses
  the right to edit is told.
- **Too large**: a change that makes a note bigger, past 2 MB of text or 8 MB stored, is refused with a notice, and the page
  says so.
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
| 4420 | this person, or this note, is past the time the helper gives in a minute | keeps the unsent words, and connects again after a minute |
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
typist the records no longer name are told to whoever sent the update that found them.
