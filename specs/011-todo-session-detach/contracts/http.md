# HTTP contract: Todo session detach

All bodies JSON. Authority is the same as `POST /api/work-items/:id/dispatch`: the operator, a
session with standing (owner, manager or root), and a scoped session per the department scope.
Board members are refused.

## `POST /api/work-items/:id/sessions/:sessionId/detach`

Body: `{ "stop"?: boolean }`

| Status | When | Body |
| --- | --- | --- |
| 200 | Detached | `{ workItemId, sessionId, detached: true, alreadyDetached: false, stopped: boolean, stopError?: string, withdrawnQueueItems: number }` |
| 200 | Already detached | `{ workItemId, sessionId, detached: true, alreadyDetached: true, stopped: false, withdrawnQueueItems: 0 }` |
| 400 | Bad id, or `stop` not a boolean | `{ error }` |
| 403 | Caller may not dispatch the Todo | `{ error }` |
| 404 | Todo or session not found | `{ error }` |
| 409 `NOT_A_ROOT` | The session is not linked to this Todo | `{ error, code }` |
| 409 `STOP_CHOICE_REQUIRED` | The session is running or waiting and `stop` was omitted | `{ error, code, sessionId, status }` |

## `POST /api/work-items/:id/sessions/:sessionId/reattach`

| Status | When | Body |
| --- | --- | --- |
| 200 | Re-attached | `{ workItemId, sessionId, reattached: true, alreadyAttached: false, employeeSession: boolean }` |
| 200 | Already attached | `{ workItemId, sessionId, reattached: true, alreadyAttached: true, employeeSession: boolean }` |
| 403, 404 | As above | `{ error }` |
| 409 `NOT_DETACHED` | No detachment (open or closed) of this session from this Todo | `{ error, code }` |
| 409 `REATTACH_CONFLICT` | Another live session of the same employee works the Todo | `{ error, code, sessionId: <the other> }` |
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
  | { allowed: false; code: "TODO_ALREADY_EXECUTING" | "TODO_CLAIMED" | string; sessionId?: string; reason: string }
```

`totals` count live roots only.

## Changed: session payload (`GET /api/sessions/:id`)

Adds `todoDetachment: { workItemId, createdAt, createdBy } | null` (the open one, if any).

## Changed: refusals for a detached session caller

Status, assign, dispatch-config, labels and delegation writes on a Todo the calling session is
detached from: 403 `{ error, code: "SESSION_DETACHED_FROM_TODO", workItemId }`. Comments are
accepted.

## Changed: Dispatch

`POST /api/work-items/:id/dispatch` no longer answers 409 "idle between turns" when the
assignee's newest session was stopped on purpose.
