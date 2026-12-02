# Tasks: Detach a Session from Its Children

**Input**: [spec.md](./spec.md), [plan.md](./plan.md), [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md)

The work is built in four parts:

- Part A comes first.
- B, C and D then run in parallel, each on its own branch off A, and merge back into this
  branch.
- Paths are under `packages/hundredfold/src/` unless they start with `packages/web/` or `docs/`.
- Every gate task includes its red/green test: remove the gate, watch the test fail, restore it.

## Part A: Foundation (blocks B, C, D)

- [ ] A1 `sessions/detachments.ts`:
  - the table DDL (data-model.md), wired where `WORK_ITEM_CHILD_SETTLES_DDL` is applied;
  - `detach`, `reattach`, `activeDetachments`, `hasActiveDetachments`, `noteSuppressed`;
  - `detachedSourceFor(targetId, sourceSessionId)`: fast path, `reportingParentSessionId` walk, 32-hop cap, visited set;
  - `detachedTodoSourceFor(targetId, workItemId)`.
- [ ] A2 Tests for A1:
  - direct child, grandchild, an unrelated session;
  - a two-parent child (recorded delegator ≠ session parent);
  - a cycle;
  - re-attached means inactive, and a re-detach reactivates;
  - the fast path makes no walk when the target has no detachments.
- [ ] A3 `deleteSession` and `deleteSessions` remove rows on either side; a stop does not. Test both.
- [ ] A4 `gateway/session-detach-api.ts`: `POST /api/sessions/:id/detach` and `/reattach` per contracts/http.md, with:
  - self-or-operator auth (403 for a child, a grandparent and an unrelated session);
  - the tree check (404);
  - the FR-005 refusal (409 `blockingTodos`, nothing written, detach-all all-or-nothing);
  - idempotence.
- [ ] A5 Detach side effects in one transaction:
  - withdraw `P`'s pending queue items whose every delivery row is a detached source, dead-lettering them `detached`, and keep mixed items (FR-013);
  - drop the held interim reply aimed at `P`;
  - disarm child-watch with reason `children-detached` when no attached open child remains (FR-014; add the reason constant next to `CHILD_WATCH_DISARM_REASON`).
  - Tests: one each, including the mixed-item case.
- [ ] A6 `serializeSession` gains `detachments` and `parentDetached`, and the re-attach result carries the child's status, last activity and Todo status. Test it.

## Part B: Wake-path gates (after A)

- [ ] B1 G1 in the message route's callback branch (`gateway/api.ts`, beside the stopped-session dead-letter):
  - define `DETACHABLE_DELIVERY_KINDS` by enumerating every kind the callback module claims;
  - exclude `manager-visibility`, `self-compaction-resume`, restart-resume, lost-background-tasks and heartbeat;
  - dead-letter `detached`, count it, and return a terminal result the outbox does not retry.
- [ ] B2 Red/green tests through G1, one per path, each driven through its real entry point:
  1. end-of-turn relay;
  2. external-turn relay;
  3. held interim reply flush;
  4. rate-limited;
  5. rate-limit-resumed;
  6. delegation-completion recovery at boot;
  7. retry and boot replay of a row claimed before the detach;
  8. lateral stall notice about `P`'s message to a detached child.
  - Plus: a `manager-visibility` row from the same child to the same target is still delivered.
- [ ] B3 G2 in `decideFlush`:
  - detached rows get outcome `"detached"` (add it to `ChildSettleOutcome`) and are counted;
  - they never reach `claimWake` or `redispatchParent`.
  - Tests: all rows detached (no wake, no redispatch), and mixed rows (wake with live rows only).
- [ ] B4 G3 in `escalationTarget`: skip a detached target and fall through. Test it.
- [ ] B5 G4 in `openChildrenOf`: detached children are not open. Test that `releaseChildWatchIfSettled` disarms when only detached children remain.
- [ ] B6 G5 in `runQueuedTurn` and `staleQueuedWake`: a queue item whose rows are all detached does not start. Test it, including a batched item.
- [ ] B7 G6 in `wakeTarget` and `answeredSession`: no delivery when the comment author's session is a detached source for the would-be woken session; the comment remains. Test the mention and the reply.
- [ ] B8 FR-015 pin: a deliberate `send_to_session` from a detached child and from a detached grandchild to `P` is queued. The test must fail if G1 or any other gate is applied to the deliberate branch.
- [ ] B9 Regression: a non-detached sibling's completion, Todo settle and quiet escalation wake `P` exactly as before.

## Part C: Surface, creation flag, manifest, docs (after A)

- [ ] C1 `POST /api/sessions` and `POST /api/delegations` accept `notifyParent: boolean`:
  - 400 on a non-boolean;
  - `false` writes the detachment (`created_by = "creation"`) in the same transaction as the parent link, before the first turn is enqueued;
  - on a delegation, the FR-005 refusal runs before any Todo or session change;
  - a delegation landing in a live session detaches (delegator, that session).
- [ ] C2 Skip `armChildWatch` at the four call sites for a child created detached. Test it.
- [ ] C3 The brief text when `notifyParent: false`, in `delegation-handoff.ts` and the new-session brief: the delegator is not listening, so leave the outcome on the Todo. Test the framing.
- [ ] C4 MCP:
  - `stop_session` `detach` per contracts/mcp.md;
  - `notifyParent` forwarded by `spawn_session` and `delegate_task`;
  - hints updated (no "reply wakes you" when detached);
  - `tool-manifest-expectations.ts` updated;
  - handler tests for each.
- [ ] C5 Manifest:
  - measure the Pi delta with the test's tokenizer;
  - cut "for the new session" from `delegate_task.fallbackMode`;
  - rebase `MAX_MANIFEST_TOKENS` and the three attested entries by the measured amount, with a rebase comment in the house form;
  - stop and report if Pi's delta exceeds 50.
- [ ] C6 `docs/session-detach.md`:
  - behaviour;
  - the 14 gated paths in plain words;
  - the deliberate-message exception;
  - escalation routing;
  - the FR-005 refusal;
  - re-attach;
  - `notifyParent`.
  - Link it from the docs that describe `spawn_session` and `delegate_task`.

## Part D: Web (after A; User Story 5)

- [ ] D1 Parent session page:
  - each child carries a detached marker with the time and suppressed count;
  - a Detach or Re-attach control calls the routes as the operator;
  - refusals show their reason, including the blocking Todos.
- [ ] D2 Child session page: "Parent stopped listening at <time>" when `parentDetached` is set.
- [ ] D3 Component tests, plus before and after screenshots from a sandbox.

## Part E: Principal QA round 1 fixes (after I3)

Each task needs a red/green test through the real entry point, one that fails when the fix is
removed. Start from QA's repros where they exist.

- [x] E1 FR-004a, one reporting walk:
  - `reportingChildrenOf` (detachments.ts), `reportsUpToSession` (session-detach-api.ts), the
    relay's `reportsUpTo` (employee-session-delegation.ts), FR-005's subtree, the gates' subtree
    walk and `openChildrenOf` (child-watch.ts) all use one walk;
  - the walk counts a delegation landed in a live session whose brief turn has not started.
  - Tests: detach by id and detach-all both cover a delegate with a pending landed brief; its
    later report is gated; a session that a foreign delegation later landed in does not keep
    `P`'s heartbeat armed after detach-all.
- [x] E2 FR-005 judged the way the gate picks its target: `todosWaitingOnWakes` uses the
  child-settle wake's owner-session resolution (`parentOwnerSession`), not only execute links.
  This also fixes the employee-session branch that can never count today.
- [x] E3 FR-005a backstop in G2: a settle wake whose target is `P` is delivered when its parent
  Todo is executing or blocked and `P` is that Todo's owner session at wake time. It is not
  counted as suppressed. Tests (QA R1–R5):
  - a reopened Todo;
  - creator or owner without an execute link;
  - a backlog child executed later by the subtree, including through `spawn_session` with
    `notifyParent: false`;
  - an owner fallback onto `P`.
  - Also test that a settle to `P` with its parent Todo in in_review is still suppressed.
- [x] E4 FR-006, a landing into a detached session:
  - the landed response reports the stored detachment state;
  - `delegate_task`'s hint is built from the response, not the argument;
  - FR-005 runs on any landing into a session `P` is detached from;
  - no implicit re-attach;
  - update docs/session-detach.md and contracts/mcp.md and http.md to match.
- [x] E5 FR-006a: an idempotent replay echoes the stored state; `notifyParentRefusal` runs before
  the replay answer.
- [x] E6 FR-010 path 7: G1 also judges Todo-sourced rows (`TODO_DELIVERY_DETACHMENT` /
  `detachedTodoSourceFor`), so a replayed `todo-quiet-escalation` row is dead-lettered
  `detached` before it writes `P`'s transcript or queue or flips `P` to running. Add a test with
  a Todo-kind row.
- [x] E7 G6 (comments): reproduce QA's suspicion first. Reproduced: a session the Dispatcher started on a Todo below the detached child's Todo, commenting on a Todo its parent created, woke the parent. G6 and the queued-wake withdrawal now walk the Todo tree through one `detachedCommentSourceFor`. A session started by the Dispatcher on a
  Todo below `C`'s @mentions `P`'s employee. If that wakes `P`, have G6 also walk the Todo tree
  (`detachedTodoSourceFor`), the way G2 and G3 do, and add a test. If it does not wake `P`, say
  so with the evidence.
- [x] E8 Nits:
  - the MCP validator says "must be a boolean" for a non-boolean `notifyParent` or `detach`, not
    "is required";
  - a 404 for an unknown :id before auth stays, as decided in part A (session ids are uuids).

## Integration (principal)

- [ ] I1 Merge A–D into this branch and run typecheck, lint, the footguns diff check and the full suite.
- [ ] I2 Run quickstart.md live and attach the evidence to the PR.
- [ ] I3 Principal QA.
