# Data Model: Detach a Session from a Todo

## `work_item_session_detachments` (new, additive)

| Column | Type | Notes |
| --- | --- | --- |
| `id` | TEXT PK | `wid_<12 hex>` |
| `work_item_id` | TEXT NOT NULL | The Todo |
| `session_id` | TEXT NOT NULL | The detached root |
| `role` | TEXT NOT NULL | The link role at detach (`execute`, `review`, `consult`), restored on re-attach |
| `employee` | TEXT NULL | Stamped at detach, as `session_linked` stamps it |
| `created_at` | TEXT NOT NULL | ISO time |
| `created_by` | TEXT NOT NULL | `operator` or `user:<id>` (session callers are refused) |
| `stop_requested` | INTEGER NOT NULL DEFAULT 0 | 1 when the caller asked to stop the session too |
| `stopped` | INTEGER NOT NULL DEFAULT 0 | 1 once the stop actually succeeded (written after `stopSession`) |
| `reattached_at` | TEXT NULL | NULL while open |
| `reattached_by` | TEXT NULL | |

Indexes:
- `UNIQUE (work_item_id, session_id) WHERE reattached_at IS NULL`: at most one open row per pair.
- `(session_id, reattached_at)`: "is this session detached, and from what" in one read.

Registered as a required, additive table in `work-items/migrate.ts`, as `session_detachments` is.

## Changes to existing rows at detach

- `sessions.work_item_id`, `sessions.work_item_role`: set NULL (and the self-started meta key removed).
- `work_item_employee_sessions`: the (T, employee) row naming S is deleted.
- `work_item_delegation_briefs`: the (T, S) rows are deleted.
- `work_item_claims`: released when held by S.
- `work_item_runs`: S's open run on T closed `abandoned` with `error = 'detached'` (the outcome CHECK is frozen); the `session_detached` event is an evidence floor, so neither the reconciler nor recovery reads it as a failure.
- Queue rows and outbox deliveries: unstarted rows carrying only deliveries from T or its descendants are withdrawn, and their deliveries dead-lettered `todo-detached`.
- S's own delegates on T's work: `delegator_session_id = S` cleared on T's employee-session rows, plus a spec 010 `session_detachments` row S→X each, with actor `todo-detachment:<wid>`, skipped where S→X is already open, and re-attached only by actor on re-attach.

## Events (`work_item_events.kind`, free text)

- `session_detached`: `{ sessionId, employee, role, stopRequested, stopped, evidenceFloorAt? }`. `evidenceFloorAt` (= the session's last activity) is present for execute-role detaches only, and is what `latestEvidenceFloorAt` and recovery read.
- `session_reattached`: `{ sessionId, employee, role }`

Both are internal to members (like `session_linked`, they name sessions) and are named for board hooks.
