# Tasks: Quick actions on a Todo

Waiting for the operator's approval of [plan.md](plan.md).

Units are pull requests into `feat/quick-actions`, which has one pull request to `main`. `[P]` marks a task that can run beside the others of its
unit. `[US1]` to `[US6]` are the spec's stories.

| Unit | What | Needs | Wave | Review |
|---|---|---|---|---|
| A | Files, the rules, fingerprints, the message | approval | 1 | senior |
| B | Runs: sending, following, ending | A | 2 | principal |
| C | Routes and privacy | B | 3 | principal |
| D | Web: menu, sheet, confirmation, card | C's shapes from contracts/ | 3 | senior |
| E | Web: Settings | C's shapes | 3 | senior |
| F | Web: Todo page, palette, activity, chat | D | 4 | senior |
| G | The whole: journeys, privacy sweep, speed, docs | all | 5 | principal |

Every unit: red test first where behaviour changes; only the touched tests while working; the full suite once at the end, with workers
capped; screenshots of every changed screen at 1440×900 and 390×844, light and dark, on the pull request; no internal ids, names or hosts in code, text or
images. Paths are under `packages/hundredfold/src/` unless they say `web/`.

## Unit A: files and rules (US1, US3, US5, US6)

- [ ] T001 Re-pin plan.md's references on the new base, and correct any that moved.
- [ ] T002 [US3] `quick-actions/schema.ts`, `icons.ts`: read and check one action (data-model.md, the field table). A test for each row, for two of one name, and for the 31st.
- [ ] T003 [US3] `shared/atomic-yaml.ts` from `gateway/department-store.ts:127`; `quick-actions/files.ts`: read a place, its revision and problems. Tests: a file that does not parse, unknown keys, no file, a project id that is not the department's.
- [ ] T004 [US3] The writes of contracts/http.md in `files.ts`. Tests: a stale revision; a rename that follows into `turnedOff`; unknown keys kept, `scope` among them; a confined department without its file is refused and stays confined; an agent's file through `gateway/org-yaml-files.ts`, and a personal agent's by its person alone.
- [ ] T005 [US1] [US5] [US6] `quick-actions/resolve.ts`: the list (data-model.md, Resolving a list), without recipients. SC-008's table is its test.
- [ ] T006 [US1] `quick-actions/runs-schema.ts`: both tables, registered in `work-items/migrate.ts`. Test: a database an older build has used boots, and the older build boots on the new one.
- [ ] T007 [US1] `quick-actions/approvals.ts` (research R5). Tests: saved, confirmed, edited by hand, edited back; another person; reorder and turn off approve nothing else; a hidden action that shows again through the file, hidden by Settings and by hand.
- [ ] T008 [P] [US1] `quick-actions/message.ts` (contracts/message.md). Tests: SC-006 with a title that closes the tag, one with a placeholder in it, and one with line breaks; the lines left out.

**Checkpoint**: given files and a Todo, the list is right, with no route, run or screen.

## Unit B: runs (US1, US2)

- [ ] T010 [US1] `gateway/operator-wake.ts`: the employee branch of `wakeTarget`, moved, in a commit of its own with the mention tests unchanged. Correct the header of `todo-comment-routing.ts`.
- [ ] T011 [US1] In `gateway/todo-employee-session.ts`: find the chat without taking its row, for `starts`; and write a first turn's message, queue row and the run's `queue_item_id` in one transaction. Test: looking changes no table.
- [ ] T012 [US1] Every pull request of a Todo, newest first, from the texts `board-hooks/payload.ts:40` reads. Its own answer does not change.
- [ ] T013 [US1] Recipient, `available`, `asks` and `shown` in `quick-actions/send.ts`. A test for each row of data-model.md's two tables, and for each fact that changes `shown`.
- [ ] T014 [US1] Sending, in one transaction (contracts/http.md). Tests: the same `requestKey` twice; two tabs at once; SC-005 over every combination of chats, against a mention; a boot with a run that has neither delivery nor queue row delivers it once (SC-003).
- [ ] T015 [US2] `sessions/turn-carries-on.ts` from `apps/side-session-hook.ts:52`; `quick-actions/run-lifecycle.ts` with its four calls (research R2). A test for each arrow and each `reason` in data-model.md, for a message taken in by a running turn, and for one run after it.
- [ ] T016 [US2] A restart while waiting and while working; a usage limit that lifts, on the same model and on another; a newer message that cuts the turn off.
- [ ] T017 [US2] The sweep. Test: each hook removed in turn, the run still ends.
- [ ] T018 [US2] Closing. Tests: a recipient with `closeTodos` closes from review in a run's turn, and the run ends `replied` with `closed_by`, though the chat is archived; one with an earlier hand in it is refused; the Todo's own agent is refused; `asOperator` is refused in a turn a run started; the same cases by a mention give the same answers.

**Checkpoint**: a script in a sandbox sends a run and watches it end every way quickstart.md lists.

## Unit C: routes and privacy (US1 to US6)

- [ ] T020 [US1] [US3] `gateway/quick-actions-api.ts`, as contracts/http.md. Each code in its tables has a test.
- [ ] T021 [US1] Place every route: `control-plane-routes.ts`, `department-scope/rules.ts`, `held-router.ts`, `accounts/member-routes.ts`. SC-004's test calls each as an agent's session, a scoped one, a member, a member's agent and the connector.
- [ ] T022 [US2] The event kind, and what each reader is told of it in `gateway/project-events.ts` and `accounts/member-serialise.ts` (FR-036, research R7). Tests: a Todo moved off a private board; a board made private later; a removed personal agent; a session, whose answer names nothing and which is not marked.
- [ ] T023 [US2] `quickAction` on a Todo's compact and full payloads, read once for a page, never for a session; the frame on each change of state.
- [ ] T024 [P] [US3] Answers about departments, agents and the org are as before for a file with actions (FR-070). The manifest test passes with its ceiling unchanged.

**Checkpoint**: quickstart.md's refusals and endings work with curl.

## Unit D: the menu and the card (US1, US2, US4)

- [ ] T030 [US1] `web/src/lib/quick-actions-api.ts` and the board's request for the list as a menu opens (research R9). Test: a row chosen before `shown` arrives asks.
- [ ] T031 [US1] The row and flyout in the card's menu: headings, recipients, reasons, search past eight, "Edit quick actions", and the row that sets them up (mock-ups `qa-menu`, `qa-unavailable`). It is there for cards, list rows and sub-Todo rows through `card-menu.tsx`, and not in a member's menu.
- [ ] T032 [US1] The confirmation: facts, message, note, a choice of pull request, and what changed (mock-up `qa-confirm`).
- [ ] T033 [US2] The notice when sent, the card's chip, the reply and the failure (mock-ups `qa-sent`, `qa-result`, `qa-failed`), "Mark done" through the board's own move, and "Try again".
- [ ] T034 [US2] The notice when somebody else closed the Todo during the run (mock-up `qa-closed`).
- [ ] T035 [US4] The phone's sheets (mock-ups `m-qa-sheet`, `m-qa-confirm`, `m-qa-result`), and the keyboard: Shift+F10 to a sent action, and focus back on the card.

**Checkpoint**: the main journey works with actions written in the file.

## Unit E: Settings (US3, US5, US6)

- [ ] T040 [US3] The Quick actions section and "Actions for" (mock-ups `qa-settings`, `qa-where`), opened on the right place from the menu, a department and an agent.
- [ ] T041 [US3] The list: order (the reorder list from `navigation-section.tsx:94`, moved to a shared file), on and off, problems, what will ask, and the file's name.
- [ ] T042 [US3] The editor (mock-ups `qa-edit`, `m-qa-edit`): placeholders, statuses, recipient with whether they may close Todos (FR-037), delete, and a save that was refused keeps what was typed.
- [ ] T043 [US3] The three drafts (FR-045) and "Copy from…".
- [ ] T044 [P] [US6] A project's page: its department's actions, turning one off, replacing one, and the warning on a rename (mock-up `qa-project`).
- [ ] T045 [P] [US5] An agent's page (mock-up `qa-agent`).

**Checkpoint**: SC-002, timed.

## Unit F: the other ways in (US2, US4)

- [ ] T050 [US4] The Todo page's button, its run and its reply, desktop and phone.
- [ ] T051 [P] [US4] "Todo: Quick Action…" in `web/src/lib/commands/catalog.ts` and `global-search/verbs.ts`.
- [ ] T052 [P] [US2] The activity line and its run, short or whole (`whisper.tsx`, `activity-feed.ts`).
- [ ] T053 [P] [US2] The message in the chat (contracts/message.md), in every place a chat is drawn, search included.

## Unit G: the whole

- [ ] T060 SC-009: a private project's name and a personal agent's action, looked for by an account that may not read them, on every route in the gateway's table, in frames and errors, and after the Todo has moved to an open board.
- [ ] T061 quickstart.md in a sandbox with a real engine, desktop and phone, with SC-001's clicks counted and SC-002 timed.
- [ ] T062 [P] SC-007 on a board of 500 Todos, against `main`.
- [ ] T063 [P] `docs/quick-actions.md`, and a line in `docs/todos.md`, `docs/departments.md` and `docs/agents.md`: the file format, who may close a Todo, and what asks.
- [ ] T064 An older build starts on the upgraded database and files, saves a department, and the actions are still there.
- [ ] T065 Contrast, clipping and touch sizes on every new surface (FR-053).
- [ ] T066 With no actions set up, every screen of quickstart.md is as on `main` but for the row and the button (FR-071).

## Requirements to tasks

| Requirements | Tasks |
|---|---|
| FR-001 to FR-004 | T002, T003, T041 |
| FR-005, FR-006 | T004, T020, T040 to T045 |
| FR-007 to FR-009 | T004, T005, T044 |
| FR-010 to FR-014 | T008, T012, T032 |
| FR-020 to FR-023 | T010, T011, T014, T016 |
| FR-024 | T013 |
| FR-030 | T021 |
| FR-031, FR-037 | T018, T042 |
| FR-032, FR-034 | T007, T013, T030, T032 |
| FR-033, FR-036 | T006, T022, T052, T060 |
| FR-035 | T020, T021, T060 |
| FR-040 to FR-043 | T023, T033, T034 |
| FR-044 | T015 to T017, T033 |
| FR-045 | T043 |
| FR-050 to FR-053 | T031, T035, T050, T051, T062, T065 |
| FR-070, FR-071 | T024, T066 |
| SC-001 to SC-009 | T061; T061; T014; T021 and T018; T014; T008; T062; T005; T060 |
