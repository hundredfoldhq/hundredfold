# Tasks: Detach a Session from a Todo

Three parts, each on its own branch with its own pull request and review. They land on `main`
together. Without the Part 2 gates, a detached session still receives owner wakes and can
still write to the Todo.

- **Part 1** branches from `main` and opens the feature PR, titled "todos: detach a session
  from a Todo".
- **Part 2** branches from Part 1's branch, and its PR targets Part 1's branch.
- **Part 3** may start at once against `contracts/http.md` with mocked responses. It rebases
  onto Part 1's branch once T009 lands there, and its PR targets Part 1's branch.
- The feature PR is marked ready only after Parts 2 and 3 are merged into it and the whole
  is reviewed once more.

Every part:
- write the red test first wherever a task fixes or gates an existing path (Principle III:
  revert the line and watch the test fail);
- run only the touched test files while iterating, and the package suite once at the end;
- do a live sandbox run per `quickstart.md` for the steps the part owns.

## Part 1: store, detach/re-attach, floor, tree, Dispatch truth (server)

- [x] T001 `work-items/todo-detachments-schema.ts`, registered in `work-items/migrate.ts` as a required, additive table (as `session_detachments` is). Migration test on an existing database.
- [x] T002 `work-items/todo-detachments.ts`: the D1 reads, the D2 transaction (steps 1–9, the already-detached check first), and D4 re-attach (holder slot, including the root slot). Unit tests:
  - each step's effect on its rows;
  - the no-op cases;
  - `NOT_A_ROOT`, `REATTACH_CONFLICT`, `ANCESTOR_DETACHED`, `SESSION_LINKED_ELSEWHERE`, `NOT_DETACHED`;
  - step 5 (brief rows) and step 7b (the X set computed before `delegator_session_id` is cleared; spec 010 rows written with actor `todo-detachment:<wid>`; an already-open operator S→X row is skipped and survives re-attach; re-attach removes only rows with this actor).
- [x] T003 Concurrency: detach against a delegation to the same employee, in both orders (a brief queued first is withdrawn; a delegation that comes after starts a new session), and against `resolveEmployeeSession`.
- [x] T004 D2a evidence floor: execute-role detaches only, at S's last activity; `latestEvidenceFloorAt` gets its `session_detached` clause; `runsSinceOperatorResume` / `latestOperatorResumeAt` take the same floor; both floor functions return the maximum across their clauses; recovery drops runs with `error = 'detached'`. Required tests:
  - detach an idle S that has an open run and an older failed attempt E (a separate session), run reconcile and recovery: T stays `executing` with no incident;
  - detach S after a newer S2 failed: S2's failure still classifies;
  - detach a review root: no floor;
  - an operator floor first, then a detach whose S.lastActivity is earlier: both floors stay at the operator's;
  - a brief lands in S (opening a run), then S is detached (T003's ordering): recovery drops the run, and there is no incident.

  Mutate the floor and watch it fail.
- [x] T005 D3 spend (Todo, tree, department) moves with a relink and is never counted twice. `deleteSession(s)` refuses a session with a detachment row; `/new` treats a detached S like a linked one; `todosWorkedSince` ignores runs closed by a detach.
- [x] T006 D4: `assertSessionMayLink` refuses linking S to the Todo it is detached from **or any descendant** (including `land_on_work_item` on a child Todo); linking it to a Todo outside that tree succeeds.
- [x] T007 D8 (FR-010) and T1 (A3). Red tests:
  - stop the assignee's idle session, then Dispatch → 201;
  - detach the session that last moved T to `executing`, then Dispatch → 201.

  The idle-but-not-stopped refusal stays green.
- [x] T008 D9 routes per `contracts/http.md`: operator-only authority (no scoped-human caller exists); session callers 403 (including S re-attaching itself); board members closed by construction; `department-scope/rules.ts` rows (the enumeration test passes). A route test for every status in the contract.
- [x] T009 D5 and D6:
  - **D5:** effective status for `STOP_CHOICE_REQUIRED` (idle with background work, interrupted with a resume pending); detach commits before the stop; `stopped` is written after the stop; a failed stop leaves the detach in place.
  - **D6:** the live walk prunes detached sessions (S under a live Dispatcher leaves the live tree; nothing appears twice); `detached` and `totals`; `dispatch` agrees with a real Dispatch call in every state of the spec's reproduction table; `boundTree` bounds `detached` and `dispatch.sessionId` (test with a session from outside the department).
- [x] T010 Events `session_detached` / `session_reattached`: `event-log.ts` union, internal in `member-serialise.ts`, `board-hooks/events.ts` names. The session payload's `todoDetachment` (FR-014).
- [x] T011 Live sandbox: quickstart steps 3, 4, 6, 7, 8 over HTTP, with S delegated by a Dispatcher.

## Part 2: delivery and authority gates (server)

- [x] T012 A2: `dispatcherHasHandedOff` is judged from the Todo's delegation history: `session_linked` (`via: delegation`) or `delegation_landed` (a brief landed where no link changed), actor = the Dispatcher. Tests:
  - Dispatch; D1 spawns S; detach-only S; S replies → D1 is not woken, and its `delegate_task` is refused;
  - Dispatch on a `blocked` Todo lands the brief in an idle S; detach S → D1 stays spent.
- [x] T013 T2: owner-session resolution and quiet-watch's `reporting` target skip sessions detached from the Todo or any ancestor. Tests:
  - T's child Todo settles, and S was its delegator → S is not woken;
  - a child Todo S created goes quiet → S gets no escalation.
- [x] T014 T3 at `claimSessionDelivery(WithinSourceLimit)` for `source_kind work-item`, by Todo or ancestor. A refused claim writes the row dead-lettered `todo-detached` and returns `claimed: false`. Tests:
  - one per kind: `todo-mention`, `todo-reply` (a reply to S's own comment), `todo-agent-reply`, `todo-quiet-escalation`, `todo-child-settled`;
  - one per caller, each treating the refusal as not delivered: the delegation landing, the quiet-watch nudge record, child-settle, comment routing, `deliverIntoSession`.
- [x] T015 T4: the callback branch dead-letters a claimed `work-item` delivery to a detached target as `todo-detached`, on retry and on boot replay.
- [x] T016 T5 (FR-007) and A4: a session caller detached from the Todo (or an ancestor) gets 403 `SESSION_DETACHED_FROM_TODO` on status, assign, dispatch, dispatch-config, labels, delegations, edit, create-under and reparent-into-or-out-of, and its comments still succeed. The structural self-review ban reads execute-role detachment rows: test S → `done` with T5 mutated out. Mutate each gate once and confirm its test fails.
- [x] T017 T6: child-watch `openChildrenOf(S)` excludes sub-Todos of a Todo S is detached from. Test that the hourly wake stops.
- [x] T018 Re-attach replays nothing (FR-008, US3-A3): a mention while S is detached does not reach S after re-attach. A detached reviewer root's verdict is not routed to the Todo. A deliberate `send_to_session` to S is still delivered.
- [x] T019 US1-A5: with the only worker detached, the stall check, quiet watch and recovery treat T as a Todo with no worker (no wake to S; the operator's desk as today).
- [x] T020 Live sandbox: quickstart steps 5 and 6a with the fake engine.

## Part 3: Todo page and chat (web)

- [x] T021 `lib/todo-session-detach-api.ts` and the wire types in `lib/session-tree-api.ts` (mirroring `sessions/session-tree.ts`).
- [x] T022 Tree row action (operator controls only). For a session whose effective status requires it, a dialog offers "Stop and detach" (the default), "Detach only" and Cancel. Server refusal text is shown inline.
- [x] T023 Detached group: collapsed "Detached (n)", when and by whom, Re-attach; `REATTACH_CONFLICT` and `ANCESTOR_DETACHED` shown inline.
- [x] T024 Rail: Dispatch is shown only if `dispatch.allowed`; otherwise it names the holder, with Open and Detach. Remove the client-side liveness guess for the button.
- [x] T025 Comment marker on comments whose `sessionId` is a detached root; `whisper.tsx` wording for the two events.
- [x] T026 Chat: `TodoDetachedNotice` beside `ParentDetachedNotice` when the session payload has `todoDetachment`.
- [x] T027 Tests on the real router, not only MemoryRouter, for the dialog and the rail. Screenshots before and after (rail, dialog, Detached group, marker, notice) at desktop and phone width, attached to the PR.
