# Implementation Plan: Quick actions on a Todo

**Branch**: `spec/quick-actions` | **Date**: 2026-12-29 | **Spec**: [spec.md](spec.md)

**Status**: waiting for the operator's approval. Nothing is built.

## Summary

An action is a named message kept in a department's or an agent's file. Using one is the operator's `@mention` without the comment:
the same rule picks the chat, the same outbox delivers it once, and it hands over no work and no rights. What is new is a record of each use that follows
the turn to its end, a check that what is sent is what was last approved, and the screens. Two additive tables, no agent tool, no config key.

## What exists today

Checked on `main` at 9de1dc160. Paths are under `packages/`.

| `path:line` | What it is | Used how |
|---|---|---|
| `hundredfold/src/gateway/todo-comment-routing.ts:171` | `wakeTarget`: the chat a mention goes to | Its employee branch moves to a module runs share (R1) |
| `hundredfold/src/gateway/todo-employee-session.ts:72`, `:198`, `:221`, `:254` | Deliver, first turn, the chat already there, start one | The first turn's message and queue row commit with the run's; a way to look without taking the row |
| `hundredfold/src/sessions/registry.ts:3214`, `:3429` | The outbox: claim and accept | Unchanged |
| `hundredfold/src/decisions/service.ts:356`, `:532` | An operator's answer sent through the outbox, and sent again at boot | The pattern followed |
| `hundredfold/src/gateway/web-session-dispatch.ts:138` | A turn starts for a queue row | One call beside it (R2) |
| `hundredfold/src/sessions/steered-deliveries.ts:68` | A running turn took a message in, or the engine runs it after the turn | One call, told which |
| `hundredfold/src/sessions/settled-listeners.ts:14` | A session settled, was stopped, or let a held reply go | One listener, registered before the archive's; it ignores the last |
| `hundredfold/src/gateway/external-turns.ts:131`, `:559` | How the prompt of a Claude turn outside the gateway is read, and what happens at its Stop | The run's text read as the gateway's, and one call |
| `hundredfold/src/engines/claude-interactive.ts:4198` | Whether a turn in the terminal is working | Made public on `TypedTurnEngine`; asked by the sweep |
| `hundredfold/src/gateway/web-session-dispatch.ts:92`, `callback-queue-recovery.ts:21`, `own-delivery.ts:65` | Drop a queued message or delivery that has gone stale | One reason more: its run has ended (R2) |
| `hundredfold/src/sessions/login-stops.ts:177` | "Retry after signing in" puts a finished row back | Why those three ask, and an entry goes with its run |
| `hundredfold/src/sessions/restart-resume-window.ts:88` | Whether a restart will carry a turn on | Asked by the sweep |
| `hundredfold/src/gateway/callback-queue-recovery.ts:80` | A delivery's row is kept when its engine is gone | Why the sweep takes a row back (R2) |
| `hundredfold/src/gateway/api.ts:2520`, `:2534`, `:2591`, `session-stop.ts:138` | Delete, archive, reset and stop a chat | One call each |
| `hundredfold/src/sessions/turn/sync-transcript.ts:36` | Which notifications a chat that changes engine is told of | One kind more |
| `hundredfold/src/work-items/dispatch-config.ts:272` | What a new chat on a Todo starts with, or why it cannot | Asked for `unavailable` too |
| `hundredfold/src/apps/side-session-hook.ts:52` | `carriesOn`: a cut-off turn that goes on | Moves to a shared module; second user |
| `hundredfold/src/sessions/owed-turns.ts:65` | Whether a turn is still owed | Asked by the sweep |
| `hundredfold/src/gateway/work-item-status-lane.ts:75`, `:153`, `:221`, `work-item-ancestor-close.ts:65` | Who may close a Todo | Not touched (R3) |
| `hundredfold/src/sessions/registry.ts:1837` | Whether the operator is talking in a chat | Not touched: a run is not that (R3) |
| `hundredfold/src/work-items/department-scope.ts:105`, `calendar/privacy/dispatch-refusal.ts:99` | Who may hold a Todo or be started on it | Asked for each recipient |
| `hundredfold/src/work-items/board-of.ts:7`, `project-membership.ts:48` | A Todo's board and project | Which places apply |
| `hundredfold/src/gateway/department-store.ts:88`, `:127` | Writes a department's file | Its atomic replace is shared |
| `hundredfold/src/gateway/department-registry.ts:182`, `:231` | A confined department keeps its scope without its file | Why some files are not created (R4) |
| `hundredfold/src/gateway/org-yaml-files.ts:73`, `:124` | Finds and writes an agent's file | A writer for one key, atomic. `quickActions` stays out of `WRITABLE_FIELDS` |
| `hundredfold/src/board-hooks/payload.ts:40`, `board-walk/pr-state.ts:30` | The Todo's pull request, first link | The same texts, all links |
| `hundredfold/src/work-items/migrate.ts:518`, `:574` | How an additive table is registered | The two tables join |
| `hundredfold/src/work-items/event-log.ts:32` | Kinds of event | One more |
| `hundredfold/src/gateway/project-events.ts:57`, `:74` | A Todo's history as each reader may have it | Run events go the same way |
| `hundredfold/src/gateway/work-item-payload.ts:231`, `:269` | A Todo for the board, and a page of them | One field, read once for the page |
| `hundredfold/src/accounts/member-serialise.ts:445` | What a member's timeline carries | Run events, short or whole |
| `hundredfold/src/gateway/control-plane-routes.ts:12`, `department-scope/rules.ts:120`, `accounts/member-routes.ts:81`, `private-read-rules.ts:36` | Which callers reach which routes, and what holds each read | Every new route is placed |
| `hundredfold/src/gateway/held-router.ts:60`, `remote-mcp/rules.ts:25` | What a member's agent and the connector may call | Not touched: nothing here is theirs |
| `hundredfold/src/gateway/private-boards.ts:74`, `:104` | Boards made without a folder | Why a save makes one (R4) |
| `hundredfold/src/calendar/privacy/feed.ts:50` | Who gets a live frame | Unchanged: frames name the Todo alone |
| `hundredfold/src/mcp/__tests__/tool-manifest-budget.test.ts:11` | Ceiling 4,960 | Unchanged: no tool |
| `web/src/routes/todos/board/card-menu.tsx:290`, `:343`, `:414` | The menu of cards, list rows and sub-Todo rows | One row under Open, and one phone view |
| `web/src/routes/todos/board/project-menu.tsx:64`, `:108` | A flyout on desktop, a sheet on a phone | The pattern followed |
| `web/src/components/ui/menu-search.tsx:24`, `notices.tsx:90` | Search in a menu; notices | Used as they are |
| `web/src/components/global-search/verbs.ts:25`, `web/src/lib/commands/catalog.ts:70` | "Todo: Move…" | One more verb |
| `web/src/components/shell/tabs/app-tabs.ts:24`, `web/src/routes/settings/navigation-section.tsx:94` | Settings sections; a list to reorder | A section; the list moves to a shared file |
| `web/src/components/chat/agent-relay.tsx:41` | A notification drawn by its `meta.kind` | The pattern for the chat's message |
| `web/src/routes/todos/task-page/whisper.tsx:102` | A line in the activity | One more |

## Technical Context

**Language**: TypeScript; Node gateway, React web app. **Storage**: YAML files for actions; SQLite through better-sqlite3 for runs and
approved forms. **Testing**: vitest; Playwright for journeys in a sandbox instance. **Performance**: SC-007. **Scale**: 30 actions a place, tens of departments and agents.
**Constraints**: additive schema, zero manifest tokens, per-file size and lint floors (`api.ts`, `registry.ts` and `card-menu.tsx` gain only calls).

## Constitution Check

- **II, direction**: rung 4, and rung 3 where the recipient may close Todos: they finish what the operator would close by hand. The spec says why it stops there. A
  run starts one turn, on the operator's press, so there is no spend to bound.
- **III**: no bug is claimed.
- **IV**: rung 1. No tool, parameter or prompt text. Why not a custom app: research R4.
- **V**: no extension point, config key or "other kinds of action". What moves to shared modules has two users: the mention's chat rule, `carriesOn`, the
  file writer and the reorder list.
- **VI**: resolving a list, the run's life, approval, `shown` and every privacy answer are branching logic, so they get tests. Menus and settings get journeys.
- **VII**: the table above.
- **VIII**: `todo-comment-routing.ts` says who a comment wakes; its header is corrected when the rule moves.

**Post-design check**: passes. Nothing for Complexity Tracking.

## Decisions

| # | Decision | Why |
|---|---|---|
| P1 | A run is a mention without the comment, in the same code | R1, SC-005 |
| P2 | The run follows its queue row and turn; a sweep ends what was missed | R2, FR-044 |
| P3 | New chats are linked `consult`, deliveries are notifications | R3: the recipient's right to close is as it was, no wider and no narrower |
| P4 | Actions in files, read on request; writes are one operation with a revision | R4, FR-003, FR-005, FR-034 |
| P5 | A save makes a department's missing folder, but no file for a confined department that has lost its own | R4: FR-003; the file would open the department |
| P6 | The form each person last approved is in the database, whole | R5: a file can be edited by an agent, and the confirmation names what changed |
| P7 | `shown` covers the whole action, and is worked out again when it is sent | R6, FR-032 |
| P8 | A session learns of a run from the Todo's history alone, in its short form | R7, FR-036, FR-070 |
| P9 | Text from the Todo is tagged and escaped, wherever it stands | R8, FR-012 |
| P10 | The board asks for the list, not the menu | R9, FR-051 |
| P11 | One action on one Todo has one unfinished run, by a unique index | "Used twice" holds across tabs and people |
| P12 | "Try again" is a new run that asks | Part of the first may have been done |
| P13 | Confirming cannot turn "ask first" off; only a save in Settings can | R5, FR-034: an agent could take the line out of the file, and "Deploy" is confirmed by habit |
| P14 | A message never runs after its run has ended: ending takes it back, and the places that start a turn refuse it | R2: "Try again" would send it twice |
| P15 | A message an engine other than Claude runs after its turn ends the run as `not_followed` | R2: the gateway never gets that reply |
| P16 | A signed-out login ends the run; signing in does not send the message | R2: that may be days later, or never |
| P17 | In a terminal turn, only the Stop makes a run `replied` | R2: opening the chat stores half a reply |

## Order

Units are in [tasks.md](tasks.md), each with its own pull request into `feat/quick-actions`, which has one pull request to `main`.
Department, project and agent actions are resolved by one function, so all three are in from the first unit.

A usable first version is units A to D with actions written in the file. Settings follow in unit E.

## Risks

| Risk | Answer |
|---|---|
| An agent gives itself the operator's word | Routes refuse every session; an action changed in the file asks; both are tested by every route (SC-004). An agent with a shell that sets out to pass as the operator is outside this, as spec 005 says |
| One press too many now that nothing asks | One unfinished run for each action and Todo, a notice that opens the chat, and "ask first" for those that need it |
| A run never ends on the card, or ends while the agent is at work | The sweep's table (R2), a test for each of its rows, and each ending in quickstart.md. R2 comes from reading the code, so unit B starts with a prototype of it (T009) |
| A private name leaks through a surface nobody listed | Records hold references; SC-009's test walks the gateway's route table, as spec 018's does |
| Moving the mention's chat rule breaks mentions | The move is its own commit with mention tests unchanged; SC-005's test compares the two over every combination |
| Saving in Settings loses comments in a file | As saving a department does today. Settings says so beside the file's name |

## Project Structure

```text
packages/hundredfold/src/quick-actions/
  schema.ts  icons.ts  files.ts  resolve.ts  approvals.ts  message.ts
  runs-schema.ts  runs.ts  run-lifecycle.ts  run-view.ts  send.ts
packages/hundredfold/src/gateway/quick-actions-api.ts  operator-wake.ts
packages/hundredfold/src/sessions/turn-carries-on.ts
packages/hundredfold/src/shared/atomic-yaml.ts
packages/web/src/lib/quick-actions-api.ts
packages/web/src/routes/todos/quick-actions/    # flyout, sheet, confirmation, chip, reply
packages/web/src/routes/settings/quick-actions/
docs/quick-actions.md
```
