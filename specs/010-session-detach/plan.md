# Implementation Plan: Detach a Session from Its Children

**Branch**: `spec/session-detach` | **Date**: 2026-11-30 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/010-session-detach/spec.md`, as amended at the gate.

## What exists (Principle VII)

Verified against the tree at `origin/main` `0acc67c34`. Paths are under `packages/hundredfold/src/`.

| `path:line` | What it is | Use |
| --- | --- | --- |
| `sessions/registry.ts:2972` | `claimSessionDelivery`: every automatic wake is first an outbox row (`callback_deliveries`) with `source_kind`, `source_id`, `delivery_kind` | The suppression record: a dead-lettered row |
| `sessions/registry.ts:3118` | `deadLetterSessionDelivery(id, reason)` | Records reason `detached` |
| `sessions/callbacks.ts:604` | `deliverClaimedSessionDelivery`: POSTs a claimed row to the target's message route | Every session-sourced wake passes the route |
| `gateway/api.ts:4001` | Message route, callback branch: a delivery for a stopped session is dead-lettered | **Chokepoint gate G1** goes beside it |
| `gateway/api.ts:4308` | `acceptSessionDelivery`: the only place a delivery becomes a queue item | After G1, so a suppressed row never queues |
| `sessions/callbacks.ts:118`, `:172`, `:223`, `:253`, `:296`, `:317`, `:351` | End-of-turn relay, external-turn relay, completion-claim recovery, boot replay, rate-limited, rate-limit-resumed (its own claim at `:337`), `_sendNotification` | Paths 1, 2, 4–7: all claim, then reach G1 |
| `sessions/callbacks.ts:472` | `deliveryKind: options?.callbackKind ?? "parent-completion"` | The kinds G1 gates |
| `sessions/callbacks.ts:95` | `manager-visibility` delivery, source = the child | Out of scope: G1 must not gate this kind |
| `gateway/external-turns.ts:351` | `wakeParentForExternalReply` | Path 2 |
| `sessions/held-replies.ts:176`, `:246` | `releaseHeldReply`, `flushHeldInterimReply` | Path 3; dropped at detach |
| `gateway/lateral-send-watch.ts:221` | Stall notice: target = the sender, `source_id` = the silent recipient | Path 12 reaches G1 with source = the child |
| `work-items/employee-session-delegation.ts:160` | `reportingParentSessionId` (recorded delegator, else session parent) | The one chain the subtree walk follows |
| `sessions/turn-requester.ts:73` | `noticeTargetSessionId`: who a turn's notice goes to | Not changed: a third-party requester keeps its reply |
| `work-items/child-settles.ts:40` | `ChildSettleOutcome` (free-text column, `:29`) | Adds `"detached"` |
| `work-items/child-settle-wake.ts:65`, `:98`, `:133`, `:163` | `parentOwnerSession`, `claimWake`, `decideFlush`, `redispatchParent` | **Gate G2**: rows filtered in `decideFlush` |
| `work-items/quiet-watch.ts:194` | `escalationTarget` | **Gate G3**: skip a detached target |
| `heartbeats/child-watch.ts:38`, `:112`, `:213`, `:17` | `armChildWatch`, `openChildrenOf`, `releaseChildWatchIfSettled`, `CHILD_WATCH_DISARM_REASON` | **Gate G4**: detached children are not open |
| `gateway/api.ts:2453`, `:3755`, `:3875`, `:3955` | `armChildWatch` call sites (assign, delegations ×2, spawn) | Skip for a child created detached |
| `gateway/web-session-dispatch.ts:87` | `runQueuedTurn` | **Gate G5**: a queued wake whose rows are all detached does not start |
| `gateway/callback-queue-recovery.ts:19` | `staleQueuedWake` | G5 for boot replay of queue items |
| `sessions/completion-batching.ts:15` | Folds `parent-completion` and `todo-child-settled` into one queue item | Why FR-013 must check every row on an item |
| `gateway/todo-comment-routing.ts:99`, `:136` | `answeredSession`, `wakeTarget` (`todo-reply`, `todo-mention`) | **Gate G6**: paths 13, 14 |
| `gateway/session-comm-guards.ts:536`, `gateway/api.ts:645` | `resolveCallerIdentity`, `resolveScopedWriteCallerIdentity` | Auth for the new routes |
| `gateway/session-reach-guard.ts:21`, `:46` | `callerMayActOnSession`, `isAboveSession` | Rejected for auth: they let any ancestor act; FR-003 allows only self or operator |
| `gateway/api.ts:2113` | `POST /api/sessions/:id/stop` | Sibling of the new routes |
| `gateway/api.ts:3485`, `:3892` | `POST /api/delegations`, `POST /api/sessions` | Take `notifyParent` |
| `gateway/delegation-handoff.ts:143` | "your report goes to whoever delegated it" | Brief text changes when `notifyParent: false` |
| `gateway/api.ts:1134` | `serializeSession` | Adds `detachments` and `parentDetached` |
| `sessions/registry.ts:2319`, `:2336` | `deleteSession`, `deleteSessions` | Detachments go with either session |
| `work-items/child-settles.ts:18` | Additive table DDL owned by its module | Precedent for `session_detachments` |
| `sessions/stopped-marker.ts:11` | `session-stopped:` rows in `meta` | Rejected for storage: one key per pair cannot answer "all detachments of P" in one indexed read |
| `mcp/session-tools.ts:218`, `:398` | `spawn_session`, `stop_session` | Surface |
| `mcp/delegation-tools.ts:104` | `delegate_task` | Surface |
| `mcp/__tests__/tool-manifest-budget.test.ts:11`, `:332`, `:394` | `MAX_MANIFEST_TOKENS = 4494`; Pi attested at 4494 (0 headroom); 52 tools | Budget |

## Summary

One durable table, `session_detachments`, holds "`P` stopped listening to `C`". One predicate,
`detachedSourceFor(targetId, sourceSessionId)`, says whether a wake for `P` comes from a
detached subtree, by walking `reportingParentSessionId` up from the source until it meets `P`.
Six gates consult it:

- G1, at the message route's callback branch, covers paths 1–7 and 12. Every
  session-sourced automatic wake becomes an outbox row and is accepted only there.
- G2–G6 cover the paths that are decided before an outbox row exists: Todo-tree rows, the
  quiet-watch target, the child-watch heartbeat, queue items already accepted, and comment
  routing.

Deliberate `send_to_session` is never gated (FR-015). The surface is a `detach` flag on
`stop_session` and `notifyParent` on `spawn_session` and `delegate_task`, backed by HTTP routes
for the operator and the web app.

## Technical Context

**Language/Version**: TypeScript on Node 24 (gateway), React (web).

**Primary Dependencies**: better-sqlite3, the gateway's HTTP router, the MCP tool builders.

**Storage**: a new additive SQLite table, `session_detachments` (see data-model.md).

**Testing**: vitest in `packages/hundredfold` and `packages/web`, plus a live sandbox with the repo's fake Claude provider (quickstart.md).

**Target Platform**: the gateway on Linux, macOS and Windows (Windows CI is required).

**Project Type**: web service with an MCP surface and a web app.

**Performance Goals**: G1 runs on every callback delivery. With no detachments for the target it must cost one indexed `SELECT` (`EXISTS ... WHERE parent_session_id = ? AND reattached_at IS NULL`). The chain walk only runs when the target has detachments.

**Constraints**: the manifest budget (below), and no change to who a non-detached session wakes.

**Scale/Scope**: the chain walk is bounded at 32 hops with a visited set, so a cycle ends the walk. Real chains are fewer than 6.

## Constitution Check

- **I. No upstream**: not affected.
- **II. Direction, rung 2**: a session chooses not to spend capacity on updates it no longer needs. The system decides when spending is worth it, and this removes the dominant cost of fire-and-forget delegation. It stops at rung 2 and does not detach automatically on a heuristic, because no consumer for that exists (Principle V).
- **III. Premise**: the 15 paths were found by reading every `claimSessionDelivery` and `deliverClaimedSessionDelivery` caller (the table above). The live sandbox in quickstart.md reproduces the wakes on `main` before the gates land.
- **IV. Footprint Ladder, rung 1**: the feature extends three existing tools and adds no tool, so the tool count stays 52. Token arithmetic is in the next section.
- **V. No speculative infrastructure**: one table, one predicate, and six gates that each have a consumer. There is no generic "mute" framework.
- **VI. Tests**:
  - Each gate has a red/green test (FR-011).
  - The FR-015 pin fails if the deliberate message path is gated.
  - No snapshot or change-detector tests.
  - The manifest test asserts real budget numbers.
- **VII. File:line table**: above.
- **VIII. Comments**: three bits of existing text become false and are fixed in the same diff:
  - the `stop_session` result hints;
  - "your report goes to whoever delegated it" in `delegation-handoff.ts:143`;
  - "reply wakes you" in the `spawn_session` hint, when `notifyParent` is false.

### Manifest arithmetic

Measured with js-tiktoken 1.0.21 and o200k_base, the test's own tokenizer, on the JSON fragments:

| Change | Tokens |
| --- | --- |
| `"notifyParent":{"type":"boolean"}` on `spawn_session` | +8 |
| the same on `delegate_task` | +8 |
| `"detach":{"type":"boolean"}` on `stop_session` | +7 |
| `stop_session` description grows from 11 to about 31 tokens, carrying the "your own id: all children; false re-attaches; it keeps running" clause | about +20 |
| buy-back: `delegate_task.fallbackMode` drops "for the new session", which the `interrupt` rebase already cut from `spawn_session` as dead | −4 |
| **Net, about** | **+39** |

- `notifyParent` stays a bare boolean. The name plus `false` is guessable, and the result hint teaches the rest, as `interrupt` did.
- The ceiling is at 4494 with Pi on it, and no other dead prose is known.
- The operator authorised making room at the gate. So the ceiling moves by exactly the measured Pi delta, with a rebase comment in the test like the `freshSession` precedent.
- If the measured Pi delta is above 50, the implementer stops and reports it rather than moving the ceiling further.

## Design

### Store (`sessions/detachments.ts`, new)

- Table: see data-model.md.
- Functions:
  - `detach(parentId, childId, by)` is an upsert. A re-detach clears `reattached_at`.
  - `reattach(parentId, childId, by)` sets `reattached_at` and `reattached_by`, and keeps the row as the audit record.
  - `activeDetachments(parentId)`.
  - `hasActiveDetachments(parentId)`.
  - `noteSuppressed(parentId, childId)`.
  - `detachedSourceFor(targetId, sourceSessionId)` returns the matching detachment or `undefined`:
    1. Fast path: if `hasActiveDetachments(targetId)` is false, return.
    2. Walk from the source through `reportingParentSessionId` until the parent is `targetId`.
    3. If any node on the way (including the source) is an active detachment child of `targetId`, return that detachment.
    4. If the walk reaches `null`, exceeds 32 hops or revisits a node, return `undefined`.
  - `detachedTodoSourceFor(targetId, workItemId)` applies the same predicate to the Todo's execute-linked sessions (any one in the subtree counts).
- `deleteSession` and `deleteSessions` delete the rows where either side is the deleted session. A stop does not (spec edge case).

### Routes (contracts/http.md)

- `POST /api/sessions/:id/detach` with `{ childSessionId?: string }`. Omitted means all current direct children.
- `POST /api/sessions/:id/reattach` with `{ childSessionId: string }`.
- `GET /api/sessions/:id` gains `detachments[]` (parent side) and `parentDetached` (child side, or null).
- `POST /api/sessions` and `POST /api/delegations` accept `notifyParent: boolean`.

Rules for the detach and reattach routes:

- **Auth.** Only the session itself (`caller.kind === "session" && caller.callerId === :id`) or the operator may call them. Every other caller gets 403.
- **Tree check.** The child must reach `:id` through `reportingParentSessionId`. Otherwise 404 "not your child".
- **Todo refusal (FR-005).**
  - Look at Todos in `executing` whose execute-linked session is `:id`, and Todos in `blocked` assigned to `:id`'s employee whose owner session is `:id`.
  - Within those, find child Todos that are not `done` or `cancelled` and whose `detachedTodoSourceFor` would match the proposed detachment.
  - If any exist, return 409 with `{ error, blockingTodos: [ids] }`.
  - Evaluate this before anything is written, so detach-all is all or nothing.
  - The same check runs for `notifyParent: false` on delegations with a `workItemId`, before any Todo is changed or session started.
- **What a detach does, in one transaction:**
  1. Upsert the row(s).
  2. Withdraw `P`'s pending queue items whose every `callback_deliveries` row is from a detached source. Mark the item cancelled, and dead-letter those rows as `detached` with `noteSuppressed`. A mixed item stays (FR-013).
  3. After commit, drop a held interim reply whose notice target is `P` (`releaseHeldReply(childId)`).
  4. Disarm the child-watch heartbeat with reason `children-detached` when `openChildrenOf(P)` (now excluding detached children) is empty (FR-014).

### Gates

**G1, the message route (`api.ts:4001`).**

- When `callbackDelivery.sourceKind === "session"`, its `deliveryKind` is in `DETACHABLE_DELIVERY_KINDS`, and `detachedSourceFor(session.id, sourceId)` matches:
  1. Dead-letter it as `detached` and call `noteSuppressed`.
  2. Release its self-compaction and pending switch as the stopped branch does.
  3. Answer with a terminal status that `deliverClaimedSessionDelivery` treats as done, never as a retry. Reuse the stopped branch's contract, or add a `suppressed` result next to it.
- `DETACHABLE_DELIVERY_KINDS` is listed by enumerating every `callbackKind` passed to `claimParentCompletion` (`callbacks.ts:472`) plus `rate-limit-resumed`, `delegation-completion-nudge` and the lateral stall kind.
- It explicitly excludes `manager-visibility`, `self-compaction-resume`, restart-resume, lost-background-tasks and heartbeat kinds.

**G2, `decideFlush` (`child-settle-wake.ts:133`).**

- Split the parent's pending rows into detached rows (`detachedTodoSourceFor(target, row.childId)`) and live rows.
- Detached rows are marked `"detached"` and counted with `noteSuppressed`.
- Only live rows proceed to wake or redispatch. No live rows means no wake and no redispatch.

**G3, `escalationTarget` (`quiet-watch.ts:194`).** A candidate session for which the quiet Todo is a detached Todo source is skipped, and the escalation falls through to the next existing step.

**G4, child-watch.**

- `openChildrenOf` excludes children with an active detachment from the session.
- The four `armChildWatch` call sites skip arming when the new child was created with `notifyParent: false`.

**G5, queued turns.** `runQueuedTurn` and `staleQueuedWake` handle a queue item whose every callback row is a detached source the same way as FR-013's withdrawal, at run time. This covers a wake accepted between the gate check and the detach commit.

**G6, comment routing.** In `wakeTarget` and `answeredSession`, if the comment's author session (`comment.sessionId`) is a detached source for the session that would be woken, no delivery is claimed. The comment stays.

**Not gated (FR-015).** The deliberate message branch of the route (`prepareLateralSend` at `api.ts:4062`). One test pins that a message from a detached child is queued.

### Creation flag

- `notifyParent: false` writes the detachment in the same transaction that records the spawn or delegation link, before the first turn is enqueued.
- On a delegation that lands in a live session, the detachment is (delegator, that session).
- The brief preamble at `delegation-handoff.ts:143`, and the new-session brief equivalent, say: "The session that delegated this is not listening for updates: leave your outcome on the Todo."
- The `spawn_session` and `delegate_task` result hints drop "reply wakes you".

### MCP surface

- **`stop_session`.** With `detach` defined, it does not stop.
  - It calls `/detach`, or `/reattach` when `detach` is false, on the caller's own session, with `childSessionId = sessionId`. The caller's own id means all.
  - It returns the route's result with a hint.
  - Refusals pass through with their reason.
- **`spawn_session` and `delegate_task`.** They forward `notifyParent` when it is a boolean.

### Web (User Story 5, P3)

- **Parent's page:** for each child, a "detached" marker with the time and suppressed count, and a Detach or Re-attach control that calls the routes as the operator.
- **Child's page:** a line saying the parent stopped listening, and when.

## Project Structure

### Documentation (this feature)

```text
specs/010-session-detach/
├── spec.md
├── plan.md            # this file
├── research.md
├── data-model.md
├── quickstart.md      # the live sandbox run
├── contracts/
│   ├── http.md
│   └── mcp.md
└── tasks.md           # next step
```

### Source Code

```text
packages/hundredfold/src/
├── sessions/detachments.ts                 # new: table, predicate, store
├── sessions/__tests__/detachments.test.ts  # new
├── gateway/api.ts                          # G1, routes, notifyParent, serializeSession
├── gateway/session-detach-api.ts           # new: route handlers (keeps api.ts from growing)
├── work-items/child-settle-wake.ts         # G2
├── work-items/child-settles.ts             # "detached" outcome
├── work-items/quiet-watch.ts               # G3
├── heartbeats/child-watch.ts               # G4
├── gateway/web-session-dispatch.ts         # G5
├── gateway/callback-queue-recovery.ts      # G5
├── gateway/todo-comment-routing.ts         # G6
├── gateway/delegation-handoff.ts           # brief text
├── mcp/session-tools.ts, mcp/delegation-tools.ts
└── mcp/__tests__/tool-manifest-budget.test.ts
packages/web/src/...                        # User Story 5
docs/session-detach.md                      # new
```

**Structure Decision**: the predicate and store live in one new sessions module. Each gate is a few lines at its existing decision point, so every red/green test can remove exactly one gate.

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
| --- | --- | --- |
| Manifest ceiling moves by about 39 | Operator chose the creation flag at the gate; nothing dead is left to cut | A new tool costs more (precedent: two tools measured +168); detach-after-spawn leaves a window where the first turn already wakes the parent |
