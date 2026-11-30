# HTTP Contract: Session Detach

Every route resolves the caller with `resolveScopedWriteCallerIdentity`. **Allowed** means
`caller.kind === "operator"`, or `caller.kind === "session"` with `caller.callerId === :id`.
Every other caller gets `403 { error }`.

## POST /api/sessions/:id/detach

Request: `{ "childSessionId"?: string }`. Omitted, or equal to `:id`, means every current direct
child (every session whose reporting parent is `:id`).

| Case | Status | Body |
| --- | --- | --- |
| detached (new or already) | 200 | `{ "detached": [{ "childSessionId", "createdAt", "alreadyDetached": boolean }], "withdrawnQueueItems": number, "heartbeat": "disarmed" \| "armed" \| "none" }` |
| `:id` unknown | 404 | `{ error }` |
| child not in `:id`'s reporting tree | 404 | `{ error: "... is not a child of ..." }` |
| FR-005 refusal | 409 | `{ error, "blockingTodos": string[] }`: nothing written |
| detach-all with no children | 200 | `{ "detached": [], "withdrawnQueueItems": 0, "heartbeat": ... }` |

## POST /api/sessions/:id/reattach

Request: `{ "childSessionId": string }` (required, 400 without it). Naming the session's own id re-attaches every child it is detached from, mirroring detach-all and `stop_session { detach: false }` on its own id.

| Case | Status | Body |
| --- | --- | --- |
| re-attached | 200 | `{ "childSessionId", "reattached": true, "child": { "status", "lastActivity", "workItem": { "id", "status" } \| null }, "suppressedWhileDetached": number }` |
| not detached | 200 | the same shape with `"reattached": false` (no-op) |
| own id (re-attach all) | 200 | `{ "reattached": boolean, "children": [<the re-attached shape above, one per child>] }` (`reattached` is false when there was nothing to re-attach) |
| child not in tree | 404 | `{ error }` |

Re-attaching queues nothing.

## GET /api/sessions/:id

Gains `detachments` and `parentDetached` (data-model.md). Both are present on every session read: `[]` and `null` when empty.

## POST /api/sessions and POST /api/delegations

Accept `notifyParent: boolean`. Only `false` changes anything.

- A non-boolean value gets 400.
- With `false`, the detachment is recorded with `created_by = "creation"` before the first turn.
- On a delegation, the FR-005 refusal runs before any Todo or session change, as a 409 with the same body as `/detach`.
- The response carries `"notifyParent": false` when the parent is detached from the session the call created or landed in, and nothing otherwise. It reports the stored state, not the argument: a delegation that lands in a session the delegator was already detached from says `false` with the flag omitted, and does not re-attach it (only `/reattach` does).
- FR-005 runs on any landing into a session the delegator is detached from, flag or not. When the call named no flag, the 409 keeps the same body shape but its `error` names that session and the re-attach (`stop_session { sessionId: "<that session>", detach: false }`), not a Todo move: the caller never asked to detach.
- A replay of a delegation (same `idempotencyKey`) echoes the stored state, never the retry's flag. A flag the caller may not use (403) or a non-boolean (400) is refused before the replay is answered.

## POST /api/sessions/:id/message (unchanged contract)

- A callback delivery from a detached source is dead-lettered `detached`. The response is terminal: the outbox does not retry it.
- A deliberate message (no callback delivery) is never affected.
