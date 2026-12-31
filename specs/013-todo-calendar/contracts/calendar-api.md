# Contract: calendar HTTP API

All routes are under `/api/calendar` unless stated. `owner` defaults to the caller's own
person slot (for an instance owner, signed in or not, `@operator`: call C27), or for a
session, its requester; a session with no requester must name it.
Every `/api/work-items/:id/*` route answers `404` to a caller that may not read the Todo. JSON in and out. Every route resolves the
caller (operator, user, identified session) with the existing resolvers and applies, in
order: the instance switch (`calendar.enabled`, else `404 calendar_disabled`); the owner
check (`owner` defaults as above; another owner needs the rules of
spec A4, else `403 calendar_owner_forbidden`); the privacy filter (FR-073); and, for writes,
the private-mark gate (FR-078). Writes record a `calendar_changes` row and return the new
`version` of what they changed. Errors use the gateway's `{ error, code }` shape.

QA diffs each route below, live, for status and response keys (department rule).

## Reading

| Method and path | Query / body | 200 response keys |
|---|---|---|
| `GET /api/calendar` | `owner?`, `from`, `to` (instants or dates; at most 42 days) | `owner, timeZone, from, to, schedules, overrides, busy, external, blocks, deadlines, overdue, previews, starts, boards, unscheduled, atRisk, days, lastRun, sync, changedSinceSeen, enabled, nextRunAt` |
| `GET /api/calendar/settings` | `owner?` | `owner, enabled, timeZone, defaultScheduleId, schedules` (each `id, name, timeZone, weekly`), `configPath, configProblems` (the file's problems), `runsHeld` (as below), `planner` (call C86): `{employee, offer, unavailable}`: `employee` is what the file names as the scheduler's agent, or null; `offer` is true for a calendar that is on, names none and whose person may have one (the app offers it with one button); `unavailable` is why none may be made now (`operator_account_unset`, `board_member`) or null; on a board member's calendar read by the member there is also `member: {allowance: "never" | "off" | "on", notUsed, choices}`: `notUsed` is why the scheduler goes on without the agent the file names (their agents are off, or it was removed) or null, and `choices` (only while `allowance` is `on`) is their own agents as `{name, displayName, engine, model, refusal}`, `refusal` being why the scheduler could not run on it now or null. The choice itself is `PATCH /api/calendar/config` with `set: {employee}`, refused (`422 calendar_config_invalid`) for an agent that is not the member's own, or whose engine or model their owners have not ticked |
| `GET /api/calendar/config` | `owner?` | `owner, text, version, problems, issues, warnings, settings, caps, spend, file, may, instance, runsHeld` (the owner's config file, contracts/config-file.md; FR-051), and `allowed` for the operator only (call C35). `runsHeld` is why runs are held although the file has no problem (call C37), or null. `caps.monthlyUsd.limit` is `null` for no limit (C74); `spend` is each person's cost this month and runs started, with `costUnknownRuns`: everyone's for the operator, the calendar owner's own for anyone else (C74). A row is `{owner, name, runs, costUsd, runsCostUsd, chatsCostUsd, chats, costUnknownRuns}`: `costUsd` is the month's figure, their runs plus their own agents' chats with a run counted once (call C87), and the operator's row holds the runs under both slots. `caps.monthlyUsd.used` is what runs cost alone, which is what a limit stops; `file` is where the settings are kept, `may` is what the caller may change, and `instance.limits` the limits that are not a calendar's own (C75) |
| `GET /api/calendar/changes` | `owner?`, `limit?` (50, at most 200), `since?`, `source?` | `owner, changes[]` (`id, at, actor, source, entity, entityId, before, after, reason, undoable`, `runId` for a run's change, `reasonWithheld: true` where the reader may not have the reason (a run's words, or private words kept apart) and `reason` is then `null`, and `todoId, title` for a change about a Todo, a skip of a repeating one included): what anyone but the owner changed, newest first (FR-072) |
| `GET /api/calendar/runs` | `owner?`, `limit?` | `runs[]` (the `calendar_runs` columns, camelCase) |
| `GET /api/calendar/runs/:id` | | one run, with the `title` of each Todo in `changes[]`, `rejected[]` and `atRisk[]` |
| `GET /api/calendar/runs/:id/undo` | | `{restored[], notRestored[], hidden?}`: what undoing it would do now, with nothing written; refused as the `POST` is |

In the config reply, `issues[]` is `problems` with where each is: `{message, key, line}`, `line` from 1, `key` the setting
(`runs.hourly` for one inside another) and null for a problem of the whole settings block. `warnings[]` are worth telling and hold nothing. `settings` are the values the calendar works with now (the last good ones while the
file has problems). `caps` is `{runsPerDay: {used, limit}, monthlyUsd: {used, limit}}`, counted in the owner's time zone.
`allowed` is `{engines, models, employees}`, what the operator lets users' files name; a member and a session never get it.

A run's words (its `summary`, each `why`, and the `reason` on a block's image) are given only to a viewer who may read,
at the time of reading, every Todo those words can name and every private board the run's session carries. Which Todos
those are, and what a run with none recorded means, is as for what a later run is given
([mcp-calendar.md](mcp-calendar.md)). For anyone else a run has `summary: null`, empty `why`s and `reasonWithheld: true`,
and changes to Todos they may not read are left out; `atRisk[]` never names such a Todo. A block and a `changedSinceSeen`
entry whose reason was a run's carry `reasonWithheld: true` in the same case. The key is absent otherwise. A run that was
not applied holds only the gateway's own words, which ask for the session's private boards alone. What a block said
before a run (`changes[].before.reason`) is an earlier run's words, and is given only as that run's are. A session
given a run's words is marked (FR-078) with those private boards, as they are at the time of reading, and the reply
carries `privateNotice`.

`blocks[]`: `id, todoId, title, start, end, source, pinned, doneMin, deadlineState, estimateMin, estimateKind,
private, reason`. `estimateMin` and `estimateKind` are the Todo's own, so that a block on a guessed estimate can say so.
`todoDone: true` is on a block, and on an event with a `todoId`, whose Todo is done: its work is done whatever
`doneMin` says. The key is absent otherwise, and goes when the Todo is reopened.
`lastRun`: `id, trigger, status, failReason, startedAt, endedAt, changeCount` of the last run that was not skipped, or
`null`. `changeCount` counts its changes to Todos the viewer may read. None of a run's words are here.
`nextRunAt`: when the calendar's next run is due, or `null`: the end of the quiet period of a change already made, else
the hourly job's next tick (with the calendar's place in the hour when calendars are staggered). `null` while the
calendar, the job or the owner's hourly runs are off. Nothing promises that a run will find something to do.
`days[]`: `date, freeMin, plannedMin, loadPercent, level` (`ok`, `near`, `over`; FR-035), for the
days of the range inside the placement horizon.
`busy[]`, one per occurrence: `id, title, start, end, allDay, repeat, bufferBeforeMin,
bufferAfterMin, seriesStart, seriesEnd`. `overrides[]`: `date, kind, ranges, reason`.
`atRisk[]`: `kind` (`deadline`, `unplaced`, `needs_estimate`, `conflict`), `todoId, title` and the
kind's own fields (`state, shortfallMin, dueAt, reason`; `min, why`; `blockId, with`).
`changedSinceSeen[]`: `kind` (`added`, `moved`, `removed`), `blockId, todoId, title, start, end,
from, reason, actor, at`; it reaches back at most 14 days.
`external[]`: `id, calendarId, eventId, title, start, end, allDay, busy, ignored, calendarIgnored, editable`, and
`todoId` only when the event was turned into a Todo. `id` is opaque. `ignored` is true for an event
ignored by itself or with its calendar; `calendarIgnored` says it is the calendar.
`sync`: `connected, lastSyncAt, status, lastError` (FR-009). `changedSinceSeen`: the moved,
added and removed blocks since `changes_seen_at` (FR-034); `POST /api/calendar/changes/seen`
advances it.
For a viewer who may not read the Todo, `title`, `todoId`, `estimateMin` and `estimateKind` are absent; the block
reads as busy (`private: true`, `doneMin: 0`, `deadlineState: null`, `reason: ""`). Its entries in
`deadlines`, `overdue`, `starts`, `unscheduled`, `atRisk` and `changedSinceSeen` are left out, and a readable Todo's
conflict with it is listed under the readable Todo and its block, whichever of the two starts
first, as `with: {kind: "busy"}` with no `id`. `private` is true on every block of a
private-board Todo, whoever reads it. The same viewer gets `404 calendar_not_found` from the block
routes for that Todo or its blocks, no quick fix that names its blocks, and none of its moves in a
day-defer reply; deadline warnings to the operator name only what the operator may read. `external[]` carries
`title`, `calendarId`, `eventId`, `calendarIgnored` and `todoId` only for the owner and granted agents (a calendar id can be an
email address); for a linked Todo the viewer cannot read, `title` and `todoId` are absent.
`boards[]`: `slug, displayName, hue, personal?`, once for each board the reply names, in the order they were made and the personal one
last. `hue` is 0 for a personal board and 1 to 5 for the others, the same for every reader (C98). `blocks`, `deadlines`, `overdue`, `previews`, `starts`,
`unscheduled`, `atRisk` and `changedSinceSeen` carry `board`, its slug; it is absent with the rest of what the viewer may not
read, for a Todo on no board, and for a board member on a board they do not hold (a Todo they filed that has since moved
there, which they still read). `boards[]` then leaves that board out, and a Todo's Planned line answers `board: null`.
`deadlines[]`: `todoId, title, dueAt, dateOnly, kind, state, employee, nextBlock`. `employee` is the AI agent holding the Todo when no person is assigned (a person, or the operator, makes it `null`); `nextBlock` is when the Todo's next unfinished block that has not ended starts, or `null`: one that has begun counts, a finished one does not, and it is read from all the Todo's blocks, including time kept by hand on a person's own-name calendar for a Todo that is the operator's now, and not from the range. `overdue[]`: the same fields, with `state` always `"missed"`: every open Todo on the calendar whose deadline has passed, whatever `from` and `to` were, oldest first. A timed deadline has passed once its instant has; a date-only one once its day is over in the calendar's time zone, so one due today is not listed. As `deadlines[]` does, it leaves out a repeat's period end that nobody set as a deadline. Both lists are narrowed for the viewer alike: a Todo the viewer may not read is not in either, nor is its `employee` or `nextBlock` anywhere in the reply. `starts[]`: `todoId, title, employee, at, dateOnly`, the Todos a repeating Todo has armed to start its agent in the range, each at the instant it starts or, with `dateOnly`, as its day begins; a line on the day, no block and no deadline. `unscheduled[]`: auto-scheduled
Todos with remaining work and no block, with `reason`.

A change about a Todo the reader may not read is left out of `changes[]`, and undoing it answers `404`;
a run's `reason`, also where a change the calendar made itself repeats it on a block it put back, is there only for a reader who may have that run's words (above), and a private `reason` only for one on every private board it came from (call C57); `before` and `after` never carry a
block's reason. `undoable` says whether it could be put back at the time of reading, so an undo may still be
refused and the page shows the refusal. A change to a repeating Todo, or a skip of one of its Todos (listed with that
Todo's `todoId` and `title`), is never undoable from here (`409
calendar_change_not_undoable`, whose message says what to do instead; call C40). A skip has `after.skipped` (the Todo's id), a Todo closed with its deleted series `after.closedWithSeries` (its id), and the deletion itself `after.ended: true`. A Todo a
series made is listed once, by its own `todo_schedule` change. What was done with an external event (entity `event`, `after.ignored` or `after.todoId`) is listed, with the event's `title` or its Todo's, only for a reader of that calendar's events; a Todo made from one has `after.fromEvent: true` and is not undoable either (call C46). The refusals: `409 calendar_schedule_in_use` or `calendar_schedule_default`, `409
calendar_schedule_name_taken`, `400` when a schedule the Todo used is gone, `403` for a session whose Todo is now on a
calendar closed to it.

A session's `owner` (spec A4) is decided by the gateway from its own records: `@operator` for any
agent; any owner the session acts for with their full access, or who granted its agent on their
personal board. A session started for one Todo (call C36: its Dispatcher, the session that handed it to,
or one a person handed it to) may also `PATCH` that Todo's schedule, whoever's calendar it is on. Any other
session gets `403 calendar_owner_forbidden` for a Todo on a calendar that is not open to it; a Todo with no
calendar owner is anyone's to schedule.

A session that carries private content may `PATCH` a Todo's schedule whatever board the Todo is on, as long as the
body has no `reason`; with one it is `403 private_mark` unless that board may take the content (call C49). The same
session may `PATCH /api/work-items/:id` when the body is `dueAt`, `startAt` or both, with `expectedVersion` beside
them and nothing else (call C54).

## The operator's account (call C60)

| Method and path | Body | 200 response keys |
|---|---|---|
| `GET /api/calendar/operator-account` | | `accountId` (null while none), `lapsed` (a choice was made and its account is no longer an active owner), `state` (`unset`, `merged`, `kept`), `keptFor` (what typed on its own-name calendar keeps it on), `ownCalendarOn` (the chosen account's own-name calendar is on; `state` is `kept` whenever something typed is on it, on or off), `ownCalendarStaysOff` (its own-name calendar is off and the choice did not turn it off, so ending the choice leaves it off), `choices` (`[{id, displayName, turnsOnOperator}]`, the active owner accounts; `turnsOnOperator` is true where their own calendar is on while the operator's is off, so choosing them turns the operator's on) |
| `PATCH /api/calendar/operator-account` | `accountId`: an account id, or null | the same |

Both are for an owner account or the gateway token, never an agent session: `403 calendar_owner_forbidden`. An account that is not
an active owner is `400 calendar_invalid`. The reply to the `PATCH` is the state after both calendars have been matched to the choice. The stored `chosen_by` is the signed-in account's slot, or `gateway-token`.

## Feature flag (existing route, one added key)

| Method and path | Query / body | 200 response keys |
|---|---|---|
| `GET /api/features` | | `notesEnabled, staleChat` (unchanged) and the added `calendarEnabled: boolean` |

`calendarEnabled` is `config.calendar.enabled !== false`: false only when the switch is set to
off (call C51). It is the instance switch, not the viewer's own calendar (call C18), and needs no
sign-in beyond what the route already asks. The web hook's error fallback sets it to false,
so a failed feature read leaves the rail and the phone tab bar as they are today.

## Todo scheduling fields

| Method and path | Body | Response |
|---|---|---|
| `GET /api/work-items/:id/schedule` | | `todoId, owner, estimateMin, estimateKind, progressMin, remainingMin, autoSchedule, minChunkMin, noChunks, dailyCapMin, scheduleId, deadlineKind, fixedStart, fixedDurationMin, seriesId, dueDateOnly, startDateOnly, deadlineState, riskReason, version` |
| `PATCH /api/work-items/:id/schedule` | any of the fields above except derived ones, `expectedVersion`, `reason?` | the same keys, and for a session `calendarEnabled`: whether that calendar's owner has turned it on |

A write that leaves a Todo auto-scheduled with no estimate (turning `autoSchedule` on, or
clearing `estimateMin`) stores the default estimate, 30 minutes, with `estimateKind: "default"`
in the same write (FR-013, call C25). An estimate the caller sends always wins.

Rules: `estimateKind` may be set to `confirmed` only with `estimateMin` or alone to confirm;
`fixedStart` requires `fixedDurationMin`; `progressMin` ≤ `estimateMin` is not enforced
(over-runs happen) but remaining is floored at 0. `409 todo_version_conflict` on a stale
version. Members need the collaborator role on the Todo's board (research R11).

Changing `owner` needs permission for the calendar the Todo moves to and, when one is stored,
the one it leaves, else `403 calendar_owner_forbidden`. The Todo's human assignee may always
set it to their own slot or to null, whatever calendar it is on (call C26).

The existing `PATCH /api/work-items/:id` keeps `dueAt` and `startAt`, and gains
`dueDateOnly` and `startDateOnly` booleans (default: true when the value has no time part).

Every payload that carries a Todo row (lists, detail, trees, write responses, the member
routes and `company:changed` values) has `dueDateOnly` and `startDateOnly` beside `dueAt` and
`startAt`, whether or not `calendar.enabled` is on (call C28). They are read-only there.

## Calendar edits

A write answers with what it wrote and its new `version`, `{busy, version}`, `{override,
version}`, `{schedule, version}` or `{block, version}` (the block with the `blocks[]` keys); a
delete answers `{deleted: true, version}`. `replan-from-now` answers `{owner, released[], added,
moved, removed}`. A block's version is its own; the others count the changes recorded for them.

A session that carries private content writes a schedule's name, or a reason on a block, a repeating Todo or a Todo's dates, only
where that content may go (`403 private_mark` otherwise): on a member's calendar as on their personal board, on a block also
where its Todo's board may take it, and never on `@operator`'s calendar, which any agent reads (call C44). A busy block's
title and reason, time off's reason, a day change's reason, and the reason on re-plan from now, lighten a day, deleting busy
time and resetting a day are taken from it as **private words** (call C56): the row, the change record's `before`, `after` and
`reason` hold none, and a reader sees them only if it may read every board they came from; anyone else reads "Busy" or no
reason, and nothing in a reply says more was kept. A title or reason sent back exactly as a reader reads it changes nothing, and an empty one from a caller who may not read the words leaves them.

| Method and path | Body | Notes |
|---|---|---|
| `POST /api/calendar/busy` | `owner?, kind?, title?, start, end, allDay?, repeat?, bufferBeforeMin?, bufferAfterMin?, note?, reason?` | `201 {busy}`, with its `kind` (`unavailable`, the default, `block` or `event`) and `note`; triggers repair and a run request. With no title, or a null or blank one, `title` is null and is shown as "Busy". A Block time is one stretch of one day with no repeat and no buffers (stored as 0); a Fixed event needs a title, may repeat and has the default buffers; neither is all-day. `note` is the block's own and `reason` the change's: `reason` goes to the change log alone (call C69) |
| `PATCH /api/calendar/busy/:id` | any field, `note?`, `reason?` | a null or blank `title` takes it away (not a Fixed event's), a null or blank `note` clears it; a block keeps its kind (`400` for another) |
| `DELETE /api/calendar/busy/:id` | `reason?` | |
| `POST /api/calendar/time-off` | `owner?, from (date), to (date), note?, reason?` | an all-day busy block, Days off |
| `PUT /api/calendar/overrides/:date` | `owner?, kind, ranges?, reason?` | FR-029a. `ranges` are `["HH:MM","HH:MM"]` pairs naming the parts of the day that stay **open** (a mask over every schedule): `start_later` takes one range ending `24:00`, `stop_early` one starting `00:00`, `off` none, `block` the open parts around what is blocked |
| `DELETE /api/calendar/overrides/:date` | `owner?`, `reason?` (query or body) | reset the day; `404` when the date has none |
| `POST /api/calendar/blocks` | `owner?, todoId, start, end, reason?` | a person-placed, pinned block |
| `PATCH /api/calendar/blocks/:id` | `start?, end?, pinned?, doneMin?, reason?` | moving pins it unless `pinned: false` comes with it; `doneMin` moves the Todo's progress by the same amount. A `doneMin` of the block's whole length before its end cuts a block under way to now, and takes one not begun off the calendar (`removed: true`) unless the mark finishes the Todo, whose blocks stay (C102); the answer's `changeId` is what `POST /api/calendar/changes/:id/undo` takes back. A `fixed` block can only be marked done, never moved or unpinned (`409 calendar_fixed_block`). A person's mark that finishes a block moves its Todo to `done` when no other block of the Todo is still to come unfinished and, for an auto-scheduled Todo, no estimated time is left to place: the answer has `todoClosed: true`, or `todoKept: <why>` where the Todo can't be closed (the mark stands). Neither a session's mark nor a write that also moves the block does. A person's undo of that change reopens the Todo in the status it was closed from and takes the mark back as one, so a refused undo leaves the Todo done; a session is refused it |
| `DELETE /api/calendar/blocks/:id` | | `409 calendar_fixed_block` for the block of the Todo's current fixed time; a leftover of a fixed time since cleared or moved can be removed |
| `PUT /api/calendar/schedules/:id` | `name, timeZone?, weekly` | the calendar's settings, so written only by its owner or a session acting for them: `403 calendar_config_forbidden` to any other, a scheduler run included |
| `DELETE /api/calendar/schedules/:id` | | `409` when Todos use it. Written as `PUT` is |
| `PATCH /api/calendar/settings` | `owner?, enabled?, timeZone?, defaultScheduleId?` | enabling seeds schedules and the config file, and, for a calendar that was off, makes its planner (call C86; not where the file names no agent and the person still has their planner, which keeps that choice): the reply carries `plannerMade: {made: true, employee}` or `{made: false, reason, employee}` with `reason` one of `operator_account_unset`, `board_member`, `named` (the file already names an agent), `uneditable` (the file cannot take the name), `no_engine` (no engine a run can be confined on is allowed), `would_hold_runs` (naming it would give the calendar a problem it did not have, listed as `problems`; the planner is taken back first) or `failed`; the calendar is on whichever it is, and nothing of a failed attempt is kept. `enabled` is the owner's alone: `403 calendar_owner_forbidden` to a session. Any other field is the calendar's settings, written only by its owner or a session acting for them (`403 calendar_config_forbidden`, call 12; any session that could use the calendar could before). `409 calendar_is_operators` for `enabled: true` on the chosen operator account's own-name calendar when nothing typed is on it (call C60) |
| `POST /api/calendar/planner` | `owner?` | The offer for a calendar that is on and names no agent (call C86). Only its person, in the app: `403 calendar_owner_forbidden` to a session. `201 {made: true, employee, planner}`; `409 calendar_off`, `409 planner_not_needed` (the file names an agent), `409 operator_account_unset`, `403 planner_not_for_members` (what the handler says for a person who is not an owner; a board member never reaches it, since the member gate answers `403` first, and chooses one of their own agents instead), `409 planner_no_engine`, `409 planner_would_hold_runs` (with `problems`), `422 calendar_config_uneditable`, `500 planner_failed`, each with `planner` (as in the settings) and nothing made. Not open to members: the gate answers `403 {error}` with no code and no `planner` |
| `PUT /api/calendar/config` | `owner?, text, expectedVersion` | Writes the owner's config file whole (FR-051), for users who cannot reach the instance's files. Owner rules as every route; only the owner, or the operator for `@operator`, may write it, never an agent or session (`403 calendar_config_forbidden`). `409 version_conflict` when `expectedVersion` is not the file's current version (a hash of its bytes), so an edit on disk or in another tab is never overwritten. The file is parsed before it is written: problems that would hold runs are returned as `422 {problems, issues}` and nothing is written; warnings are returned with `200 {version, problems}`. Written atomically (temp file and rename). Records a `calendar_changes` row with no file body. |
| `PATCH /api/calendar/limits` | `set` | Changes the instance's limits on runs in `config.yaml` (`runsPerDay`, `monthlyUsd` with `null` for none, `concurrency`, `allowUnpricedModels`), as the settings screen writes them (C74, C76). The operator, or a session acting for them; `403 calendar_limits_forbidden` for anyone else, a scheduler run included. Not open to members. `400` for a key that is no limit or a value it may not have. What `config.yaml` would become is checked as `PUT /api/config` checks it: `422 calendar_config_invalid` names a mistake anywhere in the file, and a `calendar:` line with nothing under it takes the limit. Nothing is written on a refusal. |
| `PATCH /api/calendar/config` | `owner?, set, expectedVersion` | Changes the settings `set` names and nothing else in the file: its comments, other settings and rules stay (call C35). `set` takes the keys of contracts/config-file.md, a nested one by the keys it changes (`{notify: {blockStart: true}}`), and `null` to turn off a setting that may be null; any other key is `400`. Who may write: the owner, or a session acting for the owner (C76); a nested key may be named whole (`runs.enabled`). `409 version_conflict`, the atomic write and `200 {version, problems}` are the `PUT`'s. `422 {error, cause, problems, issues}` when the file already has problems that hold runs (`cause: "file"`), or would after the change (`cause: "change"`); `422 calendar_config_uneditable` when the change would alter anything else (an anchor another setting points at), or the file is not UTF-8. Nothing is written on a refusal. |

## Runs

| Method and path | Body | Notes |
|---|---|---|
| `POST /api/calendar/runs` | `owner?, reason?` | `202 {runId}` or `200 {skipped: reason}`; when a run is in progress, `202 {followUp: true}` |
| `POST /api/calendar/runs/:id/undo` | | `{restored[], notRestored[]}`: each `op, todoId, title, blockId`, and for what was left as it is, `reason` (it changed since the run, or its block could not stay where it was; call C50). Changes to Todos the viewer may not read are in neither, and `hidden: true` says there were some. `409 calendar_run_not_undoable`, `calendar_run_not_latest` or `calendar_run_in_progress` |
| `POST /api/calendar/replan-from-now` | `owner?, reason?` | FR-036: releases unfinished past blocks, repairs, requests a run |
| `POST /api/calendar/day-load/:date/defer` | `owner?, reason?` | FR-035: moves the lowest-priority movable work to later days. A Todo moves only if it keeps all its time, inside its schedule, ending by its deadline; else 409 `calendar_nothing_to_defer` when none can. `{date, moved[], added[]}` |
| `POST /api/calendar/changes/seen` | `owner?` | `{owner, seenAt}`; a person only (FR-034) |
| `GET /api/work-items/:id/deadline-fixes` | | `todoId, owner, deadlineState, riskReason, shortfallMin, fixes[], version` (FR-033). A fix is `{kind, state, shortfallMin}` plus what to send back: `move_deadline` `{dueAt, dateOnly}`, `make_hard`, `shorten_estimate` `{estimateMin}`, `free_block` `{busyId, title}` or `{blockId}`, `raise_priority` `{priority}`. Only fixes the placer checks to help are listed |
| `POST /api/work-items/:id/deadline-fixes` | `kind` and that fix's fields | applies it and plans the calendar again; answers as the `GET`. `free_block` of a busy block that no fix would offer (it repeats, lasts whole days or is a fixed event) is `409 calendar_fix_not_offered` and deletes nothing. The owner's choice: a session gets `403 calendar_fix_forbidden` |
| `POST /api/calendar/changes/:id/undo` | | `{undone: true, id, entity, entityId}`. Puts back what a person's or an agent's change replaced, while it is still as the change left it and once only, else `409 calendar_change_superseded`. A removed block comes back under its own id, where it was, and what the calendar placed in its stead goes; when it could not stay there, `409 calendar_block_no_room` with the reason, and nothing changes (call C50). Done time on a block is two changes, the block's and its Todo's progress: undoing either puts both back. The placer's, Google's and a run's are `409 calendar_change_not_undoable`: a run is undone whole. A member needs the collaborator role for a change to the Todo itself |

## Repeating Todos

| Method and path | Body / query | Response |
|---|---|---|
| `GET /api/calendar/series` | `owner?`, `board?` | `{owner, series[], boards[]}`: the owner's series, deleted ones left out. `boards[]` (`slug, displayName, personal?`), for a person only, is every board a series may be made on: one the owner may add Todos to that is not archived, a department that has never held a Todo included. One on a board its owner can no longer read is answered to them withheld (`private`, below). A session is shown a private board's only when it names the board. A withheld one answers `board: ""` when its board may not be named to the caller (a board member who does not hold it), and `?board=` for such a board lists nothing |
| `POST /api/calendar/series` | `owner?, board, template, rule, fixedTime?, kind, stackLimit?, leadMin?, startsOn, endsOn?, paused?` | `201 {series, version}`; `400` when a `fixedTime` and the estimate would run past midnight on a series with a period of one day (daily, or weekly on two days running); `409 calendar_owner_off` while the owner's calendar is off |
| `PATCH /api/calendar/series/:id` | any field, including `paused` and `endsOn` (affects occurrences not yet created, FR-047, FR-048), `confirm?`; `template` fields left out stay as they are | `{series, version}`; `409 private_board_move` or `personal_board` as for moving a Todo (FR-073); `409 calendar_board_unreadable` for a change other than a pause, or a move with a new title, to a series whose board its owner cannot read; such a move takes it off its parent Todo, which the reply never named |
| `DELETE /api/calendar/series/:id` | `closeOpen?: boolean` | `{deleted, closed, left, version}`; `closeOpen` closes the open Todos the caller could skip (call C39 for a session), and `left` counts those still open |
| `POST /api/calendar/occurrences/:todoId/skip` | `reason?` | `{skipped, todoId, seriesId, periodStart, outcome, version}`; `409 calendar_occurrence_closed`; `409 calendar_occurrence_sub_todos` while it has open sub-Todos. To an agent session also `409 calendar_occurrence_in_review`, and `409 calendar_occurrence_executing` unless the gateway gave it that Todo to work (call C39) |

`template`: `title` and, optionally, `body, priority, assignee` (the operator's to set; a board member may take one off with `null`, and on their own personal board name one of their own agents; carrying one to another board by moving the series is refused, as naming it there is), `estimateMin, deadlineKind, minChunkMin, noChunks, scheduleId, dailyCapMin`; without `estimateMin` each occurrence takes the owner's configured default estimate, marked `default` (FR-013). `rule`: `{freq: daily|weekly|monthly, interval: 1..99, days?: weekdays (weekly), monthDay?: 1..31 (monthly)}`.
`series`: the series' fields plus `openCount`, `overdueCount` (open occurrences past their deadline: the "×2 overdue" of a stack), `atRisk` (`null`, or `{kind: "stack_full", open, limit, waiting}` for a must-do series with periods owed and no room, FR-044), `problem` (`null`, or `{code, message}` with code `board_unreadable`, `board_read_only` or `board_archived` when its owner can no longer read its board or add to it, or it is archived, and `assignee_refused` when the agent its Todos go to may no longer hold one on that board: it then makes nothing and never moves to another board by itself, and a change that clears the problem starts it from the period now running), `private` (true for a series whose owner lost its board: `template.title` is then empty and `occurrences` empty), `nextPeriod`, `occurrences[]` (`seriesId, periodStart, todoId, dueAt, outcome, closedAt, status`: the open ones and those closed in the last 14 days) and `version`.
An occurrence is an ordinary Todo on the series' board with `seriesId` on its schedule; a skipped one is `cancelled` with outcome `skipped` (the calendar's own skip, which waits while the Todo is `executing` or `in_review` or has open sub-Todos, or a skippable occurrence skipped by hand) or `skipped_by_person` (a must-do skipped by hand, or closed with its series).

A skipped occurrence is opened again through its Todo's status (call C40): by the operator with `PUT /api/work-items/:id/status`, and by
the member whose series made it with `POST /api/member/todos/:id/status` `{status: "backlog"}`, else `409` for a cancelled Todo.
`GET /api/member/todos/:id` then has `workItem.memberCanReopen: true`, and lacks the key otherwise. The calendar neither skips it again nor makes
a second one for its period.

A member whose repeat starts their own employee has what the operator has on the next Todo before its day, on their own personal board only: `POST /api/member/todos/:id/start` on a Todo armed to start on its day starts now and takes the arm and the start date with it (as `POST /api/work-items/:id/dispatch` does for the operator), under the member rules (their own employee, their allowance); and `PATCH /api/member/todos/:id` takes `startAt: null` (with `expectedVersion`), which clears the date and any arm. A non-null `startAt` stays `403` (the operator's to set), and a Todo not on their own personal board answers `403 todo_not_member_editable`.

## Google

| Method and path | Body | Response |
|---|---|---|
| `GET /api/calendar/google/status` | `owner?` | `connected, account?, status, lastSyncAt, lastError, calendars[]?, readCalendars, hideTitles, todoRules, clientConfigured` |
| `POST /api/calendar/google/start` | `owner?` | `{authUrl, state}` (PKCE verifier kept server-side for 10 minutes) |
| `POST /api/calendar/google/finish` | `{state, redirectedUrl}` | `{connected: true, account}`; `400 oauth_state_mismatch`, `400 oauth_exchange_failed` |
| `PATCH /api/calendar/google` | `readCalendars?, hideTitles?, todoRules?` | |
| `POST /api/calendar/google/sync` | | `202 {syncing: true}` |
| `POST /api/calendar/google/disconnect` | `{deleteCalendar: boolean}` | `{connected: false}` (FR-065) |
| `POST /api/calendar/events/:calendarId/:eventId/todo` | `{board?, reason?}` | `201 {todoId}`: turn an event into a linked Todo |
| `DELETE /api/calendar/events/:calendarId/:eventId/todo` | `reason?` | `{todoId, unlinked: true}` |
| `PATCH /api/calendar/events/:calendarId/:eventId` | `{ignored: boolean, reason?}` | `{ignored}` (FR-069) |

`PATCH /api/calendar/google` answers with the connection's settings. `todoRules` is
`{calendars?: string[], titleTag?: string|null, board?: string|null}`, `readCalendars` is
`[{id, ignore?}]`. A Todo made from an event with no board named goes to the owner's personal board,
made on first need. Refusals: `409 google_not_connected`; `409 google_auth_expired` (connect again);
`502 google_unreachable`; `409 calendar_event_all_day` (no Todo from an all-day event);
`404 calendar_not_found` (no such event, or no Todo to unlink). `PATCH` of the schedule of a Todo
linked to an event the user may not edit is `409 calendar_linked_event`. The event routes are for
whoever may read the calendar's events (`403 calendar_owner_forbidden` otherwise).

`status`, `start` and `finish` are for a person: a session is refused `403 calendar_owner_forbidden`, so no
agent can point a calendar at an account of its choosing. `start` with no client set up is
`409 google_client_not_configured`. The redirect is
`http://127.0.0.1:<gateway port>/api/calendar/google/callback`; nothing serves that path, and only the
address left in the browser matters. `status` is `null` and `account` absent when not connected, and
`calendars[]` (`id, name, primary, owned`) is absent when Google cannot be asked.

Operator only: `PUT /api/config` keys `calendar.google.clientId` and
`calendar.google.clientSecret` (the secret is redacted on `GET /api/config`). A member's `status` says only
`clientConfigured`; there is no route by which they read or set the client.

A board member calls every route above for their own calendar (FR-060), through the member gate, each opened by name.
`owner` may be left out or name their own `user:<id>`; any other is `403 calendar_owner_forbidden`, never replaced by
their own. A `finish` for a `state` that another person started is `403 calendar_owner_forbidden` and leaves the state
for whoever started it. The `board` of `todoRules` and of an event's Todo must be one the owner may read and write to
(a collaborator or owner of it; the operator needs no grant): `400` otherwise, and the same is checked again when the
Todo is made, when a board that is no longer theirs falls back to the owner's personal board. A member's failing sync
is on their own `status` (`status: "error"`, `lastError`); only the operator's calendar has a message channel.

## Boards

| Method and path | Body | Notes |
|---|---|---|
| `GET /api/boards/personal` | | the caller's personal board, created on first call: `{department, prefix, private: true}` |
| `POST /api/boards` | `{name}` | a user creates a board; private by default, the user its owner (FR-076) |
| `POST /api/departments/:slug/archive`, `POST /api/boards/:slug/invites` | | `409 personal_board` on a personal board (FR-075) |
| `POST /api/work-items/:id/department`, `PUT /api/work-items/:id/parent` | gain `confirm` | moving a Todo off a private board to one with other readers needs the board's owner and `confirm: true`, else `409 private_board_move`; onto a personal board, only its owner (FR-073) |
| `POST /api/work-items/:id/assign`, `POST /api/delegations` | unchanged | giving a root Todo, or making a new one, for an agent of a private board the caller is not on is `409 private_board_unseen` (call C55); it cannot be confirmed, and names no board |
| `POST /api/work-items/:id/capture-landing` | | `409 personal_board` on a personal board |
| `PATCH /api/departments/:slug` | gains `private: boolean` | owner of the board or operator; making a board not private needs `confirm: true` |
| `PUT /api/boards/:slug/employees/:employee` | | grant an agent on a private board; `409 system_employee` for one of the gateway's own |
| `DELETE /api/boards/:slug/employees/:employee` | | |

## Realtime

`company:changed` frames gain `entity: "calendar"` with `{owner, kind}` (no titles), sent only
to sockets whose principal may read that owner's calendar. They are emitted from the calendar
store's writes (one per committed change set, not per row), and as `kind: "run"` when a run starts, closes, is skipped
or is undone, `kind: "sync"` when a sync goes through or fails, since neither need change anything on the calendar, and
`kind: "account"` for each of the two calendars when the choice of the operator's account moved Todos between them (call C60).
They are filtered with the same readable rule as `GET /api/calendar` (task T039b). The web app invalidates
`['work-items', 'calendar', owner]`.

## One operator, personal departments and recurring work (proposed)

None of this is built (calls C78 to C90). Errors are `{error, code}` like the rest. "The person" is the
signed-in owner account, or the gateway's own token for `@operator`. No session may call a route marked †.
The first two rows are what the setting's own route must give, whatever path it ships under.

| Route | Body | Answer |
|---|---|---|
| `GET /api/calendar/operator-account` † | | `{account, chosenBy, chosenAt, confirmedAt, recoveredAt, valid, choices[], closes}`. `choices` is who this caller may choose. `closes` is what each would close, and to whom, with `noAccount`: `{browsers: [{name, lastSeenAt}], connectors: [{email}], messaging: [{name, answers[]}], chats: <number>, dispatches: <number>, messages: <number>}`, what will stop standing for the operator |
| `PUT /api/calendar/operator-account` † | `{account: <user id> \| null, confirm: true}` | `409 operator_account_confirm` without `confirm`, with the list. `403 operator_account_chosen` once one is confirmed, to anyone but that account and the gateway's own token, and to everyone but the token when it is no longer valid. `403 operator_account_not_yours` for an owner whose first choice is another's account. `409 sign_in_required` where sign-in is turned off |
| `PATCH`, `DELETE /api/people/:id`, `POST /api/people/:id/reset-link` † | as now | on the confirmed account: `403 operator_account_protected` to another owner. To the account itself, for a demotion, disabling or deletion: `409 operator_account_in_use`, hand over or unset it first. A new display name is as now |
| `POST /api/people/invites`, `PATCH /api/people/:id`, `POST /api/account/setup` †, `POST /api/auth/invites/accept` | as now | `409 operator_account_confirm` when it would make a second active owner and the only one has neither confirmed nor unset |
| every `/api/sessions/:id…` route, a message set for later when it is sent, and the chat's sockets | as now | once one is confirmed, `404` to a person who can't read that chat, the same as for an id that doesn't exist. `POST …/stop` on a scheduler run stays as now |
| `parentSessionId` on `POST /api/sessions`, `/api/delegations` and `/api/terminals`; a `~<id>` tag in a comment | as now | a chat the caller can't read is treated as an id that doesn't exist: the same refusal where there is one, else as naming none. For a tag it is left out before the prefix is matched, so it can't make one ambiguous. Nothing is delivered to it |
| `POST /api/sessions/bulk-delete` | as now | leaves out, as it does an unknown id, every chat the caller can't read |
| `PATCH /api/account/time-zone`, making a department private | as now | once one is confirmed, `403 sign_in_required` from a browser with no account |
| `POST /api/calendar/bring-over` † | `{preview: true}`, or `{fingerprint}` | Only the chosen account, from its own signed-in browser: `403 bring_over_own_account_only` to anything else (an agent session, a connector, the gateway's own token, a browser with no account, another owner), `409 operator_account_not_chosen`, and `409 operator_account_confirm` where several owners share the instance and the choice is not confirmed. With `preview`: `{fingerprint, from, moves, deleted, left, named, privateWords, zones, keepsClockTime, turnsOnOperator, closesOnly, replacedReasons, takesZone}`: counts for each table, what is left and why, the names of hours and the calendar file others will be able to read, and no word that was typed. With `fingerprint` (the preview's) it does what that preview said, in one transaction, and answers `{moved: true, …the same}`, with `unfinished: ["calendar file"]` when the file could not be carried or put aside (pressing again finishes it). `409 bring_over_changed` with `{preview}` when what would be done is no longer what the fingerprint names, moving nothing. `409 nothing_to_bring` and `409 no_personal_board` come with `{preview}` too. `400` for a body without one of the two |
| `GET`, `POST /api/personal-employees` † | `{displayName, persona, engine?, model?}` | The person's agents, by every name that is them now (an account that stands for the operator holds its own and `@operator`; the old operator, without the role, reaches none of the new one's) (`model` is what the file names, `null` where it names none, and never the alias a chat falls back to; `runModel` is added for one a calendar of theirs names as its scheduler's agent: the model its runs use, the agent's own else the engine's configured one), with `changedOutside: true` on one whose file is not what they last saved, and `file: {persona, engine, model}` giving what the file says now; `201` with the new one. `409 operator_account_unset` where several owners share `@operator` |
| `PATCH`, `DELETE /api/personal-employees/:name` † | the same fields | `404` for an agent that is not theirs. `DELETE` takes it off every Todo it holds in backlog or blocked, each through the assignment every change goes by, so each has its event (in review, done and cancelled keep it as history), and answers `{deleted, calendars: {cleared, left}, todos}` with the ids taken off; while it is working on a Todo (executing) it answers `409 employee_working` with `todos` and takes nothing off, and `409 todos_not_released` if one could not be taken off, in which case none was (all or none, in one transaction). A calendar whose file named it as the scheduler's agent now names none (`cleared`), or still names it because the file could not be changed without touching the rest (`left`, a config problem as for any agent that is gone) |
| `GET`, `PUT`, `DELETE /api/people/:id/employee-allowance` † | `PUT`: `{limitUsd, engines[], models[], account?}` | What an owner has allowed a board member's own agents (call C96), on the member's page in People. The operator's gate, as the rest of `/api/people`: an owner in the app, never an agent's session or the member. Answers `{person, allowance, month, choices}`: `allowance` is `null` until the first `PUT`, else `{person, limitUsd, engines[], models[], account, on, allowedBy, allowedAt, costClearedAt, turnedOffBy, turnedOffAt}`; `month` is `{since, startsAgain, timeZone, hold, costUsd, runsCostUsd, chatsCostUsd, chats, runs, costUnknownTurns}`, this month in the time zone of the member's calendar, as the one count says it (`startsAgain` is the 1st of the next month; `costUnknownTurns` counts those since an owner last saved, which are the ones that hold; `hold` is `null` or `{reason: "limit" | "cost-unknown", message}`, what stops the member's next turn for money, and for an unknown cost the message says an owner clears it by saving the allowance); `choices` is `{engines[], models[], modelsByEngine: {claude[], opencode[]}, opencodeCatalogue, accounts[]}`, what can be ticked (a model needs a known price: Claude's from the gateway's price table, opencode's from the price opencode's own list of models last stated for it, `ollama/*` free; `models` is every choice flat, and `opencodeCatalogue` is false when no list of opencode's with prices is held, so none of its models is offered and one cannot be saved). `PUT` allows, or changes what is allowed, and turns it on: `limitUsd` is required, a number of dollars with no default, and `0` is a limit; `engines` are engines that can be held (`claude`, `opencode`); `models` need a known price; `account` is `null` for the usual login or a Claude Code login this gateway has; `400` for any other field or value, `409 not_a_member` for an owner account. `DELETE` turns it off and keeps the limit (`404 not_allowed` for a member never allowed). A member who was never allowed has none of their agents running, and the scheduler as before. One turned off has the scheduler without an agent, within their limit; at 0 not at all. Whichever it is, an agent their calendar file still names (an owner made a member) is no problem in `problems` and is not used: `warnings` says so, and the file is not changed |
| `GET /api/member/employee-allowance` | none | The signed-in member's own use against their limit (call C96), for them alone: never another person's figures, engines, models or counts. Answers `{allowed: false}` for a member never allowed, else `{allowed: true, on, limitUsd, costUsd, since, startsAgain, timeZone, hold}`. `costUsd`, `since`, `startsAgain`, `timeZone` and `hold.reason` are the owners' `month` values, from the same code (`monthFigures`); `hold` is `null` or `{reason, message}` with the message in the refusal's own words to the member |
| `GET`, `POST /api/member/chats`, `GET /api/member/chats/:id`, `POST /api/member/chats/:id/message`, `…/stop`, `…/archive` | `POST`: `{employee, prompt}`; message: `{message}`; no other field | A board member's chats with their own agents that were held from the start (call C95). `GET /api/member/chats?employee=&archived=1&limit=&before=&beforeId=` answers `{chats[], hasMore, next, employees[]}`; `next` is `null` or `{before, beforeId}`, which are the two parameters of the next page (the last chat shown, by when it was last used and by its id, so chats used in the same instant are none of them skipped). An entry is `{id, kind, todo?, employee, employeeName, engine, model, createdAt, title, status, lastActivity, archived, stopped, closed, error?}`: `kind` is `chat`, or `todo-work` for the work their agent does on a Todo, and then `todo` is `{id, title}` with `title` `null` unless they may read that Todo; `stopped` is `null` or `{by: "you" \| "owner", reason, at}` and `closed` says the hold ended for good; `employees` are `{name, displayName, engine, model}`. `GET /api/member/chats/:id?before=<message id>&limit=` adds `{messages[], hasOlder}`, each `{id, role: user \| assistant \| notification, content, timestamp, queued?}`, and never how a turn ran. `POST` starts a chat with an agent of theirs (`201 {chat}`; `409` with the reason's `code` when their agents are off, at the limit or on a model no longer ticked, or `engine_unavailable` while the engine's version is being checked or is not available: nothing is made. One of their agents starting a chat with another of theirs, `POST /api/sessions` from a held session, is refused the same way, with the same words and code). A message is `{status: "queued", messageId, chat}`, or `409` for a chat that is closed or archived or when their agents are off or at the limit. Any other session, and an id nobody made, is `404 {error: "Not found"}` with the same body and steps, on every route, and an agent that is not theirs likewise. Never open to a member: search, terminal, files, attachments, copy, engine change, queue controls, other chats, other departments, org |
| a member's socket | | `chat:changed` `{id, action, title, status, lastActivity, archived, stopped, closed, error?}` for `created`, `started`, `updated`, `completed`, `interrupted`, `stopped`, `archived`, `deleted`, `queued` and `message`; `chat:delta` `{id, type: text \| text_snapshot \| error, content, streamBlock?, offset?}`. Only their own chats. `/ws/pty/*` and `/ws/voice/*` stay `403`, a member's own chat included |
| `GET /api/people/:id/employee-chats` †, `POST /api/people/:id/employee-chats/stop` †, `POST /api/people/:id/employee-chats/:chat/stop` † | | What every owner sees of a board member's agents (call C97). `GET` answers `{person, since, startsAgain, employees[], chats[]}`: an agent is `{name, displayName, engine, model, removed, chats, todoWork, lastUsed, running, costUsd, holdFailures}` (`chats` and `todoWork` are counted apart) and an entry `{id, kind, employee, lastUsed, createdAt, running, archived, costUsd, hold, stopped}`, with `kind` `chat` or `todo-work` (never which Todo: not its id and not its title) and `hold` `null` or `{failed: true, reason, at}`; `costUsd` is this month's. No title, word, persona or Todo. `POST …/stop` stops every chat that runs or has a message waiting (`{status, stopped}`, the number it stopped); `POST …/:chat/stop` one of theirs (`404` otherwise): `{status: "stopped", id, wasStopped: true}`, or `{status: "nothing-running", wasStopped: false}` for a chat with nothing running and nothing waiting, which records nothing and tells the member nothing. The member is told an owner stopped it |
| a turn of a board member's agent, a scheduler run on their calendar | | Refused before it starts, the engine not reached: `error` is words for the member that give the day it starts again. A chat or Todo turn is refused when their agents are not on, on an engine or model the owners did not tick, at the limit, and after a turn whose cost is not known; a scheduler run at the limit and after an unknown cost, as a skipped run filed under `monthly_cost_cap` or `unpriced_model` whose `summary` is the real reason (this member's limit, a limit of 0, an unknown cost, their agents not on) and the day it starts again, and Run now's answer carries it as `why`; an owner saving the allowance clears a hold for an unknown cost. At most two turns run at once for a member; the next waits and is asked again. A turn that is running finishes |
| `PUT /api/boards/:department/employees/:employee` | | gains `409 personal_department` on a personal board: make an agent there instead |
| `GET /api/org`, `GET /api/org/employees/:name` | | another person's personal agent comes without `persona` or `role` |
| `PATCH /api/org/employees/:name` | as now | `409 personal_employee` for a personal agent, and for a move into or out of a personal department |
| `POST /api/work-items/:id/dispatch`, `POST /api/delegations` | | on a personal board: start the agent named when it is of that department, else `409 personal_board` as now. `409 assignee_required` when the Todo names none |
| `POST /api/delegations` | | `409 personal_employee` when somebody other than the agent's person is the caller or is behind the calling session |
| `POST /api/sessions` | | `403` (no code, the reason in `error`) for the same caller |
| `POST /api/sessions/:id/message`, `POST /api/sessions/:id/scheduled-messages` | | `409 personal_employee` to a personal agent writing into a chat it may read that has somebody else behind it (its own child's, say), saying why and that a new chat is free; `404`, as for a chat the caller may not read, to anybody else who may not reach a personal agent's chat. A child's reply to the agent that started it still arrives |
| assigning or dispatching a personal agent on a shared Todo | | `409 personal_employee` for somebody other than its person, or a session with somebody else behind it |
| a comment that tags a personal agent | | `201`: the comment is kept and wakes nobody. A personal agent's own `@mention` or reply into a chat with somebody else behind it is delivered nowhere, and the thread says why (`was not woken`, `Reply not delivered`) |
| `POST`, `PATCH /api/calendar/series` | `template.autoStart` | built. `400` without `template.assignee`; on a personal board one of that department, else `409 personal_board`; judged again each time a start comes due (the Todo is left as made, with the reason once). An owner account or a session may set it; a board member may turn it off, and on only for one of their own agents on their own personal board |
| `POST`, `PUT /api/cron` | `todo` | built. `false` keeps no Todo for its runs; anything but `true` or `false` is `400`, and in the file it skips that one job. A personal agent as `employee` is `409 personal_employee`, and the refusal says to use a repeating Todo on the personal board |
| `GET /api/cron/series` | | built. `{series: [{id, title, owner, employee, board, rule, fixedTime, paused, nextAt}]}` for the repeating Todos that start an agent and that the caller may read: a person's own calendar's, on boards they read; for an agent's session, the calendars its requester and agent open to it, on boards that are not private, and it marks nothing. A caller with no calendar, a board member, or the calendar turned off is told of none. `GET /api/cron` stays an array of jobs (the plugin SDK reads it as one), each job with `todo` when it sets it and `problem` when its `todo` is wrong; `list_cron_jobs` carries the same list as `series` |

**For the member's chat and the owner's page (the screens that come next).** Where a member adds an agent, the screen says, in these words: "The people who run this machine pay for this and can see how much you use it. The app doesn't show them what you say. It is stored on their machine, and they could read it there." The member's chat shows an owner's stop as "an owner stopped this chat" (`stopped.by` is `"owner"`; the reason is `stopped`, `turned-off`, `disabled`, `removed` or `role-changed`), a closed chat (`closed`) as one that takes no more words, and a failed start or message with its `error` words. The route that makes a member's agent comes later.

**For the screens that follow (the series editor, and the grid, month and phone views).** The switch is reachable only through the API and the agent tool until they are built.

- *The editor sends and gets back.* `PATCH /api/calendar/series/:id` merges `template`: a field left out stays as it is, so today's editor, which sends only `template.title`, `template.estimateMin` and, when it hands the Todos to nobody, `template.assignee: null`, keeps `autoStart` and the agent when it saves other words. The switch is `template.autoStart: true | false`, the agent `template.assignee: string | null`. The reply is `200 {series}` with `series.template.autoStart` and `series.template.assignee`.
- *Refusals, each `{error}`, the code where there is one:* `400` `template.autoStart needs template.assignee…` (the switch on with no agent, which includes a save that hands the Todos to nobody while the switch stays on; the same save with `autoStart: false` goes through and takes the armed starts back, so the editor should send both together or offer the one without the other); `400` `template.autoStart is the operator's to set` (a board member's calendar may turn it off, and on only for one of their own agents on their own personal board; naming any other agent is `400` `template.assignee is the operator's to set`); `400` `template.autoStart must be true or false`; `409` `personal_board` (on a personal board, an agent that is not of that department); `409` `personal_employee` (a save that leaves the switch on with a person's own agent and changes the switch, the agent or the board, from a caller that could not name that agent: an agent's chat acting for somebody else, or with no record of who is behind it, as delegation refuses it). At each start the repeat's person must still be able to write on the board the Todo is on now (the root's, for a sub-Todo) and the agent must still be theirs; if not the Todo is left as it is, with the reason once and no board named. A series whose agent may no longer hold a Todo on its board is `problem: assignee_refused`, as for any series.
- *Previews.* A preview (`previews[]`) of a repeat that starts its agent takes no hour: `start` and `end` are `null` and the placer keeps none free for it. It carries `startsAt` instead, the instant it starts at, or `null` when it starts as its day begins (the field is on these previews only). A reader who may not read its board is told its day and no title, and no `startsAt`. A view draws it as a line on that day.
- *A save starts nothing at that moment.* `PATCH` and its sweep arm only a Todo whose start is still to come; one whose time has gone by or whose day has begun stays open with no start, and its activity says so once (a `dispatch_schedule_skipped` event with `afterChange: true`). Switching `template.autoStart` on takes the Todos already made off the calendar (no fixed time, no block, no auto-schedule) and off gives it back, unless a block was pinned or the time set by hand.
- *`starts[]`* is in `GET /api/calendar` as above, already narrowed to the Todos the reader may read. A view draws a line on `at`'s day (or at the time when `dateOnly` is false), takes no row of the grid, and opens the Todo by `todoId`.


A `403 private_mark` is not given to a personal agent for a write that only its own person's board would
hold back (call C84). Moving a Todo off that board still gives it, by whichever route.
