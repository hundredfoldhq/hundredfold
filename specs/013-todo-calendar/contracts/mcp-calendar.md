# Contract: calendar MCP tools

## `calendar` (gated core tool)

Built into the belt only when `calendar.enabled` is true (the `notesEnabled` pattern at
`G/mcp/server.ts:120`). Every op calls the HTTP API in calendar-api.md with the session's
caller headers, so authority, privacy, marks and audit are enforced by the gateway, not the
tool. Budget: at most 300 tokens on the pi projection, asserted by a second case in
`tool-manifest-budget.test.ts` that builds the belt with the calendar on (research R4).

Schema (all fields optional except `op`):

| field | type | used by |
|---|---|---|
| `op` | enum `read`, `set_todo`, `block`, `time_off`, `override`, `pin`, `skip`, `link_event`, `run`, `replan_from_now` | all |
| `owner` | string | all; default the session's requester |
| `from`, `to` | string | `read`, `time_off` |
| `todoId` | string | `set_todo`, `pin`, `skip` |
| `fields` | object: `estimateMin, confirm, progressMin, autoSchedule, minChunkMin, noChunks, dailyCapMin, schedule, deadlineKind, fixedStart, fixedDurationMin` | `set_todo` |
| `block` | object: `id?, title?, start?, end?, allDay?, remove?` | `block`, `pin` |
| `day`, `kind` | string | `override` |
| `event` | object: `calendarId, eventId, board?, unlink?` | `link_event` |
| `reason` | string | writes |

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

A run may call `calendar_run_submit` once; a second call returns `409 run_already_submitted`.
Estimates set by a run are always `suggested` (FR-013).
