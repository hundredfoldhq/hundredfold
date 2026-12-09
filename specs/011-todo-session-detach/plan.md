# Implementation Plan: Detach a Session from a Todo

**Branch**: `spec/todo-session-detach` | **Date**: 2026-12-09 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/011-todo-session-detach/spec.md`, approved at the gate.

## What exists (Principle VII)

Verified against the tree at `origin/main` `73763517f`. Paths under `packages/hundredfold/src/`
unless prefixed `web/` (`packages/web/src/`).

| `path:line` | What it is | Use |
| --- | --- | --- |
| `sessions/registry.ts:1899` | `listSessionsByWorkItem`: `WHERE work_item_id = ?` | The read nearly every "who works T" question starts from |
| `work-items/store.ts:960` | `linkSession`: writes `work_item_id`, `work_item_role`, appends `session_linked` | Refuses to relink a session detached from that Todo (D4) |
| `work-items/store.ts:1015` | `releaseSelfStartedLinks`: NULLs a link | Precedent: a link the gateway takes back is cleared, not flagged |
| `work-items/store.ts:930`, `:710-719` | `getWorkItemSpend`, tree spend rows: `SUM(total_cost) WHERE work_item_id` | Learn detached sessions (D3) |
| `work-items/department-guard.ts:154` | `assertSessionMayLink` | Where the D4 relink refusal goes |
| `sessions/registry.ts:2335`, `:2348`, `:2361` | `deleteSession(s)`: `AND work_item_id IS NULL` | Must also refuse a session with a Todo detachment (D3) |
| `work-items/employee-sessions.ts:116`, `:141`, `:170` | `isLiveEmployeeSession`, `swapEmployeeSession`, `liveEmployeeSession`; table at `:56` | Row naming S is deleted at detach; a NULL link already fails `isLiveEmployeeSession` |
| `work-items/claims.ts:202`, `:215` | `releaseWorkItemClaimForSession`; claim renewal keyed on `sessions.work_item_id` | Release at detach; renewal stops by itself once the link is NULL |
| `work-items/runs.ts:172`, `:219` | `closeWorkItemRun`, `findOpenWorkItemRunBySession` | Close S's open run with outcome `detached` |
| `work-items/unlinked-executor.ts:42` | `unlinkedExecutors`: open runs + `latestExecutingMove` | **Gate T1**: skip a session with an open detachment from T |
| `work-items/event-log.ts:170` | `latestExecutingMove` | Feeds T1 |
| `gateway/todo-dispatch.ts:106` | `existingExecution`; idle branch at `:112` | FR-010: idle branch also requires `canMessageSession`; exported for the D6 read |
| `work-items/todo-owner-session.ts:43`, `:56`, `:69` | `candidateIds`, `owningEmployeeSession`, `parentOwnerSession` | **Gate T2**: a session detached from the Todo is never its owner session |
| `gateway/todo-employee-session.ts:50` | `deliverIntoSession`: the one Todo → session outbox claim (`source_kind work-item`) | **Gate T3**: refuse when the target is detached from `delivery.workItemId` |
| `gateway/todo-comment-routing.ts:100`, `:155` | `answeredSession` (reply to S's comment), `wakeTarget` | Covered by T2 and T3; tested explicitly |
| `gateway/api.ts:4094` | `suppressDetachedDelivery` at the message route's callback branch (spec 010 G1) | **Gate T4**: a claimed `work-item` delivery to a detached target is dead-lettered `todo-detached` on retry or boot replay |
| `sessions/detachments.ts:339` | `withdrawDetachedOnlyQueueItems` | Pattern for withdrawing S's unstarted queue rows sourced from T at detach |
| `sessions/delegation-completion-contract.ts:74` | Nudges a session about its open `workItemId` | Stops by itself once the link is NULL |
| `work-items/reconcile.ts:94` | `deriveWorkItemStatus`: no attempts → status unchanged | Why the Todo stays `executing` (spec edge case) and why the detach must commit before the stop (D5) |
| `gateway/api.ts:568` | `resolveWorkItemCaller` | **Gate T5** (FR-007): a session caller detached from the target Todo is refused status, assign, dispatch-config, labels and delegation writes |
| `gateway/api.ts:2942-2963` | `POST /api/work-items/:id/dispatch` and its authority | The new routes reuse it (FR-012) |
| `gateway/department-scope/rules.ts:59-77`, `gate.ts:191` | Scoped route table, `dispatchInDepartment` | New routes registered as scoped rows |
| `gateway/session-stop.ts:80` | `stopSession` | Stop-and-detach |
| `sessions/session-tree.ts:225`, `:279`; `gateway/api.ts:2934` | `buildSessionTree` (roots = `workItemId === todoId`), `readTodoSessionTree`, `?tree=1` | Adds `detached` group and `dispatch` (D6) |
| `sessions/detachments-schema.ts:11`, `work-items/migrate.ts:504`, `:554` | Spec 010's table registered as a required, additive table | Precedent for `work_item_session_detachments` |
| `work-items/event-log.ts:21-53`, `accounts/member-serialise.ts:254`, `board-hooks/events.ts:26` | Event kind union, member-hidden kinds, board hook names | Register `session_detached`, `session_reattached` |
| `gateway/api.ts:1165` | `sessionDetachmentView` on the session payload | Adds `todoDetachment` (FR-014) |
| `web/routes/todos/task-page/session-tree.tsx:117`, `:155` | `TreeRow`, `SessionTreePanel` | Row action, Detached group |
| `web/routes/todos/task-page/props-rail.tsx:184`, `use-todo-sessions.ts:60` | Dispatch shown when the rail session is not live | Replaced by the server's `dispatch` answer (FR-011) |
| `web/routes/todos/task-page/activity.tsx:95`, `session-ref.tsx:99` | Comment's session link | "detached" marker |
| `web/components/chat/session-detach-panel.tsx:26`, `chat-pane.tsx:600` | `ParentDetachedNotice` | Sibling notice for FR-014 |

## Summary

Detaching **moves** the link off the session row into a durable detachment row. The session's
`work_item_id` and `work_item_role` are cleared; the row keeps the Todo, the original role, and
who did it and when. Every reader of `work_item_id`, about sixty of them, then sees S as not
linked to T without being touched. The failure mode of a missed reader is "S is not T's
worker", which is exactly what the operator asked for. FR-002's "the link remains" is met by the
detachment row, which is the link of record for spend, history and re-attach.

What must still learn about the detachment are the readers that reach S by some path other
than the link, and the readers that must keep counting S:

- **Gates T1–T5**: the open-run/executing-move fallback, owner-session resolution, the Todo →
  session delivery choke point, outbox retry/replay, and session-caller writes.
- **History readers (D3)**: spend and session deletion.

## Constitution Check

- **Principle II**: rung 4. The operator gets a control over a decision they keep (that a
  session is stale); the system half is that every automatic path respects it (FR-003/004).
  It stops at rung 4 because the operator asked to keep that judgement.
- **Principle III**: reproduced on `73763517f` (spec, Problem). FR-010's line is
  `gateway/todo-dispatch.ts:112`; a red test must fail on it before the fix.
- **Principle IV (Footprint Ladder)**: rung 1. Two HTTP routes beside the existing work-item
  routes and fields on two existing responses. No MCP tool, no manifest change.
- **Principle V**: no speculative infrastructure. The detachment row is read by the tree, spend,
  T1–T5 and the chat notice from day one.
- **Principle VII**: table above.

## Design

### D1. Store: `work-items/todo-detachments.ts` (new)

Table `work_item_session_detachments` (data-model.md), registered the way spec 010's table is
(required + additive in `work-items/migrate.ts`). API:

- `openTodoDetachment(todoId, sessionId)` / `openTodoDetachmentOfSession(sessionId)`: one indexed read.
- `isDetachedFromTodo(sessionId, todoId): boolean`.
- `detachedSessionIds(todoId): string[]` (open rows).
- `detachSessionFromTodo(...)` / `reattachSessionToTodo(...)`: D2.

### D2. The detach transaction

One `immediate` transaction, so it serialises with `resolveEmployeeSession` (also `immediate`)
and with the delegation route:

1. Re-read S. Refuse with `NOT_A_ROOT` unless `S.work_item_id = T` (FR-012). Already detached: a
   no-op success (FR-013).
2. Insert the detachment row (original role, actor, `stopped`).
3. `UPDATE sessions SET work_item_id = NULL, work_item_role = NULL` (clearing the self-started
   meta key, as `releaseSelfStartedLinks` does).
4. `DELETE FROM work_item_employee_sessions WHERE work_item_id = T AND session_id = S`.
5. `releaseWorkItemClaimForSession(S)` when the claim on T is S's.
6. Close S's open run on T with outcome `detached`.
7. Withdraw S's unstarted queue rows whose every delivery is `source_kind work-item, source_id T`;
   dead-letter those deliveries `todo-detached` (the spec 010 pattern; a mixed row stays).
8. Append `session_detached` to T's event log: `{ sessionId, employee, role, stopped }`.
9. Bump T's version; emit the projection and session-tree change events.

Concurrency: a delegation that committed first landed in S, and step 7 withdraws its queued
brief. One that commits after finds no live employee session and starts a new one.

### D3. History readers

- **Spend**: `getWorkItemSpend` and the tree spend rows add sessions with an open detachment
  from T **whose `work_item_id` is still NULL**. A detached session later linked to another Todo
  moves its spend there, as any relinked session does today; nothing is counted twice.
- **Deletion**: `deleteSession(s)` also requires no detachment row for the session (open or
  closed).
- **Self-review ban, `workedBy`**: read `session_linked` events, which are history. Unchanged.

### D4. Relink and re-attach

- `assertSessionMayLink` refuses linking S to T while S has an open detachment from T:
  `SESSION_DETACHED_FROM_TODO`. Linking S to another Todo is allowed (spec edge case).
- **Re-attach** (one `immediate` transaction): refuse `REATTACH_CONFLICT` when
  `liveEmployeeSession(T, S.employee)` returns another session (FR-008). Refuse
  `SESSION_LINKED_ELSEWHERE` when S now carries another Todo. Otherwise:
  - restore `work_item_id` and the original role;
  - close the row (`reattached_at`, `reattached_by`);
  - when S can take a message, `swapEmployeeSession(T, employee, null, S)`;
  - append `session_reattached`.

  Nothing is replayed.

### D5. Stop-and-detach

`POST .../detach` with S `running` or `waiting` requires an explicit `stop: true|false`, else
409 `STOP_CHOICE_REQUIRED`; the web dialog always sends one. With `stop: true`, the detach
transaction commits **first**, then `stopSession(S)`. If it ran the other way round, S's
interrupted settle would be reconciled against T and derive `blocked`. A stop failure after the
commit is reported in the response (`stopped: false, stopError`); the detach stands.

### D6. Session tree and the Dispatch truth

`readTodoSessionTree` gains:

- `detached: Array<{ node: SessionTreeNode; detachment: {...} }>`: roots from the open
  detachment rows, each expanded with the same `expand` walk; excluded from `totals`.
- `dispatch: { allowed: true } | { allowed: false; code; sessionId?; reason }`: computed by a
  read-only call of the same checks Dispatch makes (`existingExecution` + the claim holder),
  so the page cannot disagree with the server (FR-011). The rail renders this, not its own
  liveness guess.

### D7. Gates

- **T1**: `unlinkedExecutors` drops candidates with an open detachment from T.
- **T2**: `candidateIds` / `owningEmployeeSession` / `parentOwnerSession` drop sessions detached
  from the Todo in question. Child-settle wakes then go to the parent's current owner session,
  or none (spec edge case).
- **T3**: `deliverIntoSession` returns false, claiming nothing, when the target is detached
  from `delivery.workItemId`. This covers @mention, reply, agent reply, quiet escalation and
  child-settle, whichever resolver chose S.
- **T4**: at the message route's callback branch, a `work-item` delivery whose target is
  detached from `source_id` is dead-lettered `todo-detached`. This covers rows claimed before
  the detach.
- **T5**: work-item write routes resolve the caller once (`resolveWorkItemCaller`). A session
  caller detached from the target Todo gets 403 `SESSION_DETACHED_FROM_TODO` on status, assign,
  dispatch-config, labels and delegations. Comments are allowed.

### D8. FR-010

`existingExecution`'s idle branch (`todo-dispatch.ts:112`) also requires
`canMessageSession(newest)`. A session stopped on purpose no longer holds the Todo.

### D9. Routes (contracts/http.md)

`POST /api/work-items/:id/sessions/:sessionId/detach` `{ stop?: boolean }` and
`POST /api/work-items/:id/sessions/:sessionId/reattach`. Authority is exactly
`POST /api/work-items/:id/dispatch`'s (operator; session callers per `api.ts:2953`/`:2960`;
scoped per `dispatchInDepartment`). Both are listed in `department-scope/rules.ts`. Board
members are refused, as they are for Dispatch.

### D10. Web

- **Tree row**: an action menu on root rows (operator controls only): Detach. For a running or
  waiting session, a dialog offers "Stop and detach" (default, focused), "Detach only" and
  Cancel.
- **Detached group**: collapsed by default, "Detached (n)"; each row shows when and by whom,
  with Re-attach. A refusal shows the server's message inline, as the session detach panel does.
- **Rail**: Dispatch shown iff `dispatch.allowed`. Otherwise one line names the holder ("held by
  dev-a's idle session") with Open and Detach.
- **Comments**: a comment whose `sessionId` is a detached root shows a "detached" marker.
- **Chat**: `TodoDetachedNotice` beside `ParentDetachedNotice` when the session payload carries
  `todoDetachment`.

## Project Structure

### Documentation (this feature)

```text
specs/011-todo-session-detach/
├── spec.md
├── plan.md
├── data-model.md
├── contracts/http.md
├── quickstart.md
├── tasks.md
└── checklists/requirements.md
```

### Source Code

```text
packages/hundredfold/src/
├── work-items/todo-detachments.ts          (new: store, D1–D4)
├── work-items/todo-detachments-schema.ts   (new: DDL)
├── work-items/migrate.ts                   (register table)
├── work-items/store.ts                     (spend, D3)
├── work-items/department-guard.ts          (relink refusal, D4)
├── work-items/unlinked-executor.ts         (T1)
├── work-items/todo-owner-session.ts        (T2)
├── work-items/event-log.ts                 (event kinds)
├── sessions/registry.ts                    (delete guard, D3)
├── sessions/session-tree.ts                (detached group, dispatch, D6)
├── gateway/todo-session-detach-api.ts      (new: routes, D9)
├── gateway/todo-employee-session.ts        (T3)
├── gateway/todo-dispatch.ts                (D8; export the read-only check)
├── gateway/api.ts                          (T4, T5, wiring, session payload)
├── gateway/department-scope/rules.ts       (route rows)
├── accounts/member-serialise.ts            (event kinds)
└── board-hooks/events.ts                   (event kinds)
packages/web/src/
├── lib/todo-session-detach-api.ts          (new)
├── lib/session-tree-api.ts                 (wire types)
├── routes/todos/task-page/session-tree.tsx (row action, Detached group)
├── routes/todos/task-page/props-rail.tsx   (dispatch truth)
├── routes/todos/task-page/activity.tsx     (marker)
├── routes/todos/task-page/whisper.tsx      (event wording)
└── components/chat/session-detach-panel.tsx + chat-pane.tsx (notice)
```

## Complexity Tracking

| Choice | Why | Simpler alternative rejected |
| --- | --- | --- |
| Clear the link and keep it in the detachment row | Fail-closed: about sixty readers of `work_item_id` need no change, and a missed one errs towards "not the worker". It also keeps the reconciler from deriving `blocked` off a stopped detached session | A `detached` flag beside the link: every reader must learn it, and a missed one keeps S as T's worker (fail-open); `toWorkItemLinkRole` maps unknown roles to `execute` |
| `dispatch` on the tree response | One source of truth for the button (FR-011) | Mirroring server rules in the web app: the cause of the 409-after-click today |
| `STOP_CHOICE_REQUIRED` | The API cannot silently pick for a running session | Defaulting server-side: an API caller would never be asked |
