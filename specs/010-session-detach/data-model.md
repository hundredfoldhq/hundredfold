# Data Model: Session Detach

## `session_detachments` (new, additive)

Created by its own module with `CREATE TABLE IF NOT EXISTS`, following the precedent of
`work_item_child_settles`. No column is added to `sessions`.

| Column | Type | Notes |
| --- | --- | --- |
| `parent_session_id` | TEXT NOT NULL | the session that stopped listening (`P`) |
| `child_session_id` | TEXT NOT NULL | the child it stopped listening to (`C`) |
| `created_at` | TEXT NOT NULL | ISO time of the latest detach |
| `created_by` | TEXT NOT NULL | `session:<P>`, `operator`, or `creation` (from `notifyParent: false`) |
| `reattached_at` | TEXT | null while active |
| `reattached_by` | TEXT | `session:<P>` or `operator` |
| `suppressed` | INTEGER NOT NULL DEFAULT 0 | wakes suppressed while this row was active, cumulative |

- Primary key `(parent_session_id, child_session_id)`.
- Index on `(parent_session_id) WHERE reattached_at IS NULL`, for the fast path.
- Index on `(child_session_id)`, for the child's read and for deletion.
- **Active** means `reattached_at IS NULL`.
- A re-detach after a re-attach updates the same row: `created_*` gets the new values, and `reattached_*` is set back to null.
- Rows are deleted only when either session is deleted.

## Suppression records (existing tables, new values)

- `callback_deliveries.status = 'dead_lettered'` (as the stopped-session path writes it), with the dead-letter reason `detached`.
- `work_item_child_settles.outcome = 'detached'`.
- A withdrawn queue item takes the status the stopped path gives a dropped item. Its deliveries are dead-lettered `detached`.

## Session read (derived)

- `detachments: Array<{ childSessionId, createdAt, createdBy, suppressed }>`: the active rows where this session is the parent.
- `parentDetached: { parentSessionId, createdAt } | null`: an active row where this session is the child and the parent is its reporting parent.
