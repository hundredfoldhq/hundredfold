# Contract: calendar MCP tools

## `calendar` (gated core tool)

Built into the belt only when `calendar.enabled` is true (the `notesEnabled` pattern at
`G/mcp/server.ts:120`). Every op calls the HTTP API in calendar-api.md with the session's
caller headers, so authority, privacy, marks and audit are enforced by the gateway, not the
tool. Budget: measured +138 tokens on the pi projection (+132 rpc, +135 openai) for the schema
below; a second case in `tool-manifest-budget.test.ts` builds the belt with the calendar on
and pins the ceiling to the measured total (research R4). `buildTools` takes
`calendarEnabled`, defaulting to **false**, so the existing case is unchanged.

Schema (all fields optional except `op`):

| field | type | notes |
|---|---|---|
| `op` | enum `read`, `set_todo`, `busy`, `time_off`, `override`, `work_block`, `skip`, `link_event`, `run`, `replan_from_now` | |
| `owner` | string | person slot; default the session's requester; required when the session has none |
| `from`, `to` | string | `read`, `time_off` |
| `todoId` | string | `set_todo`, `skip`, and `work_block` when adding |
| `args` | object | the op's fields, below |
| `reason` | string | recorded with the change |

Tool description (measured): "Read or change a user's calendar. op read takes from/to; other
ops take args, described in the calendar skill; errors name the fields an op needs."

`args` per op, documented in the shipped skill `calendar` (`T/skills/calendar/SKILL.md`) and
validated by the gateway, whose error names the missing or wrong field:

| op | args |
|---|---|
| `set_todo` | `estimateMin, confirm, progressMin, autoSchedule, minChunkMin, noChunks, dailyCapMin, schedule, deadlineKind, fixedStart, fixedDurationMin` |
| `busy` (busy blocks, not Todo work) | `id?` (omit to add), `title, start, end, allDay, repeat, bufferBeforeMin, bufferAfterMin, remove` |
| `override` | `day, kind` (`start_later`, `stop_early`, `block`, `off`, `reset`), `ranges` (`["13:00-15:00"]`) |
| `work_block` (a Todo's placed block) | `id?` (omit to add for `todoId`), `start, end, pinned, doneMin, remove` |
| `link_event` | `calendarId, eventId, board?, unlink?, ignore?` |
| `run`, `replan_from_now`, `skip`, `time_off`, `read` | none beyond the top-level fields |

Results are compact text: `read` returns one line per item (`Tue 10:30–11:30 Write report
[block, pinned]`), deadlines and the at-risk list; titles the caller may not read are
"Busy". A result containing private content starts with the private-board notice (FR-077).
Errors are the gateway's error text.

## `calendar-run` toolset (scheduler runs only)

Served as the whole MCP surface of a scheduler-run session (the `board-walk` toolset
pattern at `G/mcp/toolsets.ts:12`). Not on any belt.

| tool | input | output |
|---|---|---|
| `calendar_run_context` | none | the run id, owner, `now`, horizon, the snapshot (schedules, overrides, busy, external, pins, Todos with remaining minutes, estimates and kinds), the placer's replan proposal, and the rules the gateway will check |
| `calendar_run_submit` | `changes[]` (`{op: place\|move\|remove\|estimate, todoId, blockId?, start?, end?, estimateMin?, why}`), `summary`, `decidedAgainst[]?` | applied, rejected with reasons, the at-risk list |

A run may call `calendar_run_submit` once, from the run's own session, while the run is
`running`; otherwise `409 run_closed` (closed, past its deadline, interrupted by a restart, or
another session).
Estimates set by a run are always `suggested` (FR-013).
