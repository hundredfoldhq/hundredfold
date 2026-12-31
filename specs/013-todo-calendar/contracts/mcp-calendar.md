# Contract: calendar MCP tools

## `calendar` (gated core tool)

Built into the belt unless `calendar.enabled` is `false` (call C51; the `notesEnabled` pattern at
`G/mcp/server.ts:120`). Every op calls the HTTP API in calendar-api.md with the session's
caller headers, so authority, privacy, marks and audit are enforced by the gateway, not the
tool. Budget: measured +138 tokens on the pi projection (+132 rpc, +135 openai) for the schema
below; a second case in `tool-manifest-budget.test.ts` builds the belt with the calendar on
and pins the ceiling to the measured total (research R4). `buildTools` takes
`calendarEnabled`, defaulting to **false**, so the existing case is unchanged.

On a calendar its owner has not turned on, `read` and `set_todo` answer and say so; every other op is refused
(`409 calendar_not_enabled`, call C51).

Schema (all fields optional except `op`):

| field | type | notes |
|---|---|---|
| `op` | enum `read`, `set_todo`, `busy`, `time_off`, `override`, `work_block`, `skip`, `link_event`, `run`, `replan_from_now`, `settings`, `repeat`, `changes` | |
| `owner` | string | person slot; default the session's requester; required when the session has none |
| `from`, `to` | string | `read`, `time_off` |
| `todoId` | string | `set_todo`, `skip`, and `work_block` when adding |
| `args` | object | the op's fields, below |
| `reason` | string | recorded with the change |

Tool description (measured): "Read or change a user's calendar. op read takes from/to; other
ops take args (see calendar skill); busy needs no title unless kind is event; errors name missing fields."

`args` per op, documented in the shipped skill `calendar` (`T/skills/calendar/SKILL.md`) and
validated by the gateway, whose error names the missing or wrong field:

| op | args |
|---|---|
| `set_todo` | `estimateMin, confirm, progressMin, autoSchedule, minChunkMin, noChunks, dailyCapMin, schedule, deadlineKind, fixedStart, fixedDurationMin` |
| `busy` (blocked time, not Todo work) | `id?` (omit to add), `kind?` (`unavailable`, `block`, `event`), `title?` (none reads as "Busy"), `note?` (`null` clears), `start, end, allDay, repeat, bufferBeforeMin, bufferAfterMin, remove` |
| `override` | `day, kind` (`start_later`, `stop_early`, `block`, `off`, `reset`, `lighten`), `ranges` (`["13:00-15:00"]`): the hours taken out of the day, for every kind but `off`, `reset` and `lighten`. The tool sends the API the hours that stay open. `lighten` is the page's "Move lowest-priority work" and changes no hours |
| `work_block` (a Todo's placed block) | `id?` (omit to add for `todoId`), `start, end, pinned, doneMin, remove` |
| `link_event` | `calendarId, eventId, board?, unlink?, ignore?` |
| `time_off` | `from, to, note?` |
| `repeat` (a repeating Todo) | none to list (`board?` narrows it); `id?` (omit to make), `board, template, rule, kind, fixedTime, stackLimit, leadMin, startsOn, endsOn, paused, confirm`: the series routes' own body; `remove: true` with `id` ends it, and `closeOpen` (`true` or `false`) says what happens to its open Todos, which is asked for when it has some. A private board's repeat is refused or left out as the routes do |
| `changes` (why the calendar is as it is) | none to list what changed lately, newest first (`GET /api/calendar/changes`; `since`, `source`, `limit` narrow it); `runId` for one run's record (`GET /api/calendar/runs/:id`): its summary, what it changed and why, what it was refused, what is at risk. It adds no route and no right: each reader is given what those routes give them, and a reason the reply holds back (a run whose session carried a board the reader is not on) is said to be withheld, never left to read as none. Times are in UTC. The connector acts for its person on these two routes. Call C86.2 |
| `run`, `replan_from_now`, `skip`, `read` | none beyond the top-level fields |
| `settings` | none to read; to change, `set` (the settings of the owner's file, a nested one by its whole name, `runs.enabled`) or `limits` (`runsPerDay`, `monthlyUsd`, `concurrency`, `allowUnpricedModels`; the operator's alone), never both in one call, and no other argument. The zone and hours beside the file are `timeZone`, `defaultSchedule` (together, over `PATCH /api/calendar/settings`) or `schedule` (`{ id, name, timeZone, weekly }`, or `{ id, remove: true }`, over `/api/calendar/schedules/:id`), one kind to a call; a read adds them. They are written under the same rule as the file (call 12). A refusal lists each problem with its line and says whether the change or the file already had it. Call C75, C76 |

A field may be given beside `op` or inside `args`; the one beside `op` wins. `set_todo` acts on the
calendar the Todo is on, and refuses an `owner` that is not it. `skip` acts on the calendar its repeating
Todo is on; what may not be skipped is the gateway's to refuse, and its reason is the answer (call C39). The remote MCP connector serves the
tool too, as the account behind its email (call C32); a department-scoped session is not offered it,
because the gateway refuses it the calendar's routes.

Results are compact text: `read` returns one line per item (`Tue 2027-01-05 10:30–11:30 Write report
[block blk_…, ACM-4, pinned]`, the ids being those the other ops take), changed hours, deadlines, the
at-risk list, what is not scheduled and the schedules; titles the caller may not read are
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

A block's `reason` written by an earlier run (`blocks[].reason` in the context, `applied[].before.reason` in the submit reply)
is given only where the calendar's owner may read, at that moment, every Todo the earlier run's words can name and every
private board its session carries; otherwise it is empty, with `reasonWithheld: true`. Those Todos are every one the earlier run's
context named, whether or not its words mention it (`calendar_run_todos`), and the same for each run whose words it was given
(`calendar_run_words`), and so on back. One the owner may not read withholds the words however long ago it was finished.

A run with no Todo recorded was shown nobody knows what, so its words, and those of any run given them, are withheld from an owner
who is kept from anything: every board member, and any other owner while some board is private. That is every run from before this
was recorded, so on nearly every such calendar the reasons already there are withheld until a later run or the placer rewrites the block.

A person, or a session other than a run, reading those words is answered by the same rule, asked of whoever is reading
([calendar-api.md](calendar-api.md)).

The run given an earlier run's words is marked too, with the private boards, as they are then, of every Todo they can
name. Where there are any, the reply to `calendar_run_context` or `calendar_run_submit` carries `privateNotice`.

## Personal agents (proposed, calls C82 and C84)

No tool, op or schema field is added. For a personal agent's session `owner` defaults to its person,
and `read` gives a Todo on another private board the person is on as busy time with its id and the words
"private board", so that a read marks the session with nothing but the personal board. Asking for that
Todo by its id gives it, and its board's mark.
