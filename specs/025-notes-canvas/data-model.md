# Data model: Notes as live pages with a canvas

New tables in `registry.db`, created beside the others. No existing table or file changes. A person is always a slot,
`@operator` or `user:<id>`, as in private boards. Times are ISO text.

## Notes

**`human_notes`**: one row for each note, kept after deletion.

| Column | Meaning |
| --- | --- |
| `num` | the row's number, which the search index goes by. It never leaves the gateway |
| `id` | random, 16 characters. Never reused |
| `owner` | a person, or null when a removed account left a shared note |
| `title`, `folder` | `folder` is the owner's own |
| `open_to_company` | 1 for the operator's new notes, 0 for everyone else's |
| `locked` | 1: agents can read, not change |
| `made_from` | the agent note it was made from, or null |
| `created_at`, `updated_at`, `updated_by` | `updated_by` is shown as a name |
| `deleted_at` | set when moved to Deleted; restorable for 30 days |
| `purged_at` | set when its content is gone. The row and its people stay, to answer for chats that read it (FR-032) |
| `words_behind` | 1 while the search index may lack something stored; the words are read when the note is next open |
| `doc_number` | goes up when a version is restored over a note that could not be opened; a page with an older one reloads before it writes |
| `has_canvas` | 1 if the canvas has cards or shapes of its own, read off the document with the words |

**`human_note_people`** (`note_id`, `person`, `role` read or edit, `since`): who it is shared with. Taking access back removes
the row. Giving it again sets a new `since`, which is what history is cut at.

**`human_note_departments`** (`note_id`, `department`): closed departments the owner opened it to (FR-011).

**`human_note_stops`** (`note_id`, `employee`, `by`, `at`): agents somebody stopped in this note (FR-021). Lifted by anybody
who can edit it.

**`human_note_app_starts`** (`note_id`, `person`, `app`, `path`, `at`): the pages of custom apps, other than an app's first,
that somebody pressed Start for in this note (FR-048). One row for each. `person` is the account that pressed, as for
taking a text on (below), and `@operator` only where there is no account: with sign-in off, or from a paired browser. A row
counts for exactly the one it names, so paired browsers share theirs, with each other and with what was pressed while sign-in
was off. It counts for both views of the app at that path. The newest 200 of one person in one note are kept. Written in one
transaction with the check that the person may read the note. They are not copied with a note, are in no history, and no agent
reads or writes them.

A press counts only if it was made since its person last came to have the note, so what took the note from them in between
need not have cleared anything. It is judged as it is read, from times that are kept already:

| How they have the note now | The press must be later than |
| --- | --- |
| It is their own | nothing: they have had it from the start |
| It is shared with them | their `since` in `human_note_people`, which is new each time it is shared with them again |
| It is the operator's, and their account stands for the operator | `calendar_operator_account.chosen_at`, which every confirmation, hand-over, recovery and unset moves, and `users.updated_at` of their account, which a change of role moves |
| With no account (`@operator`) | the same `chosen_at`, where there is one |

Of several that hold, the earliest time counts. With an account, `updated_at` also moves with its name, its password and when it
is switched off or on, so in the operator's notes an app may ask once more than it must. In somebody's own notes and those shared
with them, a disabled account that is enabled again still has its presses. Rows go when the note is moved to Deleted or purged,
when a share ends and when the account is removed. All but the first only tidy.

## Content

**`human_note_docs`** (`note_id`, `state`): the Yjs document, with no deleted text in it. No more than 8 MB from what pages
and saves write (plan.md, P4). Deleting is never refused, and splits what is there, so deletions alone can take it past that,
by about an item for each character or list entry it held.

**`human_note_updates`** (`note_id`, `seq`, `data`): changes not yet folded into `state`, as the document emitted them and not
as they came in. A row holds what was written in one go, or, where that was much, a part of it. Read only when a note is loaded into
memory. Never sent to anybody: they can hold deleted text.

**`human_note_reads`** (`note_id`, `revision`, `blocks`, `at`): what an agent was given, so that its save can be compared with
it. `revision` is the SHA-256 of the Markdown, the form the tools take today. `blocks` is the record `readNote` makes
(`notes/human/markdown/read.ts`), as JSON:

| Key | What it holds | 1,000-block note |
| --- | --- | --- |
| `revision`, `markdown` | what the agent was given | 74 kB |
| `page`, `cards` | which block starts on each line of the page, and of each card's text | 21 kB |
| `texts` | by block, table cell or canvas element: the words and the Yjs ids of their characters, as runs, so that a change lands on those very characters however much was typed round them | 160 kB |
| `tables` | a table's row and column ids, in order | by its tables |
| `blocks` | the id of every block there was, which tells what somebody has added since | 15 kB |
| `files` | each picture's and file's address, source and name, so that one removed since can be put back | by its pictures and files |
| `titles` | each caption and file name exactly as stored | by its pictures and files |
| `listed` | the Yjs id of the entry that listed each block under its parent, which says where a block that is gone had stood | 34 kB |
| `arrows` | each arrow's id, ends and label | by its arrows |

In all about 305 kB for a note of 1,000 blocks, a little over four times its Markdown.
Kept for 7 days, and the newest 50 for each note.

**`human_note_copies`** (`note_id`): the copies of notes being made. One still here when the gateway starts was stopped part
way, and the new note is cleared with everything kept for it.

**`human_note_files`** (`note_id`, `sha256`, `name`, `type`, `size`): pictures and files. The bytes are in
`<home>/human-notes/<note id>/<sha256>`, and go when the note's content goes. A copied block copies the file. One that was taken out of
the note is given only to somebody who may see a version that has it. `sha256` is hex here. A block's `prop:sourceId`, and the
address of the file, are the editor's own name for the same hash: base64 that is safe in an address, with its padding.
`type` is read from the bytes.

**`human_note_sources`** (`note_id`, `sha256`, `present`): every file the note has been stored with, and whether it is in it
now. Read off the document with the note's words for search and written with them, so it can be a moment behind what is
stored; while it may be (`words_behind`), none of the note's uploads are dropped. Whatever is about to give somebody
access to a note first brings the list up to date (`recordFiles` of the live note), and gives it only once that is done.

**`human_note_uploads`** (`note_id`, `sha256`, `person`, `at`): who has uploaded a file the note has not been stored with
since. They alone are given it until then. A row goes when the note is stored with the file, or after a day. A file no note
was ever stored with goes with its last row. The rows of one person are what is counted against the most they may have
waiting (contracts/gateway.md).

## History

**`human_note_changes`** (`id`, `note_id`, `by`, `session_id`, `started_at`, `ended_at`, `kind`, `blocks`, `shown`,
`undone_by`, `version_id`, `undoes`): `by` is a person or an agent's name. A change still being typed has no `ended_at`, and its row is written in
the same transaction as its updates. `kind` is edit, undo, restore, made, repair or late. `shown` is 0 for what the history
keeps but never lists.

**`human_note_records`** (`num`, `note_id`, `change_id`, `size`, `trace`, `record`, `since`): the records of a change, in the order
`num`. While a change is open each update leaves a small record of its own, written with it: what that update did, without
`before`. When the change ends, the one record of all of it replaces them, in one transaction, keeps the place of the
last of them, and notes in `since` where the first stood. An undo reads every other record from there on: what others did
to the change's words while it was still being typed is among them. So a gateway or a helper that stops in the middle of a change leaves it as its small records: it is shown and
undone like any other, but not put back exactly, and the answer to its undo says so. A refused or discarded update leaves no
record. `size` is the record's, unpacked. `trace` is the same record with every word and value taken out, which is what
late words read: who typed which ids, what was taken out, where copies went, and the elements drawn.

A long change that a stop left has a record for every update. An undo takes neighbouring records that only put
characters or blocks in, or only took characters out of texts, back as one, and leaves out what was typed and then
erased again among them, unless a restore or an undo has copied it since. That takes back what one record at a time
does. The differences: a block with no words in it or under it may be left or gone where it would not have been, and
nothing is said of words that were typed and erased. Where too much is left to take back even so, for the size of the
note, the change is refused as `large`, as below; so is one that has all but used up the helper's time and is not yet taken
back. An undo's own records are not counted, so that what could be taken back can be put again. A version of the
note is kept before such a change is taken back, and before that is: where putting it again is refused all the same,
that version is the way back.

Both are packed as a number for their shape, then the deflated bytes of the value, which keeps `undefined`, `NaN`, the
infinities and `-0` as they were, as an undo compares exactly. One with a number this gateway does not know, as an older
gateway finds after a newer one's backup, counts as not recorded: its change is shown and cannot be undone, and the note
loads all the same. Bytes and big integers are never in a note.

**What cannot be recorded** is accepted all the same, and the history says so. Its change is shown, cannot be undone, and
names in `version_id` a version of the note as it was just before, so there is always a way back. None of the rest of an
open change is recorded once a part of it could not be: half a record is never undone, and the next change starts afresh.
One such version is kept for an open change, and one mark in `human_note_records` (one zero byte), which is moved to the end
with each further part. An undo of an earlier change needs every record made since; where one is marked missing, or cannot
be read, it is refused and names the version kept before that. The same mark is left by a restore over a note that cannot
be opened, so that nothing from before it is taken back.
An undo that is more than can be taken back at once, or that the recorder gives up on, is refused as `large` with the
note untouched, and names the newest version from before the change.

A record is what undo needs: ranges put in, pieces taken out with their place, values replaced, where text was copied by a split, a join or a change of kind,
and text that was taken out and came back. To put a change back exactly, it also holds `before`: what the change altered as it
was (a character the note or the record still holds is named by its id only), a print of how it left the same things (the
ids and formatting of their characters, a hash of the rest, and for a block it altered the keys that lead to each), and the
children each list gained and lost, with their nearest siblings. `before` is absent once somebody else has written in what the change altered. `stated` marks a record whose copies
were said by code, as an undo's, a restore's and a repair's are. For words that arrive late, `gone` lists for each text
taken out its ids in order, which were erased already and which are format marks, without what they held, and where two people typed at one spot what
each was typed between, so that the order is the one every page has; `carried` names copies made afterwards of
words the change took out without its writer having seen them, which an undo follows but does not count as the change's own,
and a record that names any keeps no `before`. Three more are read by late words alone, and an undo does not follow them:
`moved`, for each action what it took out and wrote again, where the record itself has no copy; `same`, late
characters that were not written because the note had them under the id named; and `forwarded`, the ids the gateway wrote
for late words. `twins` are kept for erasures to come: each time the gateway took a second copy of a word out, the ids it
took and the ids that stayed, with when. Where the typing or erasing is what arrived late, what carries it over is
part of the sender's change: it is in that record, its copies with the change's own, and is shown and undone with it.
Where the replacement arrived late, the write that puts the words it took out unseen in place is kept out of the
history, as a repair is, and cannot be undone; words the same change had itself put there are part of it. A record that holds only these is kept, not shown in the
history, and cannot be undone. A repair is the gateway mending a broken block tree by itself: its `by` is `nobody`,
it is kept because later undos need its record, which says the old and the new reference of what it listed anew, it is never
shown in the history and it cannot be undone.

Words are late only where their sender cannot be shown to have seen the replacement. They have seen it where their own
Yjs writer wrote it, where something that writer had written by then names what its author wrote no earlier, or where
the one action the update holds deletes it. Words that can be seen where they were typed then stay there. Where nothing
shows it, as when somebody undoes after another has split, joined or moved the same text, they are taken as late.

**A word is in the note once** through anything the gateway does. A page that splits, joins or turns a block takes its
characters out and writes them again. The two halves are put together from what the update itself names as deleted and the order
kept of the text, the end of one against the end of the other, and only characters that can be read on both sides and are
equal are taken for the same. What the note has already is not written again, unless it can be seen where it was typed.

The gateway takes a word out of the note for one of two reasons. It is the other copy of a word: then it goes only if the first
can be seen in the note once all else is written, and is the same there. Or somebody erased it without having seen where it had
gone. An action says that by itself, and a letter erased so is an erasure like any other. A page's answer to a sync names all
that was ever deleted, so there it counts only where nothing the page had heard of explains it, and the letter is offered to
whoever typed it, unless the same answer brings its words again. A word that answer brings is taken for moved only if it
brings all of it, or a stretch of two letters or more of it, whatever else it brings: nothing less takes letters out of
what is offered.

Somebody who saw a word twice may erase one copy after the gateway has taken out the other, and so lose both without being
told. An erasure that leaves nothing of what stayed of such a pair, or of a copy of it, is offered to its typist too: where
it comes with what a page had on connecting, or within 5 seconds of the gateway taking the other copy out. Nobody meant
to erase the last of two, so letters of it that turn up in other words brought at the same time do not count as the word:
it is left out only where a stretch brought is that word or a piece of it, or where what holds it, in one stretch or at the
end of one and the start of another, is made only of what the update takes out. A page that connects again with nothing of its own changes
nothing, whenever it last heard of the note, and neither does one that sends again what the note has. At the end each word that
came or was taken out unseen is in the note, about to be written, or offered.

In the note is what somebody looking at it can see, not what only hangs in a block that nothing
lists or a cell of no row. A late word may still be put beside its neighbours in a block that nothing lists for the moment, as
while its parent changes kind, but not because the gateway paired something with it.
Whatever cannot be told for certain is written or
reported: a word may then show twice, and none is left out for a likeness. A page that says falsely what it moved can do
no more than it could by editing. What is looked up for this is counted, and past a limit every late word is a new one.

**Known limits.** Where two people change one paragraph's kind and split or join it at the same moment, each page writes its
words again and they can show twice. So can words that somebody brings back by undoing a change or an erasure, where another
person's split, join or change of kind of them was on its way. Nothing is lost, and both stay, as each is what somebody did.
And a word offered back can be one the note has: where its letters were written again in among others, no record need tie
the new ones to the old, and then the word is offered, and not withdrawn, sooner than risk losing it.

In each of these nobody's words are lost and only the warning is missing:

- Where a change took a block out and brought it back while others were typing in it, undoing it can bring back letters somebody has erased since, without saying so.
- A block moved in two steps, out and then in, into or within a block whose kind also changed, stays where the change put it, and undo does not say so.
- Where a change too large to record split a paragraph, words that arrive late for the part that moved stay where it was
  cut, and their typist is not told.

**Large changes.** A change too large to record is kept, and history says it cannot be undone by itself. Taking back a
change that is too large is refused, with nothing written. A version too large to put back is refused, with nothing
changed. Words that arrive late for a block that such a change removed are reported to their typist. Where one update
brings very much that is late, none of that is put elsewhere: what the note does not hold is reported to its typist.

**`human_note_versions`** (`id`, `note_id`, `at`, `state`, `parts`, `files`): compressed. One is kept before a restore, when access
is given (after the tidying, below), before the first change once the newest is 10 minutes old and the note has changed
since, so that the end of each sitting is kept, and before what cannot be recorded. That last one is made of the stored
bytes as they are, several updates whose lengths are in `parts`, so it needs nothing of the helper. Stored bytes may still
hold words since removed, so a version is never sent to anybody as it is stored: it is read into a document first, and what
is given comes from that.
`files` are the hashes of the files the version holds, read off its document with the words; for one made of stored bytes,
which nothing can read them off, those the note is recorded as having. Whoever may see a version may have its files.

**`human_note_unplaced`** (`id`, `note_id`, `person`, `session_id`, `block`, `text`, `typist_known`, `units`, `at`): late words
that could not be put anywhere, written with their update. Each is given to whoever typed it, and to nobody else, while
they may read the note, until they dismiss it. Where nothing says who typed it (`typist_known` 0) it is whoever sent the
update's, and is theirs only while it is no older than their `since`. Where an action of theirs then deletes some of those
characters, as a split or a join that was already on its way does before writing them again, they leave the row with that
update, and the row goes once none is left. So do those the note has again, whoever brought them back: by a move, an undo or
a restored version. `units` are the ids of the characters in `text`, by which this is told, after a restart too. They are
never sent to a page or given by a route. A row may list none, where it is not known which characters they are, and then it
stays until it is dismissed. An open page is not told of any of this. They go when the note is purged. No release has had
the table without this column: a database that an unreleased build made so is not opened.

**`human_note_replaced`** (`note_id`, `at`, `part`, `data`): what was stored of a note that could not be opened, kept when
a version was restored over it. No version can be made of what cannot be loaded, so without this a wrong restore would
lose it. Nothing reads these yet: they are there so that a wrong restore can be put right by hand. They are never sent to
anybody and never searched, and go after 90 days, or at once when the note is purged.

**Taking a change back** is done once: while `undone_by` names an undo that stands, asking again writes nothing and
answers with that one. An undo of an undo puts the first change in effect again and clears its `undone_by`, and so on down
the chain by `undoes`. An undo with nothing left to take back makes no change.

What a change took out may be in the note again, by a restore or an earlier undo. Those words are not brought back a second
time: they are known by the copies every record states, so an undo is sent the traces of the records made before the change
too. Once the records that say so have been dropped, this is no longer known.

**Who sees what**: the owner sees everything. Anybody else sees versions kept, and changes started, from their `since` on;
an older one is answered as one that does not exist. Records are never sent to anybody.

**Giving access** (`cut`) happens in one turn of the note: the tree is waited for, every change still being typed ends, so
that none has text in its record from before, formatting that marks nothing is taken out (a mark set and set again with no
character in between keeps its value, a link's address say), and a version is kept of what is left. Only then is the
`since` stored. If the helper has failed or is starting, it is tried once more and then refused as `busy`, and nobody is
given access; if the person sharing or the note is past its time, it is refused as `spent`. The last thing before the
`since` is stored is bringing the note's list of files up to date. A note that is closed has no document anybody can open,
so nothing can take out of it what the new reader must not get: it is refused as `closed` until the note opens again, by
itself or by a version being restored over it. That version has its marks that mark nothing taken out before it is stored,
and the restore brings the list of files up to date before it answers. The `since` is later than every change's start and
every version made so far, whatever the clock says. Taking access away waits for none of this.

**Dropping**: changes and versions go after 90 days, except the newest 50 versions of each note. A change past its time is
listed no more; records of it that an undo of a newer change reads are kept until that one goes, so that nothing is taken
back without every record made since.

## Who wrote the instructions

**`text_authors`** (`kind`, `ref`, `person`, `at`, `until`, `fingerprint`): `kind` is todo (title and body), comment, project
(name and description), series, cron (name and prompt), board_hook or calendar_hook (the same). A row for everybody who wrote or edited it. When an agent
wrote it, a row for everyone behind its chat, for notes (plan.md, P7). The rows are never in a job's or hook's own file, which
anybody with a shell could write.

- **On a write**: if the text as it was does not match the newest fingerprint, or has none, `unrecorded` is added first. Then
  the writer, only if the text changed.
- **On a read**: if the text now does not match the newest fingerprint, or has none, `unrecorded` counts as well.
- **Rows are never removed.** `until` is set only by taking the text on. A chat that started before `until` still counts the
  row.
- **Made by the gateway**: a cron job's Todo and a repeating Todo's occurrence get the writers of their source who count at
  that moment, not rows closed by `until`, with a fingerprint of the Todo's own text. A Todo from a
  calendar event or a custom app gets `unrecorded`.
- **Comments from before this table**: the account that wrote it, if that was kept (`work-items/comment-meta.ts:84`) and the
  comment was never edited. Otherwise `unrecorded`.
- **A deleted comment** counts for a chat that started before it was deleted, and for no other.

**Taking one on** sets `until` on the rows there are, and adds the account that clicked, for the fingerprint of the text it was
shown. It records the account and never `@operator`: before the operator is confirmed every owner counts as the operator, and
another owner's click must not become the operator's later. With sign-in off there is no account, and it is `@operator`.

For a Todo it covers the title and body, the comments that are there now, and its project's name and description, each only
where the writer is `unrecorded`. If any of them has a known writer who is somebody else, it is refused. A chat that had already
started is not changed by it: it may have read a comment that is gone and could not be shown.

**`session_note_people`** (`session_id`, `person`, `at`): everybody behind a chat, for notes, apart from the writers of the Todo
it works on now. Rows are only added. Written beside `session_people` by the same functions, from an argument they must be
given, and before the early return for a personal agent's chat. The gateway's own words add `nobody`. No rows means
`unrecorded`, and the first write to such a chat adds `unrecorded` too. `at` moves forward each time somebody is added again.

The remote connector's one lasting chat starts its list from its verified email, as it starts `session_people`. The email always
counts. Anybody else on that chat counts for one hour after `at`, the time its marks are handed on for
(`calendar/privacy/marks.ts:15`): in every other chat the way back is a new chat, and this one has none. What it starts or
messages in that hour gets them in full, and keeps them.

**`session_note_copies`** (`session_id`, `source_id`): what a chat is a copy of, written in the copy's own transaction. A copy
can what its source can (FR-031), and nothing else records the source. A chain of copies is followed to the first source. A
copy whose source cannot be found (removed, or copied before this table, which its session key tells) reaches nothing through
its person, and open notes are judged by its own record.

**`session_note_starters`** (`session_id`, `starter_id`): the chat that started this one, kept where the chat is recorded under
another (a spawn or a delegation may name the parent), in the transaction that makes the session. Such a chat can no more
than either: it is judged through both, as far back as each goes.

## Marks

**`session_note_marks`** (`session_id`, `note_id`, `first_at`, `last_at`): the chat received something of this note. Only
added to. A remote connector hands it on for one hour after `last_at`.

## Search

**`human_notes_fts`**: FTS5 over title and text, canvas text included, kept in the same transaction as the document. A row's
`rowid` is the note's `num`, so that one note's row is found without reading the whole index. A table's own unnamed rowid
would not do: VACUUM may renumber it. Only a query that already has the list of notes the reader may read is run against it.

## States of a note

```text
live ──delete──> deleted ──30 days, or "delete for good"──> purged (a row with its people, no content)
  ^                 │
  └────restore──────┘
```

**An account is removed**: its unshared notes are purged, and so are those in Deleted, which only it could open or restore. A
shared note loses its owner, stays with its people, and is purged when the last of them goes. **An account is disabled**: nothing changes here; the access module stops answering for it.
**The operator's account is confirmed or handed over**: the notes do not change either, because `@operator` is worked out when
asked, as for private boards. Presses on Start from before it do not count after it (`human_note_app_starts`).
**An owner is made a board member**: `open_to_company` becomes 0 and department rows go.
