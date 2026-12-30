# Data model: Notes as live pages with a canvas

New tables in `registry.db`, created beside the others. No existing table or file changes. A person is always a slot,
`@operator` or `user:<id>`, as in private boards. Times are ISO text.

## Notes

**`human_notes`**: one row for each note, kept after deletion.

| Column | Meaning |
| --- | --- |
| `id` | random, 16 characters. Never reused |
| `owner` | a person, or null when a removed account left a shared note |
| `title`, `folder` | `folder` is the owner's own |
| `open_to_company` | 1 for the operator's new notes, 0 for everyone else's |
| `locked` | 1: agents can read, not change |
| `made_from` | the agent note it was made from, or null |
| `created_at`, `updated_at`, `updated_by` | `updated_by` is shown as a name |
| `deleted_at` | set when moved to Deleted; restorable for 30 days |
| `purged_at` | set when its content is gone. The row and its people stay, to answer for chats that read it (FR-032) |

**`human_note_people`** (`note_id`, `person`, `role` read or edit, `since`): who it is shared with. Taking access back removes
the row. Giving it again sets a new `since`, which is what history is cut at.

**`human_note_departments`** (`note_id`, `department`): closed departments the owner opened it to (FR-011).

**`human_note_stops`** (`note_id`, `employee`, `by`, `at`): agents somebody stopped in this note (FR-021). Lifted by anybody
who can edit it.

## Content

**`human_note_docs`** (`note_id`, `state`): the Yjs document, with no deleted text in it.

**`human_note_updates`** (`note_id`, `seq`, `data`): changes not yet folded into `state`. Read only when a note is loaded into
memory. Never sent to anybody: they can hold deleted text.

**`human_note_reads`** (`note_id`, `revision`, `blocks`, `at`): what an agent was given, so that its save can be compared with
it. `revision` is the SHA-256 of the Markdown, the form the tools take today. `blocks` is each block's id and its Markdown.
Kept for 7 days, and the newest 50 for each note.

**`human_note_files`** (`note_id`, `sha256`, `name`, `type`, `size`): pictures and files. The bytes are in
`<home>/human-notes/<note id>/<sha256>`, and go when the note's content goes. A copied block copies the file.

## History

**`human_note_changes`** (`id`, `note_id`, `by`, `session_id`, `started_at`, `ended_at`, `kind`, `blocks`, `record`,
`undone_by`): `by` is a person or an agent's name. `kind` is edit, undo, restore or made. `record` is what undo needs: ranges
put in, pieces taken out with their place, values replaced.

**`human_note_versions`** (`id`, `note_id`, `at`, `state`): compressed. One is kept before a restore, when access is given,
and at most every 10 minutes while the note is changing.

**Who sees what**: the owner sees everything. Anybody else sees versions kept, and changes started, from their `since` on.
Giving access ends every change still being typed, so none has text in its record from before.

**Dropping**: changes and versions go after 90 days, except the newest 50 versions of each note.

## Who wrote the instructions

**`text_authors`** (`kind`, `ref`, `person`, `at`, `fingerprint`): `kind` is todo, cron, board_hook or calendar_hook. A row
for everybody who wrote or edited it. When an agent wrote it, a row for everyone behind its chat. If the newest fingerprint
is not that of the text now, the file was changed by hand and the author is `unrecorded`. The rows are never in the job's or
hook's own file, which anybody with a shell could write.

**Taking one on** replaces the rows with the account that clicked, for the fingerprint of the text it was shown. It records
the account and never `@operator`: before the operator is confirmed every owner counts as the operator, and another owner's
click must not become the operator's later. With sign-in off there is no account, and it is `@operator`. For a Todo the
fingerprint covers the title, the body and each comment with no recorded writer; rows of known writers stay.

A Todo's rows from before an edit still count for a chat that started before it. Comments need no rows: their authors are
kept already (`work-items/comment-meta.ts:84`), and a deleted comment keeps its row there.

**`session_instruction_people`** (`session_id`, `person`): people behind a chat only through the text it was started or fed
with. Written by the functions that write `session_people`. A chat that has no `session_people` row has no clean list here
either.

## Marks

**`session_note_marks`** (`session_id`, `note_id`, `first_at`, `last_at`): the chat received something of this note. Only
added to. A remote connector hands it on for one hour after `last_at`.

## Search

**`human_notes_fts`**: FTS5 over title and text, canvas text included, kept in the same transaction as the document. Only a
query that already has the list of notes the reader may read is run against it.

## States of a note

```text
live ──delete──> deleted ──30 days, or "delete for good"──> purged (a row with its people, no content)
  ^                 │
  └────restore──────┘
```

**An account is removed**: its unshared notes are purged. A shared note loses its owner, stays with its people, and is purged
when the last of them goes. **An account is disabled**: nothing changes here; the access module stops answering for it.
**The operator's account is confirmed or handed over**: nothing changes here either, because `@operator` is worked out when
asked, as for private boards. **An owner is made a board member**: `open_to_company` becomes 0 and department rows go.
