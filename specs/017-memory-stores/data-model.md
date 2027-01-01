# Data Model: Memory Stores

All tables are new, in the instance database, registered in `V2_ADDITIVE_TABLES`. With memory off
they exist and stay empty, but for the row a copied session may get (`session_memory_scope`).

## Store ids

A store id is text: `company`, or `board:<department slug>`. A personal store is the board store
of the person's personal board (spec 013). Requests also accept `personal` (the acting person's)
and a bare department slug; `company` and `personal` win over departments of those names, which
stay reachable as `board:company` and `board:personal`. A project reference (`support:website`) is no
store. `board:<slug>` is always the store id, even where a department `board` has such a project.

A store's privacy is never stored here: it is the board's, read from spec 013's `board_privacy`.

## `memory_stores`

| column | type | notes |
|---|---|---|
| `id` | TEXT PK | store id |
| `namespace` | TEXT UNIQUE NOT NULL | the backend's separation key. Default `hundredfold:<32 random hex>:<id>`, made with the row, so two instances on one server never share one; an adopted bank's own for the store it was adopted into |
| `created_at` | TEXT NOT NULL | |
| `indexed_on` | TEXT | a hash of the url of the server the store's entries are put on, never the url; null before the first put (contracts/backend.md, "A changed server") |

Written on first use. No row means never used. Adopting a bank into a store that is already in use
changes its `namespace` to the bank's and, in the same transaction, treats every entry the store has
as moved: `index_ref` cleared, the `delete` of the old copy and a `put` in the new namespace queued. A store is adopted into one namespace only, and a namespace
belongs to one instance: a copied instance home must be given its own before memory is turned on there.

## `memory_entries`

| column | type | notes |
|---|---|---|
| `id` | TEXT PK | `mem_<12 hex>`, or an adopted entry's original id |
| `store` | TEXT NOT NULL | store id; the authority on membership |
| `text` | TEXT NOT NULL | 1 to 4,000 characters |
| `kind` | TEXT NOT NULL | `fact` or `log` |
| `writer_kind` | TEXT NOT NULL | `employee`, `session` (no employee), `person`, `import` |
| `writer` | TEXT | employee id or person slot |
| `session_id`, `todo_id` | TEXT | provenance. The Todo is the session's at the time of writing. The entry's project is read from it live (`projectsOfTodos`) and never stored |
| `deposited` | INTEGER NOT NULL | 1 when written as a deposit |
| `created_at`, `updated_at` | TEXT NOT NULL | |
| `version` | INTEGER NOT NULL | edit conflicts |
| `strength_base` | REAL NOT NULL | 0 to 1 |
| `strength_at` | TEXT NOT NULL | when `strength_base` was true |
| `recall_count` | INTEGER NOT NULL | |
| `last_recalled_at` | TEXT | when a session's recall last returned it, null when none has. The API's `lastUsedAt`. `strength_at` cannot say it: an edit, a restore and adoption set that too |
| `pinned_at`, `pinned_by` | TEXT | both or neither |
| `archived_at`, `archived_reason` | TEXT | `faded`, `person`, `session`, `import` |
| `moved_from` | TEXT | the store it was first written to, set by its first move. Shown only to that store's readers |
| `index_ref` | TEXT | the backend's id; null while not indexed |
| `index_state` | TEXT NOT NULL | `pending`, `indexed`, `none` (archived) |

Indexes: `(store, archived_at, created_at)`, `index_ref`, `session_id`, `todo_id`,
`(store, pinned_at)`, and `(archived_at, created_at, id, store)` for the page's newest-first list over several
stores. `memory_entries_fts` is FTS5 over `text` with external content.

A row with `pinned_at` has no `archived_at`. A person's archiving of a pinned entry takes the pin off and records
both; a session may neither archive nor edit a pinned entry (plan M12). A move to another store takes the pin off and
records `unpin` under the store it left (phase 5). A pin that comes off an entry that stays live, by a move or an unpin,
sets `strength_base` 1 and `strength_at` to then; `version` is unchanged by a pin or an unpin.

**Strength** now = `strength_base × 2^(−days since strength_at ÷ (H × min(1 + recall_count, 8)))`,
`H` = 60 for facts, 14 for logs. A session's recall of an entry (returned to it, not merely
matched) sets `base = 1`, `at = now`, `recall_count + 1`, `last_recalled_at = now`. An edit or restore sets `base = 1`,
`at = now`. The daily sweep archives unpinned entries under 0.05 with reason `faded`.

Adoption sets `strength_base` to the given strength (1 when absent) and `strength_at` to the time of
adoption, so nothing fades on arrival for being old. `lastRecalledAt` becomes `last_recalled_at`, which
strength does not read.

**Recall order**: first what the index found, by its score × (0.7 + 0.3 × strength). Then, when that
is fewer than asked or the backend is down, what the word search adds: entries with any query term,
by how many different terms they have, then the session's own project first, then newest. An index hit of
the session's own project has its score multiplied by 1.15 (plan M18). Entries still waiting to be indexed are always
word-searched: when index hits already fill the answer, those that match take at most a quarter of its last
places (rounded up), and at least one index hit stays. The word search uses at most the 8
longest different words of the query (in the query's order where they are equally long), which keeps a long
query within SC-007. No score is returned.

## `memory_index_jobs`

The outbox between the record and the backend.

| column | type | notes |
|---|---|---|
| `id` | INTEGER PK | |
| `entry_id` | TEXT | null for a delete of an unknown ref |
| `op` | TEXT NOT NULL | `put` (add, or replace the text), `delete` |
| `ref`, `namespace` | TEXT | what to delete, and where |
| `attempts` | INTEGER NOT NULL | |
| `next_at` | TEXT NOT NULL | backoff 2 s doubling to 5 min |
| `last_error` | TEXT | no entry text |
| `created_at` | TEXT NOT NULL | when the job was queued, never changed |

A job is written in the same transaction as the row it follows. A `put` reads the row when it
runs, so several edits collapse into one. A move is a `put` in the new namespace, then a `delete`
of the old ref once the new one is recorded. Archive is a `delete`; restore is a `put`.

**Order.** At most one job of an entry runs at a time, oldest first; a job that is backing off holds
back the later ones of the same entry, and only those. Four entries may be in progress at once.

- Archive, move and a change of the store's namespace clear `index_ref` in the transaction that queues the `delete`, which carries the
  ref itself. So a later `put` always adds, and never replaces a copy about to be deleted.
- A `put` notes the row's `version`, store, namespace and archived state before it calls, and checks them in the
  transaction that records the result. If they differ, the new ref is queued for `delete` when the
  entry is archived or moved or its namespace changed, and otherwise recorded with `index_state` left `pending` and another
  `put` queued.
- A `put` also notes the server it is sent to, and the store's `indexed_on` is set to it before the call.
  If `indexed_on` is another by the time the result is recorded, the row is left `pending` and another
  `put` queued: what the old server was given is not indexed on the new one.
- Deleting for good queues nothing: archiving already queued the `delete`, which carries its own ref and runs
  without the row. A `put` job that finds no row does nothing, and one in flight when its row went queues
  its new ref for `delete`.
- An archive while a first `put` is in flight has no ref to delete: the check above cleans it up.
- A crash after the backend stored a `put` and before it was recorded leaves a copy that carries our
  entry id. It is ignored, and deleted when a search meets it once the entry has another ref or is
  archived (contracts/backend.md).

## `memory_activity`

Append-only. It is the Activity tab and each entry's history.

| column | type | notes |
|---|---|---|
| `id` | INTEGER PK | the order of the rows. It never leaves the gateway |
| `ref` | TEXT NOT NULL UNIQUE | `mac_<12 hex>`, random: the `id` the API answers. A row number would tell a reader how much goes on in stores they may not read |
| `at` | TEXT NOT NULL | |
| `action` | TEXT NOT NULL | `write`, `deposit`, `edit`, `move`, `archive`, `restore`, `pin`, `unpin`, `adopt`, `delete`, `refused` |
| `entry_id` | TEXT | |
| `store` | TEXT | the entry's store, or for a refusal the store under "Refusals" below |
| `target` | TEXT | a move's other store; the store a refused request named |
| `actor_kind`, `actor`, `session_id`, `todo_id` | TEXT | `actor_kind` is a writer kind, or `gateway` for what the sweep archives |
| `rule` | TEXT | for a refusal, its code; for a write, the rule that chose the store |
| `detail` | TEXT (JSON) | `before` and `after` text for an edit; the request kind and route for a refusal. **Never refused text** |

Deleting an entry for good removes `before` and `after` from its rows and keeps the rows. In the same transaction
the entry's suggestions go, those that name it as a target included, and the full-text index is cleared of its
words. `memory_entries_fts` is created with FTS5's `secure-delete` option for that: without it the words stay in the
index's blocks, where `MATCH` no longer finds them. That is not enough alone. A word can also be the key of one of
the index's pages (`memory_entries_fts_idx`), whole where the word before it starts alike. So the same transaction
then adds a marker row to the index, at a rowid no entry has, takes it out again and runs FTS5's `optimize`, which
writes the index again, keys and all. The marker is needed because `optimize` leaves an index that is in one segment
as it is. If any step fails the entry is still there and the request says so. It reads the whole index, and the
gateway answers nothing else meanwhile: at 50,000 entries about 0.3 s where they average 300 characters, 0.6 s at
1,000, and 2 to 3 s were every one at the 4,000 maximum.

Who sees a row: readers of `store`. A row whose `store` the viewer may not read is not listed. A
`target` is named only when it is a store the viewer may read. Otherwise it reads "another store",
the same for a private store, a store of a board they are not on, and a name that is no store. A
refusal's `entry_id` is null when that entry is now in a store the viewer may not read. A
move is two rows: one under the store it left (`detail.direction` `out`) and one under the store it reached
(`in`), each with the other as `target`. An entry's history shows a viewer who may read both only the `out` row.

**Refusals** are filed under the caller's write store, or for a person the store they named or the entry's. A named
store that the caller may not read or that is no store, and an entry that is in such a store or in none, are not told
apart. Such a line holds neither the name nor the id: its `target` is "another store", its `entry_id` null, and for a
person its `store` is `company`, so the company's readers alone see it, whoever was refused. A session with no write
store files under the first private board it carries, by name, or for FR-005c under the dedicated department's store
when it carries none. `session_id` and `todo_id` in any row are null for a viewer who may not read them.

## `session_memory_scope`

| column | type | notes |
|---|---|---|
| `session_id` | TEXT PK | |
| `todo_id` | TEXT | the Todo the session started on, or null for a session that started on none |
| `todo_board` | TEXT | the department of the board that Todo was on at the pin, written with `todo_id` and never changed. Null with a `todo_id` is the company's board |
| `todo_counts` | INTEGER NOT NULL | 1 when the pin was made as the first turn started, so rule 3 takes `todo_board`; else 0, and the two columns above serve privacy and provenance alone |
| `pinned_at` | TEXT NOT NULL | set at the first turn, never changed |
| `told` | TEXT (JSON) | engine conversation id → hash of the scope it was last told, for the change notice |

`told` is an object, `{"<engine conversation id>": "<hash>"}`. The hash is the first 16 hex characters of the SHA-256 of the JSON
`[writeStore, recall, mayName]`, so a change of rule, or of a board's name, that leaves the same stores says nothing. The hash of
a marked session opens with `m:`, so a conversation that has heard it is marked is not told again what it received. An entry is
written when a turn that carried the section or the notice settles without a failure. A value that cannot be read, and a
conversation with no entry, count as not told. A turn taken while memory is off sets `told` to null. The hash of a session closed by a chat (FR-049) has `closed:` after that, so it is told when it closes and when it opens.

A session from before the feature, or one that had turns while memory was off, gets its row on its next turn, with
`todo_counts` 0. Which links count is in plan §3.1.

A copy of a session gets its source's `todo_id`, `todo_board` and `todo_counts`, never its `told`. When the source started
on a Todo that row is written with memory off too, since nothing could tell it later: the one row this table has then.

## `memory_suggestions` (phase 4)

| column | type | notes |
|---|---|---|
| `id` | TEXT PK | `mss_<12 hex>` |
| `entry_id` | TEXT NOT NULL | |
| `kind` | TEXT NOT NULL | `move`, `personal`, `duplicate` |
| `target` | TEXT | suggested store, or the entry it duplicates; null for `personal` |
| `source` | TEXT NOT NULL | `import`, `api`, `check` |
| `note` | TEXT | why, at most 280 characters. A check's never quotes the entry |
| `state` | TEXT NOT NULL | `open`, `accepted`, `changed`, `rejected`, `stale` |
| `decided_by`, `decided_at` | TEXT | |
| `created_at` | TEXT NOT NULL | the review list's order |
| `text_hash` | TEXT NOT NULL | of the entry's text when raised |

One open suggestion per entry, kind **and target**. A rejected one is not raised again while the entry's text has the same
hash; a check's that was accepted or changed is not either.
An edit, a move, an archive or a restore of the entry, by anyone or the sweep, marks its open suggestions `stale` in the same
transaction, and so a duplicate whose other entry changed. Triggers on `memory_entries` do this, so that it holds after a
rollback to a version that knows nothing of suggestions. A suggestion whose `target` store the viewer may not read is not
listed to them. Deleting an entry for good deletes its rows, and those naming it as a duplicate.

## `memory_checks` (phase 4)

What the background checks have still to look at. Triggers on `memory_entries` keep it: a new entry, and every new
`version` of one, is due again, and a deleted one has no row. Entries saved before the table was made are queued when it is.

| column | type | notes |
|---|---|---|
| `entry_id` | TEXT PK | |
| `store` | TEXT NOT NULL | the entry's |
| `personal_due` | INTEGER NOT NULL | the personal-looking check has this version to read. A private store's entry stays due, unread, until the store is shared |
| `duplicate_due` | INTEGER NOT NULL | the same for the duplicate check: live deposits, and those whose older match changed |
| `duplicate_waits` | INTEGER NOT NULL | how often a compare of this version has had to wait |
| `duplicate_at` | INTEGER NOT NULL | not to be tried before this (ms since 1970); 0 until it has waited |

Two partial indexes hold the due rows alone, so a pass with nothing to do reads no entry.

## `connector_sent_messages`

Connector routing (FR-036), not memory: who sent each chat message, so a reply can go back to them.
Written only by a connector with `addressEmployees` on, whether or not memory is.

| column | type | notes |
|---|---|---|
| `connector` | TEXT NOT NULL | the connector's id |
| `bot` | TEXT NOT NULL | the platform's id for the bot, whose message ids these are |
| `channel` | TEXT NOT NULL | the chat |
| `message_id` | TEXT NOT NULL | |
| `employee` | TEXT NOT NULL | the sender |
| `labelled` | INTEGER NOT NULL | 1 when the message is headed by the sender's display name |
| `boards` | TEXT | JSON list of the private boards its session handed on when it was sent, `[]` for none. NULL: they could not be read, so the text is not given with a reply |
| `sent_at` | TEXT NOT NULL | |

Primary key `(connector, bot, channel, message_id)`. The newest 1,000 rows of each
`(connector, bot, channel)` are kept.

## `session_chats`

The chats behind a session (FR-049), beside its people in `session_people` (spec 013). Written whether or not memory is on.
Rows are only added.

| column | type | notes |
|---|---|---|
| `session_id` | TEXT NOT NULL | |
| `chat` | TEXT NOT NULL | `chat:shared`, or `chat:<connector id>:<sender id>` for a one-to-one chat (`self` for WhatsApp's note-to-self) |
| `added_at` | TEXT NOT NULL | |

Primary key `(session_id, chat)`. A session whose source is `slack`, `discord`, `telegram` or `whatsapp` and that has no row
counts as `chat:shared`. Chat tokens travel in the same lists as people and are split off where rows are written: none is
stored in `session_people`, in a decision's `answered_behind`, or in a queued delivery's `behind` (its `chats` holds them).
So a release without this table starts on a database that has it.

## Configuration

```yaml
memory:
  enabled: false
  backend:
    type: mem0
    url: http://127.0.0.1:8888
    apiKey: ${MEM0_API_KEY}
```

`apiKey` is redacted by the existing rule for its name. A variable it names is withheld from every
child process, as the voice keys are (`G/shared/child-env.ts`). `enabled` with gateway sign-in off,
or with no `url` or `apiKey`, is a config problem and memory stays off. A change needs no restart,
but a running session keeps the tool list it started with.

Connector routing is each connector's own setting, `addressEmployees: true`, default false. Each connector also takes
`operatorId`, the operator's account id there (FR-048), with no default.
