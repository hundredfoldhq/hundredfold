# Tasks: Quick actions on a Todo

Waiting for the operator's approval of [plan.md](plan.md).

Units are pull requests into `feat/quick-actions`, which has one pull request to `main`. `[P]` marks a task that can run beside the others of its
unit. `[US1]` to `[US6]` are the spec's stories.

| Unit | What | Needs | Wave | Review |
|---|---|---|---|---|
| A | Files, the rules, approved forms, the message | approval | 1 | senior |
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
- [ ] T004 [US3] The writes of contracts/http.md in `files.ts`. Tests: a stale revision; a rename that follows into `turnedOff`; unknown keys kept, `scope` among them; a confined department without its file is refused and stays confined; a personal board and a board with no folder get one, are as private as before, and a department that is not registered gets none; an agent's file through `gateway/org-yaml-files.ts`, and a personal agent's by its person alone.
- [ ] T005 [US1] [US5] [US6] `quick-actions/resolve.ts`: the list (data-model.md, Resolving a list), without recipients. SC-008's table is its test.
- [ ] T006 [US1] `quick-actions/runs-schema.ts`: both tables, registered in `work-items/migrate.ts`. Test: a database an older build has used boots, and the older build boots on the new one.
- [ ] T007 [US1] `quick-actions/approvals.ts` (research R5). Tests: saved, confirmed, edited by hand, edited back; another person; `askFirst` taken out of the file is named, and still asks after it was confirmed twice, until a save in Settings that types nothing; each other setting that differs is named; deleted in Settings and put back in the file, it asks; renamed in the file, it asks as one not used before; reorder and turn off approve nothing else; a hidden action that shows again through the file, hidden by Settings and by hand.
- [ ] T008 [P] [US1] `quick-actions/message.ts` (contracts/message.md). Tests: SC-006 with a title that closes the tag, one with a placeholder in it, and one with line breaks; the lines left out.

**Checkpoint**: given files and a Todo, the list is right, with no route, run or screen.

## Unit B: runs (US1, US2)

- [ ] T009 [US2] A throwaway prototype of research R2 in a sandbox, before anything of this unit is built on it: a run row, the calls, the sweep and the three refusals, with no routes or screens. Drive every row of the sweep's table and every way back it names, with real Claude and OpenCode for the turn that follows a turn. Correct R2 where it is wrong; the principal reviewer passes that. The code is not kept.
- [ ] T010 [US1] `gateway/operator-wake.ts`: the employee branch of `wakeTarget`, moved, in a commit of its own with the mention tests unchanged. Correct the header of `todo-comment-routing.ts`.
- [ ] T011 [US1] In `gateway/todo-employee-session.ts`: find the chat without taking its row, for `starts`; and write a first turn's message, queue row and the run's `queue_item_id` in one transaction, as the row of contracts/message.md. A mention's new chat is unchanged. Tests: looking changes no table; the row's role and `meta` are the same in a new chat and in one that was there; whether a new chat can start is answered without starting one, for a missing engine and for missing skills.
- [ ] T012 [US1] Every pull request of a Todo, newest first, from the texts `board-hooks/payload.ts:40` reads. Its own answer does not change.
- [ ] T013 [US1] Recipient, `available`, `asks` and `shown` in `quick-actions/send.ts`. A test for each row of data-model.md's two tables, and for each part that changes `shown`: `askFirst`, `showIn` and `needsPullRequest`, each edited between the preview and the confirmation, are refused and approve nothing.
- [ ] T014 [US1] Sending, in one transaction (contracts/http.md). Tests: the same `requestKey` twice; two tabs at once; SC-005 over every combination of chats, against a mention; a boot with a run that has neither delivery nor queue row delivers it once (SC-003).
- [ ] T015 [US2] `sessions/turn-carries-on.ts` from `apps/side-session-hook.ts:52`; `quick-actions/run-lifecycle.ts` with its calls (research R2). Tests: each arrow and each `reason` in data-model.md, by the writer it names; a message taken in by a running turn; one run after it, with a reply that takes longer than two sweeps, on Claude (`working`, then `replied`, its text stored once, and read as the gateway's behind a private board's notice too) and on OpenCode (`not_followed` at once), and one on Claude ended with Esc; the chat opened in the middle of such a turn, which ends nothing, and opened between its last words and its Stop, after which the Stop still ends it with the whole reply; a held reply let go while a run works, which ends nothing; a run whose chat then changes engine.
- [ ] T016 [US2] A restart while waiting and while working; for a run taken in by another message's turn, a graceful restart, a crash, and a restart with the chat over the resume cap or with resumes off (it goes on, goes on, ends as `stopped`); a usage limit that lifts, on the same model and on another; a newer message that cuts the turn off.
- [ ] T017 [US2] The sweep, and `checkRuns` in the stop, reset, archive and delete routes. Tests: each row of research R2's table; each hook removed in turn, the run still ends; a row claimed in the moment it is taken back leaves the run; a run that ended never has its message run later, by each way back in research R2, "Retry after signing in" among them, and with the taking back switched off so that the three refusals are what stops it; a run cut off before its engine read it, whose next turn then fails unread, is not carried by the message after that, while other held text still is; a paused queue is left, and delivers when it goes on.
- [ ] T018 [US2] Closing. Tests: a recipient with `closeTodos` closes from review in a run's turn, and the run ends `replied` with `closed_by`, though the chat is archived; one with an earlier hand in it is refused; the Todo's agent is refused when they worked it, and not when they have `closeTodos` and somebody else did; the owner of an executing Todo above closes it from any open status; `asOperator` is refused in a turn a run started, and allowed as before in one the operator's message started and a run then reached; the same cases by a mention give the same answers.

**Checkpoint**: a script in a sandbox sends a run and watches it end every way quickstart.md lists.

## Unit C: routes and privacy (US1 to US6)

- [ ] T020 [US1] [US3] `gateway/quick-actions-api.ts`, as contracts/http.md. Each code in its tables has a test.
- [ ] T021 [US1] Place every route as the table in contracts/http.md has it: `control-plane-routes.ts`, `department-scope/rules.ts`, `private-read-rules.ts`, and the member's own in `accounts/member-routes.ts`. SC-004's test calls each as an agent's session, a scoped one, a member, a member's agent and the connector, reads too.
- [ ] T022 [US2] The event kind, and what each reader is told of it in `gateway/project-events.ts` and `accounts/member-serialise.ts` (FR-036, research R7). Tests: a Todo moved off a private board; a board made private later; a removed personal agent; each kind of session, whose Todo names the run's id and end and nothing else, and which is not marked; a member with and without the action's place.
- [ ] T023 [US2] `quickAction` on a Todo's compact and full payloads, read once for a page, never for a session; the frame on each change of state.
- [ ] T024 [P] [US3] Answers about departments, agents and the org are as before for a file with actions (FR-070). The manifest test passes with its ceiling unchanged.

**Checkpoint**: quickstart.md's refusals and endings work with curl.

## Unit D: the menu and the card (US1, US2, US4)

- [ ] T030 [US1] `web/src/lib/quick-actions-api.ts` and the board's request for the list as a menu opens (research R9). Test: a row chosen before `shown` arrives asks.
- [ ] T031 [US1] The row and flyout in the card's menu: headings, recipients, reasons, search past eight, "Edit quick actions", and the row that sets them up (mock-ups `qa-menu`, `qa-unavailable`). It is there for cards, list rows and sub-Todo rows through `card-menu.tsx`, and not in a member's menu.
- [ ] T032 [US1] The confirmation: facts, message, note, a choice of pull request, and what changed: each setting by name, and for "ask first" that it goes on asking until it is saved in Settings (mock-up `qa-confirm`).
- [ ] T033 [US2] The notice when sent, the card's chip, the reply and the failure (mock-ups `qa-sent`, `qa-result`, `qa-failed`), "Mark done" through the board's own move, and "Try again".
- [ ] T034 [US2] The notice when somebody else closed the Todo during the run (mock-up `qa-closed`).
- [ ] T035 [US4] The phone's sheets (mock-ups `m-qa-sheet`, `m-qa-confirm`, `m-qa-result`), and the keyboard: Shift+F10 to a sent action, and focus back on the card.

**Checkpoint**: the main journey works with actions written in the file.

## Unit E: Settings (US3, US5, US6)

- [ ] T040 [US3] The Quick actions section and "Actions for" (mock-ups `qa-settings`, `qa-where`), opened on the right place from the menu, a department and an agent.
- [ ] T041 [US3] The list: order (the reorder list from `navigation-section.tsx:94`, moved to a shared file), on and off, problems, what will ask, and the file's name.
- [ ] T042 [US3] The editor (mock-ups `qa-edit`, `m-qa-edit`): placeholders, statuses, recipient with whether they may close Todos (FR-037), delete, saving with nothing typed to agree to a change in the file, and a save that was refused keeps what was typed.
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
| FR-001 to FR-004 | T002 to T004, T041 |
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
