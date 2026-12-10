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
| `work-items/runs-schema.ts:34` | `work_item_runs.outcome` CHECK: six frozen words | No `detached` outcome; the run is closed `abandoned`, and the evidence floor (D2a) keeps it from counting as a failure |
| `work-items/event-log.ts:246` | `latestEvidenceFloorAt`: events with a `to_status` by operator lanes | Learns `session_detached` via `detail.evidenceFloorAt` (D2a) |
| `work-items/recovery-controller.ts:72-76` | `runsSinceOperatorResume` / `latestOperatorResumeAt`: recovery's own floor | Takes the same floor (D2a) |
| `work-items/attempt-evidence.ts:139`, `reconcile.ts:113-117`, `:149` | `attemptsAfterDecision`; newest attempt decides; floor + no attempts → unchanged | Why the floor stops an older failed attempt flipping T to `blocked` |
| `work-items/recovery.ts:153`, `recovery-controller.ts:130-169` | `classifyFromFailure`; `applyCodeRepair` re-dispatches | Recovery must apply the same floor (D2a) |
| `gateway/work-item-authority.ts:197` | `dispatcherHasHandedOff`: linked attempts parented by the Dispatcher, or its recorded delegate | **Absence reader A2**: judged from the Todo's delegation history (`session_linked` via delegation, or `delegation_landed`) instead |
| `work-items/employee-session-delegation.ts:26`, `:132` | `work_item_delegation_briefs`; `reportsToNow` | D2 deletes the (T, S) brief rows; S's own delegates on T are cut off (D2 step 7b) |
| `sessions/registry.ts:2982`, `:3049` | `claimSessionDelivery(WithinSourceLimit)`: every outbox claim | **Gate T3** moves here for `source_kind work-item`: quiet-watch (`quiet-watch.ts:118`) and child-settle (`child-settle-wake.ts:123`) claim directly, not through `deliverIntoSession` |
| `heartbeats/child-watch.ts:110-121` | `openChildrenOf`: matches `source_ref session:S:` / `delegate:S:` | Gate T6: sub-Todos of a Todo S is detached from are not S's open children |
| `work-items/transitions.ts:180-187` | Structural self-review ban: reads linked execute attempts | **Absence reader A4**: also reads detachment rows |
| `work-items/departments.ts:117-128` | Department spend: `JOIN sessions s ON s.work_item_id = w.id` | D3 |
| `gateway/department-scope/todo-reads.ts:47` | `boundTree`: spreads the tree, bounds roots/directory/totals only | D6 bounds `detached` and `dispatch.sessionId` too |
| `sessions/pause-notice.ts:129` | `todosWorkedSince`: linked execute Todo + open runs | Excludes runs closed by a detach |
| `sessions/manager.ts:399-416` | `/new` keeps a linked attempt as evidence instead of deleting it | Treats a detached S like a linked one |
| `gateway/api.ts:568` | `resolveWorkItemCaller` | **Gate T5** (FR-007): a session caller detached from the target Todo is refused status, assign, dispatch, dispatch-config, labels and delegation writes |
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
`work_item_id` and `work_item_role` are cleared; the row keeps the Todo, the original role,
and who did it and when. FR-002's "the link remains" is met by that row: it is the link of
record for spend, history, the self-review ban and re-attach. (The spec's wording is amended to
say so.)

Most readers of `work_item_id` then see S as not linked to T without being touched, and a
missed one errs towards "S is not T's worker". That is the outcome the operator asked for. Two
kinds of reader do need changes:

- **Readers that interpret absence** (A1–A5). They read "no linked attempt" as a positive
  signal: a Dispatcher that has not handed off yet, an older attempt now being the newest, an
  unlinked executor, a session free to self-review, a node to hang under its parent. Each gets
  the detachment rows as a second input.
- **Paths that reach S other than through the link** (gates T1–T6), and history readers that
  must keep counting S (D3).

### Readers that interpret absence

| Id | Reader | What goes wrong without a change | Fix |
| --- | --- | --- | --- |
| A1 | `deriveWorkItemStatus` via `collectAttemptEvidence`; recovery classification | The next-older attempt becomes newest; a failed or interrupted one flips T to `blocked`, or recovery re-dispatches | D2a evidence floor |
| A2 | `dispatcherHasHandedOff` | The Dispatcher looks un-spent: S's replies wake it, it regains delegate authority, and it can start a second run | Judge from T's delegation history (`session_linked` via delegation, or `delegation_landed`; actor = the Dispatcher) |
| A3 | `unlinkedExecutors` (T1) | The detached S is picked up again through `latestExecutingMove` or its run | Skip sessions with an open detachment from T |
| A4 | Structural self-review ban (`transitions.ts:180`) | A detached S is no longer seen as T's producer | Read detachment rows of execute role |
| A5 | `buildSessionTree` parent walk | S hangs under its delegator (a live Dispatcher) and stays in the live tree | Prune detached sessions from the live walk |

## Constitution Check

- **Principle II**: rung 4. The operator gets a control over a decision they keep (that a
  session is stale); the system half is that every automatic path respects it (FR-003/004).
  It stops at rung 4 because the operator asked to keep that judgement.
- **Principle III**: reproduced on `73763517f` (spec, Problem). FR-010's line is
  `gateway/todo-dispatch.ts:112`; a red test must fail on it before the fix.
- **Principle IV (Footprint Ladder)**: rung 1. Two HTTP routes beside the existing work-item
  routes and fields on two existing responses. No MCP tool, no manifest change; session callers
  are refused (D9).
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

One `immediate` transaction, so it serialises with `resolveEmployeeSession` (also `immediate`).
The delegation route is synchronous from its `liveEmployeeSession` read to the landing
(`api.ts:3700-3815`), so it cannot interleave.

1. Re-read S. An open detachment of S from T → no-op success (FR-013); checked **first**,
   because a detached S's link is already NULL. Otherwise refuse `NOT_A_ROOT` unless
   `S.work_item_id = T` (FR-012).
2. Insert the detachment row (original role, employee, actor; `stop_requested`).
3. `UPDATE sessions SET work_item_id = NULL, work_item_role = NULL`, clearing the self-started
   meta key as `releaseSelfStartedLinks` does.
4. `DELETE FROM work_item_employee_sessions WHERE work_item_id = T AND session_id = S`.
5. `DELETE FROM work_item_delegation_briefs WHERE work_item_id = T AND session_id = S`.
6. Release the claim on T when S holds it. Close S's open run on T at the detach time with
   outcome `abandoned` and `error = 'detached'` (the CHECK admits no new word; recovery drops
   such runs, per D2a).
7. Cut S off from the rest of T's work:
   - a. withdraw S's unstarted queue rows whose every delivery is `source_kind work-item` from T
     or one of T's descendants, and dead-letter them `todo-detached` (the spec 010 pattern; a
     mixed row stays);
   - b. S's own delegates on T's work. **First**, compute the set: every session X linked to T
     or to a descendant of T whose reporting parent (`reportingParentSessionId`, which reads
     `delegator_session_id`) is S. Then, for each X:
     - record a spec 010 detachment S→X with actor `todo-detachment:<wid>` (`wid` is this
       detachment row's id); an S→X detachment that is already open is kept as it is, so the
       operator's own decision is never overwritten or later undone (built: spec 010's
       `detach()` keeps an open row's actor, so there is no separate skip step);
     - clear `delegator_session_id = S` on T's employee-session rows and keep `delegated_at`: a
       record with a delegation time and no delegator reads "reports to nobody" (`recordedHop`),
       where clearing the time as well would fall back to the delegate's session parent. A reused
       delegate whose session parent is some other session X therefore reports to neither X nor S
       once S is detached. The record is not restored on re-attach: S delegates again if it needs
       to. (An earlier draft cleared `delegated_at` too; that departure is reversed.) Readers
       checked: `recordedHop`, `reportsToNow`, `recordedDelegators`, `recordedDelegateSessionId`,
       `reportingChildrenOf` and the employee-session upsert all read `delegator_session_id` or
       the pair, so a null delegator with a set time drops out of each. One reader read the raw
       session parent instead: the owner-session candidates (`todo-owner-session`) now use
       `reportingParentSessionId`, so a cut-off delegate's session parent is not read as who
       started it, and the child-settle wake does not reach it.

     S hears nothing automatic from them; their Todos keep their own routing (spec 010 US3).
8. Append `session_detached` to T's event log: `{ sessionId, employee, role, stopRequested,
   stopped, evidenceFloorAt? }` (`stopped` is written after the stop, per D5; `evidenceFloorAt`
   for the execute role only, per D2a).
9. Bump T's version; emit the projection and session-tree change events.

### D2a. Detaching an execute attempt raises the evidence floor to where it stood

The problem is narrow: taking S out of the attempts unmasks the next-older attempt. So the floor
moves only for **execute-role** detaches, and only to the point up to which S masked older
attempts, which is **S's own last activity** (`floorAt = S.lastActivity`), not the time of the
detach. A newer attempt that already ended (S2 failed after S last ran) stays above the floor
and still counts.

Mechanism:

- the `session_detached` event carries `detail.evidenceFloorAt = S.lastActivity` (execute role
  only); a floor whose detachment a later re-attach closed no longer counts (S works the Todo
  again, so its own existing receipt speaks; a re-detach lays a fresh floor);
- `latestEvidenceFloorAt` (`event-log.ts:246-256`) gains a clause, `kind = 'session_detached'`,
  that reads `detail.evidenceFloorAt`, whatever the actor. The detach event has no `to_status`,
  and a scoped human's actor is `user:<id>`, so the existing clause would not count it;
- recovery reads its own floor through `runsSinceOperatorResume` / `latestOperatorResumeAt`
  (`recovery-controller.ts:72-76`), and that function takes the same `session_detached` floor;
- **both functions return the maximum floor value across their clauses**, not the value of the
  newest row. A detach event carries an earlier `evidenceFloorAt` than its own time, so "newest
  row wins" would let a later detach lower a floor an operator move had already raised;
- recovery **drops runs closed by a detach** (`outcome = 'abandoned'` and `error = 'detached'`)
  from its run list, whatever the floor. A run can start after S's last activity (a brief that
  landed in S and opened a run before S's turn began), so it cannot rely on the floor to hide
  it. Step 6 therefore closes the run at the detach time.

With that floor:

- the run closed in step 6 is not a failure;
- an older failed attempt cannot become "newest";
- a newer failure is still seen;
- `applyCodeRepair` cannot re-dispatch a Todo because of what the detach unmasked.

Required tests:

- detach an idle S that has an open run and an older failed attempt E, then run both sweeps: T
  stays `executing`, with no recovery incident;
- detach S after a newer S2 failed: S2's failure still classifies;
- an operator floor first, then a detach whose S.lastActivity is earlier: the floor stays at the
  operator's;
- a brief lands in S (opening a run), then S is detached: recovery opens no incident.

### D3. History readers

- **Spend**: `getWorkItemSpend`, the tree spend rows and department spend
  (`departments.ts:117-128`) add sessions with an open detachment from the Todo **whose
  `work_item_id` is still NULL**. A detached session later linked to another Todo moves its
  spend there, as any relinked session does today; nothing is counted twice.
- **Deletion**: `deleteSession(s)` also requires no detachment row for the session (open or
  closed), and the delete routes check it **before** any teardown (engine kill, queue clear), so a
  refused delete leaves a running detached session running (single: 409; bulk: listed in `preserved`). `/new` (`manager.ts:399-416`) treats a detached S as it treats a linked one.
- **Self-review ban** (A4): `transitions.ts:180-187` reads detachment rows with role `execute`
  alongside linked attempts. `workedBy` already reads `session_linked` history and is
  unchanged.
- **Pause notice**: `todosWorkedSince` ignores runs closed by a detach.

### D4. Relink and re-attach

- `assertSessionMayLink` refuses linking S to T **or any descendant of T** while S has an open
  detachment from T: `SESSION_DETACHED_FROM_TODO`. That keeps the ancestor gates (T2–T6)
  coherent, since no detached S can become the worker of a Todo it can no longer hear from.
  Linking S to a Todo outside T's tree is allowed (spec edge case).
- **Re-attach** (one `immediate` transaction):
  - refuse `REATTACH_CONFLICT` when the holder slot (S's employee, or the root slot for a root
    session, as `holderOf` reads it) has another live session on T (FR-008). A live **consult**
    session of the same employee is not a rival of an execute or review S (a build departure,
    matching `liveEmployeeSession`); a consult S being restored does count other consults;
  - refuse `SESSION_LINKED_ELSEWHERE` when S now carries another Todo;
  - re-attach is a link, so it runs `assertSessionMayLink` less its own open row: refuse
    `ANCESTOR_DETACHED` (`sessionId` is S's own, `workItemId` the ancestor, the message names it)
    when S is still detached from a Todo above T. A department or scope refusal, or any other
    refusal of `assertSessionMayLink`, is not re-coded: it answers as the link rule answers it
    (`department-boundary` 409). `REATTACH_CONFLICT` stays the rival-session answer, whose
    `sessionId` names the other live session;
  - otherwise: restore `work_item_id` and the original role, close the row (`reattached_at`,
    `reattached_by`), take the employee-session row when S can take a message, re-attach only
    the spec 010 rows whose actor is `todo-detachment:<this wid>`, and append
    `session_reattached`.

  Nothing suppressed while detached is replayed (test: a mention while detached does not arrive
  after re-attach).
- **Reparent**: `PUT /api/work-items/:id/parent` refuses, for every caller, moving a Todo whose
  subtree has a linked session detached from the new parent or a Todo above it:
  `REPARENT_SESSION_DETACHED`. Without it the move would put a session under a Todo it can no
  longer hear from, past the relink refusal above.

### D5. Stop-and-detach

The session's **effective** status decides whether the stop choice is required: `running`,
`waiting`, `idle` with background work still running (as `replaceLiveSession` judges it), or
`interrupted` with a restart resume pending (as `work-item-status-lane.ts:256-258` counts it).
In those states `POST .../detach` without `stop` answers 409 `STOP_CHOICE_REQUIRED`; the web
dialog always sends a choice.

With `stop: true`, the detach transaction commits **first**, then `stopSession(S)`; if it ran
the other way round, S's interrupted settle would be reconciled against T. The outcome is
written after the stop: the row's `stopped` column and a `stopped: true|false` field on the
event detail (`stopRequested` and `stopped` both recorded). A failed stop is reported
(`stopped: false, stopError`), and the detach stands.

### D6. Session tree and the Dispatch truth

- The **live** walk prunes sessions with an open detachment from T (A5), wherever they hang. The
  `detached` group is then expanded from the open detachment rows, sharing the same `visited`
  set, so no session appears twice. `totals` count live nodes only.
- `dispatch: { allowed: true } | { allowed: false; code; sessionId?; reason }` comes from a
  read-only run of the refusals Dispatch makes before spawning: sticky status, hold, start
  date, `existingExecution`, and the claim holder. It excludes the Dispatcher employee
  preflight, which is configuration and answers at click time. The rail renders this, not a
  liveness guess.
- **Department scope**: `boundTree` (`todo-reads.ts:47`) bounds `detached` exactly as it
  bounds roots, and drops `createdBy` session ids and `dispatch.sessionId` outside the
  department. Test: a session from outside the department in the detached group.

### D7. Gates

- **T1** (A3): `unlinkedExecutors` drops candidates with an open detachment from T.
- **A2**: `dispatcherHasHandedOff` is judged from history: true when T's event log has a
  `session_linked` event `via: delegation`, **or** a `delegation_landed` event, whose actor is
  `session:<D1>`. Two shapes, two records. A spawned delegate is linked by the delegation, which
  writes `session_linked`. A brief that lands in a session already linked to T in that role
  (Dispatch on a `blocked` or `backlog` Todo, whose employee-session and brief rows D2 deletes)
  changes no link, so `linkSession` writes no event: the hand-off is recorded at landing as
  `delegation_landed { sessionId, via: "delegation" }`, actor `session:<D1>`, whenever no link
  changed. A distinct kind, not a second `session_linked`: readers and the activity feed read
  that kind as "a link changed". When the landing does change the link (an unlinked session, or
  consult to execute) `session_linked` is already the record and no second event is written.
  The live signals (an execution attempt parented by D1, a brief or employee-session record naming
  D1) stay as a floor: `dispatcherHasHandedOff` is the union, so it is never laxer than before, and
  it still reads a hand-off written before the history carried `via`. Only the history half survives
  a detach, which is what the detach tests rest on.
  The kind is internal to members, named for board hooks, and rendered neutrally in the activity
  feed ("delivered a brief to a session"); `work_item_events.kind` is free text, so no migration.
  This is a change beyond detach: a Dispatcher becomes spent once any of its delegation records
  exists, including a delegation that was not an execute one (by design: the legacy floor already
  spent it on any recorded delegation), and including after the Todo is reassigned or a fresh-session replace, where today it
  could route again. That matches "only a fresh Dispatch starts a new route". The existing
  `work-item-authority` tests stay green; the one that seeded a brief row by hand
  ("treats a brief the Dispatcher landed in an existing session as its hand-off") now drives a
  real landing, because the brief row is no longer what is read. Tests: Dispatch, D1 delegates
  to S, detach-only S, S replies, D1 is not woken and its `delegate_task` is refused; Dispatch on
  a `blocked` Todo lands the brief in an idle S, detach S, D1 stays spent.
- **T2**: owner-session resolution (`candidateIds`, `owningEmployeeSession`,
  `parentOwnerSession`, and quiet-watch's `reporting` target) drops sessions detached from the
  Todo **or any ancestor** (spec 010's `todoWalkUpToAny` pattern). The gate is on `candidateIds`
  only: `parentOwnerSession`'s `working` branch reads sessions linked to the Todo, and a detached
  session carries no link and cannot be linked to the Todo or anything below it, so that branch
  cannot reach it. A Todo whose only worker was detached behaves as one that never had a worker,
  and that is not a pause: with no owner session left to tell, a quiet-child escalation and a
  child-settle wake for an `executing` parent re-dispatch it (a `blocked` parent only gets a
  comment, as today). Spec 010's no-re-dispatch rule is for an owner the operator stopped, which is
  a different act; an operator who wants the Todo held moves it to `blocked`. Both paths are pinned
  by tests. Quiet-watch's `reporting` target needs its own check: a producer started
  under S after the detach is not covered by the delegate cut-off.
- **T3**: `claimSessionDelivery` / `…WithinSourceLimit` refuse a `source_kind work-item` claim
  whose target is detached from `source_id` or any ancestor of it. "Refuse" keeps the return
  contract `{ delivery, claimed }`: the row is written already dead-lettered `todo-detached`
  (so the once-only dedupe still holds), and the call returns `claimed: false`. Every caller
  must treat that as not delivered (a refusal row is told apart by `isTodoDetachedRefusal`, and
  does not count against `claimSessionDeliveryWithinSourceLimit`'s cap nor stand for the same
  attempt claimed for another target); T014 tests each one (the delegation landing in
  `delegation-handoff.ts:198-214`, quiet-watch's nudge record, child-settle, comment
  routing, `deliverIntoSession`). This covers mention, reply,
  agent reply, quiet escalation and child-settle, whichever resolver chose S. It is the one
  place every Todo-sourced claim passes.
- **T4**: at the message route's callback branch, a `work-item` delivery whose target is
  detached from `source_id` (or an ancestor) is dead-lettered `todo-detached`. This covers rows
  claimed before the detach.
- **T5** (FR-007): a session caller detached from the target Todo (or an ancestor) gets 403
  `SESSION_DETACHED_FROM_TODO` on status, assign, dispatch, dispatch-config, labels, delegations and
  edit (`PATCH`, which can set the assignee as assign does). Placing work under the Todo is gated
  too, as an extension of FR-007 (detach means S no longer works T, and starting children under T is
  working T): `POST /api/work-items` with a `parentId` at or below T, and `PUT /api/work-items/:id/parent`
  when the moved Todo or the new parent is at or below T (`refuseDetachedCaller` is shared in
  `gateway/detached-caller.ts`). Comments are allowed. Left open on purpose, since they change neither
  status nor tree: attachments, relations and sprint moves. Archive, department move and keep are the
  operator's alone. The MCP tools call these routes, so the gates cover them; `capture-landing` is
  refused by the link rule (`SESSION_DETACHED_FROM_TODO`, 409).
- **T6**: child-watch `openChildrenOf(S)` excludes sub-Todos of any Todo S is detached from.
  Otherwise S keeps its hourly wake about T's children.

### D8. FR-010

`existingExecution`'s idle branch (`todo-dispatch.ts:112`) also requires
`canMessageSession(newest)`. A session stopped on purpose no longer holds the Todo.

### D9. Routes (contracts/http.md)

`POST /api/work-items/:id/sessions/:sessionId/detach` `{ stop?: boolean }` and
`POST /api/work-items/:id/sessions/:sessionId/reattach`.

- **Authority**: the operator only. The scope gate only ever sees session callers, so there is
  no department-scoped human caller to admit (a build finding). Session callers are refused (403): the spec keeps agents out of this version, and a detached
  S must not be able to re-attach itself.
- Both routes are listed in `department-scope/rules.ts`. Board members are closed by
  construction (the member router has no route for these paths), as they are for Dispatch. An
  unknown Todo answers 404 before the authority check, so the answer is no existence oracle.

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
  `todoDetachment` (the newest open one).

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
├── work-items/event-log.ts                 (event kinds, evidence floor D2a)
├── work-items/recovery.ts + recovery-controller.ts (floor, D2a)
├── work-items/attempt-evidence.ts          (floor, D2a)
├── work-items/transitions.ts               (A4)
├── work-items/departments.ts               (spend, D3)
├── work-items/employee-session-delegation.ts (brief rows, D2)
├── heartbeats/child-watch.ts               (T6)
├── sessions/pause-notice.ts, sessions/manager.ts (D3)
├── gateway/work-item-authority.ts          (A2)
├── gateway/department-scope/todo-reads.ts  (D6 bounds)
├── sessions/registry.ts                    (delete guard D3, T3 at the claim)
├── sessions/session-tree.ts                (detached group, dispatch, D6)
├── gateway/todo-session-detach-api.ts      (new: routes, D9)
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
| Clear the link and keep it in the detachment row | Fail-closed for readers that ask "is S linked"; the five that read absence as a signal are listed (A1–A5) and changed. It also keeps the reconciler from deriving `blocked` off a stopped detached session | A `detached` flag beside the link: every reader must learn it, and a missed one keeps S as T's worker (fail-open); `toWorkItemLinkRole` maps unknown roles to `execute` |
| `dispatch` on the tree response | One source of truth for the button (FR-011) | Mirroring server rules in the web app: the cause of the 409-after-click today |
| `STOP_CHOICE_REQUIRED` | The API cannot silently pick for a running session | Defaulting server-side: an API caller would never be asked |
