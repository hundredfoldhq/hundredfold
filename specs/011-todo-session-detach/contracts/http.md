# HTTP contract: Todo session detach

All bodies JSON. Authority: the operator only. The department scope gate only ever sees session
callers, so there is no department-scoped human caller to admit. Session callers are refused
(403): agents cannot detach in this version, and a detached session must not re-attach itself.
Board members are closed by construction (the member router has no route for these paths). An
unknown Todo answers 404 before the authority check, so a scoped caller cannot tell which Todo
ids exist.

## `POST /api/work-items/:id/sessions/:sessionId/detach`

Body: `{ "stop"?: boolean }`

| Status | When | Body |
| --- | --- | --- |
| 200 | Detached | `{ workItemId, sessionId, detached: true, alreadyDetached: false, stopRequested: boolean, stopped: boolean, stopError?: string, withdrawnQueueItems: number }` |
| 200 | Already detached (checked before the root check) | `{ workItemId, sessionId, detached: true, alreadyDetached: true, stopRequested: false, stopped: false, withdrawnQueueItems: 0 }` |
| 400 | Bad id, or `stop` not a boolean | `{ error }` |
| 403 | Caller may not dispatch the Todo | `{ error }` |
| 404 | Todo or session not found | `{ error }` |
| 409 `NOT_A_ROOT` | The session is not linked to this Todo | `{ error, code }` |
| 409 `STOP_CHOICE_REQUIRED` | `stop` omitted and the session's effective status is running, waiting, idle with background work, or interrupted with a restart resume pending | `{ error, code, sessionId, status }` |

## `POST /api/work-items/:id/sessions/:sessionId/reattach`

| Status | When | Body |
| --- | --- | --- |
| 200 | Re-attached | `{ workItemId, sessionId, reattached: true, alreadyAttached: false, employeeSession: boolean }` |
| 200 | Already attached | `{ workItemId, sessionId, reattached: true, alreadyAttached: true, employeeSession: boolean }` |
| 403, 404 | As above (session callers 403) | `{ error }` |
| 409 `NOT_DETACHED` | No detachment (open or closed) of this session from this Todo | `{ error, code }` |
| 409 `REATTACH_CONFLICT` | Another live session of the same employee works the Todo (`sessionId`: the other) | `{ error, code, sessionId }` |
| 409 `ANCESTOR_DETACHED` | The session is still detached from a Todo above this one (`sessionId`: this session; `workItemId`: that ancestor; `error` names it) | `{ error, code, sessionId, workItemId }` |
| 409 `department-boundary` (or any other refusal of the link rule) | A department or scope rule refuses the link: answered exactly as linking answers it, unchanged | as the link rule answers |
| 409 `SESSION_LINKED_ELSEWHERE` | The session now carries another Todo | `{ error, code, workItemId: <the other> }` |

## Changed: `GET /api/work-items/:id/sessions?tree=1`

Adds:

```ts
detached: Array<{
  node: SessionTreeNode            // the root, expanded like any root; children included
  detachment: { createdAt: string; createdBy: string; stopped: boolean; role: WorkItemLinkRole }
}>
dispatch:
  | { allowed: true }
  | { allowed: false; code: string; sessionId?: string; reason: string }
```

`dispatch` runs the refusals Dispatch makes before spawning (sticky status, hold, start date,
existing execution, claim holder), read-only; not the Dispatcher employee preflight. Codes are
the ones `POST /dispatch` answers with. `totals` count live nodes only. Department-scoped callers
get `detached` bounded like `roots`, with out-of-department session ids removed.

## Changed: session payload (`GET /api/sessions/:id`)

Adds `todoDetachment: { workItemId, createdAt, createdBy } | null`: the newest open one, if any.

## Changed: refusals for a detached session caller

Status, assign, dispatch, dispatch-config, labels, delegation and edit (`PATCH`) writes on a Todo the calling
session is detached from (or on a descendant of one): 403 `{ error, code: "SESSION_DETACHED_FROM_TODO", workItemId }`.
Placing work under it is refused the same way (an extension of FR-007: starting children under T is working T):
`POST /api/work-items` with a `parentId` that is T or below it, and `PUT /api/work-items/:id/parent` when either the
moved Todo or the new parent is T or below it. Comments are accepted. Left open, because they change neither a
Todo's status nor its tree: attachments, relations, sprint moves; the rest (archive, department move, keep) are the
operator's alone.

## Changed: `PUT /api/work-items/:id/parent`

Besides the refusals above, a move is refused for every caller, the operator included, when a session linked to the
moved Todo or to any Todo in its subtree is detached from the new parent or a Todo above it. It is a data-consistency
rule, not an authority one: the session would otherwise work under a Todo it was told to stop hearing about.

| Status | When | Body |
| --- | --- | --- |
| 409 `REPARENT_SESSION_DETACHED` | A linked session in the moved subtree has an open detachment from the new parent or one of its ancestors | `{ error, code, workItemId: <the Todo it is detached from>, sessionId }` |

## Changed: `DELETE /api/sessions/:id` and `POST /api/sessions/bulk-delete`

A session with a Todo detachment row (open or closed) is preserved, checked before anything is torn down: its turn is not
interrupted, its queue is not cleared and no `session:deleted` event is emitted for it. The single delete answers 409
`{ error, preserved: true, sessionId, workItemId: null }`; the bulk delete lists it in `preserved` as
`{ sessionId, workItemId: null }`, and deletes the rest.

## Changed: Dispatch

`POST /api/work-items/:id/dispatch` no longer answers 409 "idle between turns" when the
assignee's newest session was stopped on purpose.
