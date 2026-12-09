# Tasks: Detach a Session from a Todo

Three parts, each its own branch and pull request, reviewed on its own. Part 1 goes first;
parts 2 and 3 start once part 1's routes and tree response are on its branch (part 3 can start
earlier against `contracts/http.md` with mocked responses).

Every part: red test first where a task fixes or gates an existing path (Principle III: revert
the line, watch the test fail); run only the touched test files while iterating, the package
suite once at the end; a live sandbox run per `quickstart.md` for the steps the part owns.

## Part 1: store, detach/re-attach, Dispatch truth (server)

- [ ] T001 `work-items/todo-detachments-schema.ts` + registration in `work-items/migrate.ts` (required + additive, as `session_detachments`). Migration test on an existing database.
- [ ] T002 `work-items/todo-detachments.ts`: the D1 reads and the D2 transaction (steps 1–9), D4 re-attach. Unit tests: every step's row effect; already-detached and already-attached no-ops; `NOT_A_ROOT`, `REATTACH_CONFLICT`, `SESSION_LINKED_ELSEWHERE`, `NOT_DETACHED`.
- [ ] T003 Concurrency: detach vs delegation to the same employee, in both orders (a delegation that commits first has its queued brief withdrawn; one that commits after starts a new session). Detach vs `resolveEmployeeSession`.
- [ ] T004 D3: spend includes detached sessions whose link is NULL, and moves with a relink to another Todo; `deleteSession(s)` refuses a session with a detachment row.
- [ ] T005 D4: `assertSessionMayLink` refuses relinking a session to the Todo it is detached from; linking it to another Todo succeeds.
- [ ] T006 D8 (FR-010): `existingExecution` idle branch requires `canMessageSession`. Red test: stop the assignee's idle session, then Dispatch → 201. Keep the idle-not-stopped refusal test green.
- [ ] T007 D9: `gateway/todo-session-detach-api.ts`, both routes per `contracts/http.md`, Dispatch's authority, `department-scope/rules.ts` rows (the enumeration test), board members refused. Route tests for every status in the contract.
- [ ] T008 D5: `STOP_CHOICE_REQUIRED`; stop-and-detach commits the detach before `stopSession`; a running S stopped this way leaves the Todo `executing` (test the reconcile outcome); a stop failure is reported and the detach stands.
- [ ] T009 D6: `readTodoSessionTree` adds `detached` (expanded subtrees, excluded from totals) and `dispatch` (read-only use of the same checks Dispatch makes). Export the read-only check from `todo-dispatch.ts`; test that `dispatch.allowed` agrees with a real Dispatch call in each state of the spec's reproduction table.
- [ ] T010 Events `session_detached` / `session_reattached`: `event-log.ts` union, `member-serialise.ts` (visible to members), `board-hooks/events.ts` names. Session payload `todoDetachment` (FR-014).
- [ ] T011 Live sandbox: quickstart steps 3–8 over HTTP.

## Part 2: delivery and authority gates (server)

- [ ] T012 T1: `unlinkedExecutors` skips sessions with an open detachment from the Todo. Red test: detach the assignee's session that last moved the Todo to `executing`, then Dispatch → 201.
- [ ] T013 T2: owner-session resolution never returns a session detached from that Todo. Test: a child Todo settles under a parent whose delegator session was detached → no wake reaches it; the parent's current owner session (if any) gets it.
- [ ] T014 T3: `deliverIntoSession` refuses a target detached from `delivery.workItemId`. Tests for each kind: `todo-mention`, `todo-reply` (a reply to the detached session's own comment), `todo-agent-reply`, `todo-quiet-escalation`, `todo-child-settled`.
- [ ] T015 T4: the message route's callback branch dead-letters a claimed `work-item` delivery to a detached target as `todo-detached` (retry and boot replay).
- [ ] T016 T5 (FR-007): a session caller detached from the Todo gets 403 `SESSION_DETACHED_FROM_TODO` on status, assign, dispatch-config, labels and delegations; its comments succeed. Mutate each gate once and confirm its test fails.
- [ ] T017 A deliberate `send_to_session` to a detached session is still delivered.
- [ ] T018 Live sandbox: quickstart step 5 (mention, reply, delegation) with the fake engine.

## Part 3: Todo page and chat (web)

- [ ] T019 `lib/todo-session-detach-api.ts` and the wire types in `lib/session-tree-api.ts` (mirror `sessions/session-tree.ts`).
- [ ] T020 Tree row action (operator controls only); dialog for running/waiting with "Stop and detach" default, "Detach only", Cancel; inline refusal text from the server.
- [ ] T021 Detached group: collapsed "Detached (n)", when/by whom, Re-attach; `REATTACH_CONFLICT` shown inline.
- [ ] T022 Rail: Dispatch iff `dispatch.allowed`; otherwise name the holder with Open and Detach. Remove the client-side liveness guess for the button.
- [ ] T023 Comment marker for comments whose `sessionId` is a detached root; `whisper.tsx` wording for the two events.
- [ ] T024 Chat: `TodoDetachedNotice` beside `ParentDetachedNotice` when the session payload has `todoDetachment`.
- [ ] T025 Tests on the real router, not only MemoryRouter, for the dialog and the rail. Screenshots before and after (rail, dialog, Detached group, marker, notice) at desktop and phone width, attached to the PR.
