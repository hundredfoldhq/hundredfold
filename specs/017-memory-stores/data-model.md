# Data Model: Memory Stores

All tables are new, in the instance database, registered in `V2_ADDITIVE_TABLES`. With memory off
they exist and stay empty.

## Store ids

A store id is text: `company`, or `board:<department slug>`. A personal store is the board store
of the person's personal board (spec 013). Requests also accept `personal` (the acting person's)
and a bare department slug; `company` and `personal` win over departments of those names, which
stay reachable as `board:company` and `board:personal`.

A store's privacy is never stored here: it is the board's, read from spec 013's `board_privacy`.

## `memory_stores`

| column | type | notes |
|---|---|---|
| `id` | TEXT PK | store id |
| `namespace` | TEXT UNIQUE NOT NULL | the backend's separation key. Default `hundredfold:<id>`; an adopted bank's own for the store it was adopted into |
| `created_at` | TEXT NOT NULL | |

Written on first use. No row means never used.

## `memory_entries`

| column | type | notes |
|---|---|---|
| `id` | TEXT PK | `mem_<12 hex>`, or an adopted entry's original id |
| `store` | TEXT NOT NULL | store id; the authority on membership |
| `text` | TEXT NOT NULL | 1 to 4,000 characters |
| `kind` | TEXT NOT NULL | `fact` or `log` |
| `writer_kind` | TEXT NOT NULL | `employee`, `session` (no employee), `person`, `import` |
| `writer` | TEXT | employee id or person slot |
| `session_id`, `todo_id` | TEXT | provenance. The Todo is the session's at the time of writing |
| `deposited` | INTEGER NOT NULL | 1 when written as a deposit |
| `created_at`, `updated_at` | TEXT NOT NULL | |
| `version` | INTEGER NOT NULL | edit conflicts |
| `strength_base` | REAL NOT NULL | 0 to 1 |
| `strength_at` | TEXT NOT NULL | when `strength_base` was true |
| `recall_count` | INTEGER NOT NULL | |
| `pinned_at`, `pinned_by` | TEXT | both or neither |
| `archived_at`, `archived_reason` | TEXT | `faded`, `person`, `session`, `import` |
| `moved_from` | TEXT | the store it was first written to, set by its first move |
| `index_ref` | TEXT | the backend's id; null while not indexed |
| `index_state` | TEXT NOT NULL | `pending`, `indexed`, `none` (archived) |

Indexes: `(store, archived_at, created_at)`, `index_ref`, `session_id`, `todo_id`,
`(store, pinned_at)`. `memory_entries_fts` is FTS5 over `text` with external content.

A row with `pinned_at` has no `archived_at`.

**Strength** now = `strength_base × 2^(−days since strength_at ÷ (H × min(1 + recall_count, 8)))`,
`H` = 60 for facts, 14 for logs. A session's recall of an entry (returned to it, not merely
matched) sets `base = 1`, `at = now`, `recall_count + 1`. An edit or restore sets `base = 1`,
`at = now`. The daily sweep archives unpinned entries under 0.05 with reason `faded`.

**Recall order**: backend score × (0.7 + 0.3 × strength).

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

A job is written in the same transaction as the row it follows. A `put` reads the row when it
runs, so several edits collapse into one. A move is a `put` in the new namespace, then a `delete`
of the old ref once the new one is recorded. Archive is a `delete`; restore is a `put`.

## `memory_activity`

Append-only. It is the Activity tab and each entry's history.

| column | type | notes |
|---|---|---|
| `id` | INTEGER PK | |
| `at` | TEXT NOT NULL | |
| `action` | TEXT NOT NULL | `write`, `deposit`, `edit`, `move`, `archive`, `restore`, `pin`, `unpin`, `adopt`, `refused` |
| `entry_id` | TEXT | |
| `store` | TEXT | the entry's store, or for a refusal the caller's write store |
| `target` | TEXT | a move's destination; the store a refused request named |
| `actor_kind`, `actor`, `session_id`, `todo_id` | TEXT | |
| `rule` | TEXT | for a refusal, its code; for a write, the rule that chose the store |
| `detail` | TEXT (JSON) | `before` and `after` text for an edit; the request kind and route for a refusal. **Never refused text** |

Who sees a row: readers of `store`, and for a move readers of both sides see both names. A
`target` the viewer may not read is shown as "a store you cannot see", and a row whose `store` the
viewer may not read is not listed. A row about an entry in a private store is seen by that store's
readers only.

## `session_memory_scope`

| column | type | notes |
|---|---|---|
| `session_id` | TEXT PK | |
| `todo_id` | TEXT | rule 3's Todo, or null for a session that started on none |
| `pinned_at` | TEXT NOT NULL | set at the first turn, never changed |
| `told` | TEXT | hash of the scope the session was last told, for the change notice |

A session from before the feature gets its row on its next turn, from its earliest
`session_linked` event with role `execute` and a `via`, if that came before its first turn.

## `memory_suggestions` (phase 4)

| column | type | notes |
|---|---|---|
| `id` | TEXT PK | `mss_<12 hex>` |
| `entry_id` | TEXT NOT NULL | |
| `kind` | TEXT NOT NULL | `move`, `personal`, `duplicate` |
| `target` | TEXT | suggested store, or the entry it duplicates |
| `source` | TEXT NOT NULL | `import`, `api`, `check` |
| `note` | TEXT | why, at most 280 characters |
| `state` | TEXT NOT NULL | `open`, `accepted`, `changed`, `rejected`, `stale` |
| `decided_by`, `decided_at` | TEXT | |

One open suggestion per entry and kind. A rejected one is not raised again unless the entry's text
changes. It is stale when the entry is archived or moved by someone else.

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
