---
name: calendar
description: Read and change a user's calendar with the `calendar` tool. Use for planning when a Todo is worked on, blocked time (a Block time, Unavailable or a Fixed event), days off, a day's hours, or an event from Google Calendar.
---
# Calendar

Each user can have a calendar. It holds blocks of work on their Todos, their blocked time and their
Google Calendar events, and Hundredfold plans their auto-scheduled Todos around all of it. The
`calendar` tool reads and changes one. With no such tool, calendars are turned off here.

Say what you want in `op`, whose calendar in `owner`, the op's own fields in `args`, and why in
`reason`, which the owner sees beside the change.

## Whose calendar

- Leave `owner` out to use the calendar of the person you act for.
- `@operator` is open to every employee. Another user (`user:<id>`) is open only when you act for
  them, or they granted you on their personal board. The gateway decides; asking again will not help.
- Each person turns on their own calendar, in the app under **Calendar**, and you cannot do it for them.
  Until they do, only `op: "read"` and `op: "set_todo"` work on it, and nothing is planned. When a reply says a calendar
  is not turned on, tell whoever asked that nothing was booked and how to turn it on.
- Started to work on one Todo? You may set that Todo's own schedule with `op: "set_todo"`, whoever's
  calendar it is on.
- The owner sees every change you make, with your name on it, and can undo it. Change what you were
  asked to, and prefer the smallest change that does it.

## Reading

`{ op: "read", from: "2027-01-04", to: "2027-01-10" }`, at most 42 days. One line per item, in the
calendar's own time zone, then changed hours, deadlines, what is at risk and what has no time yet.
The ids in square brackets are the ones the other ops take, and a tag says which kind blocked time is (`block time`, `fixed event`) with its note in brackets after it. "Busy" with no id is time whose details
you may not see.

A repeating Todo's Todo is made at most 12 hours before its day, so the read also lists "Repeating Todos
to come, not Todos yet": the days after that, each with its repeat's id. They are not Todos: there is no
number to act on, and one with a time holds that time, so nothing is planned there. A repeat with no fixed time
has a time for each day of the planning horizon too, chosen by the planner (at its `preferredTime` if it has
one; those lines say "time chosen by the calendar"): it is held the same way, and the Todo takes that time when
it is made if it is still free. A day with no free time is a line with no hour. Change the repeat, not
the line (`op: "repeat"` changes it).

## Times

Write a time as `2027-01-05T14:00`, read in the calendar's own zone, or with an offset. Blocks and
fixed times are on 5-minute steps. Lengths are in minutes.

## Changing

| op | fields |
|---|---|
| `op: "set_todo"` | `todoId`, and in `args` any of `estimateMin`, `progressMin`, `autoSchedule`, `minChunkMin`, `noChunks`, `dailyCapMin`, `schedule` (an id from a read), `deadlineKind` (`soft` or `hard`), `fixedStart` with `fixedDurationMin`, `preferredTime` with `preferredFlexMin`, `orders` (see What comes first), or `removeFromCalendar: true` alone. **With `todoId` alone it only reads**, orders included. `null` clears a field that can be empty. The reply ends with where the Todo is planned ("Planned: Mon 2027-01-04 09:00–10:00 and 2 more"), or "Not scheduled" and why |
| `op: "busy"` | `args`: `start`, `end`, and if wanted `kind`, `title`, `note`, `repeat`, `bufferBeforeMin`, `bufferAfterMin`. `kind` is `unavailable` (the default: time the person cannot work, which with no title shows as Busy), `block` or `event` (below). `note` says why it is blocked, and `null` clears it. `reason` is for the change record only, and never becomes the note. A title or note you give is shown as written, whatever you have read. With `id` it changes that one, and its kind stays; with `id` and `remove: true` it goes |
| `op: "time_off"` | `from`, `to`: whole days off (Days off), both included, and `note` if wanted. To unmark, remove it with `op: "busy"` by its id |
| `op: "override"` | `args`: `day`, `kind`, `ranges`. Changes one day's hours; see below |
| `op: "work_block"` | `todoId` and `args` `start`, `end` to place a block, which is pinned. With `id`: `start`, `end`, `pinned`, `doneMin`, or `remove: true` |
| `op: "repeat"` | A repeating Todo; see below. `args` with nothing to make lists them (`board` narrows it) |
| `op: "skip"` | `todoId` of one Todo of a repeating series. It is cancelled and the next one comes as usual; see below |
| `op: "link_event"` | `args`: `calendarId`, `eventId`. Makes the event a Todo, on `board` or the owner's personal board. `unlink: true` parts them; `ignore: true` or `false` says whether the event takes up time |
| `op: "run"` | Starts a scheduler run, which reconsiders estimates and order. It says so when none is needed |
| `op: "changes"` | Why the calendar is as it is. With nothing in `args` it lists what changed lately, newest first (`since`, `source` and `limit` narrow it): what, from when to when, why, and who or which run. With `args.runId` it gives that run's record: its summary, what it changed and why, what it was refused, and what is at risk. Where a reason is withheld from you, because it may name something on a private board you are not on, it says so; never guess one. A run's own session is not yours to open |
| `op: "replan_from_now"` | Lets go of unfinished blocks in the past and places that work again from now |
| `op: "settings"` | Reads a calendar's settings, time zone and work hours, or changes them with `args` `set` (and the operator's limits with `limits`, its zone and hours with `timeZone`, `defaultSchedule` or `schedule`); see Settings below |

- **Taking a Todo off the calendar.** `autoSchedule: false` takes away the Todo's blocks that have not started and are not
  pinned, in the same change. `removeFromCalendar: true` (alone) takes every block that has not started, pinned ones too, and
  turns Auto-schedule off; it is refused for a Todo with a fixed time, which is changed through `fixedStart`. A person
  puts both back with one Undo. `autoSchedule: true` puts the Todo back on the calendar. A block that has started or is over stays.
- **A preferred time or a fixed time.** `preferredTime` (`"12:30"`, on a 5-minute step, in the calendar's zone) is a time the planner aims the
  Todo's block at and may move from, by `preferredFlexMin`: `30`, `60` (the default), `120` or `1440` (any time that day). Use it when
  the time is a wish ("walk the dog around lunchtime"): the planner puts the block on its day as near that time as it can, earlier or
  later, whichever is nearer, and takes the nearest free time that day when the window is full. The Todo says so when it had to go
  outside it. Anything fixed, pinned, Unavailable or a Day off wins over it, and a re-plan may move the block. Use `fixedStart` only
  when the time is exact (a meeting, a booking): the block stays there. A Todo has one of the two: setting one clears the other, and
  a body that sends both is refused. `null` for `preferredTime` clears it and its flex. It only matters for a Todo that is auto-scheduled.
- **Let the planner place work.** To get a Todo done by a date, give it an estimate, a deadline
  (`edit_work_item`) and `autoSchedule: true`. Place a block yourself only for a time someone asked for.
- **Estimates.** Yours is stored as suggested until the owner confirms it. Send `confirm: true` only
  when they told you it is right.
- **Pins.** Nothing but a person or an employee moves a pinned block. Unpin it with `pinned: false`
  to let it be planned again. Moving a block pins it.
- **Skipping** cancels that one Todo, so skip only what you were asked to. You are refused one that is
  in review, that somebody else is working on, or that has open sub-Todos, its own or further down.
  The answer says which: leave it, and tell whoever asked.
- **Block time** (`kind: "block"`) is one stretch of one day: no `repeat`, no buffers (it is refused with any), and `start` and `end` on the same day. Use it to keep part of a day free or to start or stop a day early. It counts as a change to the day for hooks and for the scheduler. It is not for whole days: use `op: "time_off"`.
- **Fixed event** (`kind: "event"`) needs a `title`, may `repeat`, and keeps the default buffers. Nothing is placed over it and a quick fix never offers to delete it. It is not sent to Google Calendar.
- **A fixed time** is the Todo's, not its block's: change `fixedStart`.
- **`repeat`** is `{ freq: "daily" | "weekly" | "monthly", interval, days: ["mon"], until: "2027-06-30" }`.

### Repeating Todos

`op: "repeat"` does what the app's editor does, to the repeats of the calendar's owner. It uses `args`:

- `{ op: "repeat" }` lists them, each with its id, rule, board, open Todos and next day; `args: { board }` narrows it, and `args: { parentId }` lists only the ones that make their Todos under that Todo. A repeat on a private board is listed only when you name that board and are allowed on it.
- To make one, give `board`, `template` (`title`, and if wanted `body`, `priority`, `estimateMin`, `deadlineKind`, `minChunkMin`, `noChunks`, `dailyCapMin`, `scheduleId`, `assignee`, `preferredTime` with `preferredFlexMin` (every Todo it makes is aimed at that time, as above), and `autoStart` with an `assignee`), `rule` and `kind` (`"must_do"` or `"skippable"`). Also `fixedTime` (`"10:00"`, `null` for none; a repeat has a `fixedTime` or a `preferredTime`, and setting one clears the other), `stackLimit`, `leadMin`, `startsOn`, `endsOn`, `paused`. The rule is `{ freq: "daily" | "weekly" | "monthly", interval: 1, days: ["mon"], monthDay: 15 }`. The owner's calendar must be turned on.
- `board` may name a project of it (`platform:website`) when making, changing or listing: its Todos are then filed there. `platform:-` is no project, the plain board leaves the project as it is, and another board clears it. Not beside `parentId`: those Todos are in the parent's project.
- `parentId` (a Todo's id) makes each Todo as a sub-Todo of that Todo, on its board, so `board` may be left out (a different one is refused). The Todo must be open, readable and addable-to by the calendar's owner, and not at the deepest level of sub-Todos, else it is refused when you save. `parentId: null` takes the repeat off its parent and leaves it on the board it was on. When the parent is closed, can no longer be read, or is moved too deep to take sub-Todos, the repeat is paused (`Stuck: Paused: its parent Todo is closed`) and makes none until it is given another parent, or none. Moving the parent to another board moves the repeat with it.
- With its `id` and the fields to change it changes that one: what you leave out stays, and a change applies to the Todos it makes from now on, not to ones already made; the exception is a repeat that starts its employee, whose time, employee and switch also move the Todos already made that have not been started (a block you pinned and a time you set by hand stay yours), and a change starts nobody at that moment. `paused: true` stops it making Todos until `paused: false`. It stays on its calendar, and you may move it to another board only as you may move a Todo.
- `remove: true` with its `id` ends it. It makes no more Todos, and its open Todos are left open (`closeOpen: false`) or closed with it (`closeOpen: true`), except any that have open sub-Todos, that somebody is working on or that are on a board you may not change. You are asked which when it has open Todos, and the answer says how many were closed and how many stayed.
- `autoStart: true` (with an `assignee`) starts that employee on each Todo it makes, at its `fixedTime` or as its day begins, through the same dispatch-for-later a person arms by hand. Such a Todo takes none of the person's time: it has no block and is not auto-scheduled, and shows as a line on its day. On a personal board the `assignee` must be an employee of that department (else `409 personal_board`). It is judged again each time a start comes due: if the employee, its department, its person or the Todo no longer allow it, the Todo is made all the same, nobody is started, and the Todo says why. The calendar of a board member starts only that member's own employee. A cron job cannot do this for a person's own employee; this is the way.
- A repeat has one time of day. Three times a day is three repeats.
- A repeat on a private board is refused or withheld as it is in the app (who may read it is the app's rule), and the private-board note below says what you carry. A scheduler run has no `calendar` tool.

### What comes first

`orders` in `args` sets what a Todo (`op: "set_todo"`) or a repeat (`op: "repeat"`, with its `id` or as it is made) comes after. It is a list of 1 to 20 changes, all or none:

- `{ do: "set", earlier, kind }`: `earlier` is a Todo's id or a repeat's. `kind` `"after"` is order only. With `"must_after"` the later one does not happen unless the earlier one is done: between two repeats that day's later one is skipped too, and otherwise the later one is held for a person to choose.
- `{ do: "remove", order }` takes one off, `"set_aside"` stops the calendar following it and `"count"` follows it again. `order` is the id in brackets in a reply.
- `{ do: "replace", order, earlier }` waits for something else instead.

Replies list them. A Todo cannot follow a whole repeat, only one day's Todo of it, and a new repeat takes `set` alone. A "Blocked by" link counts on the calendar as `"must_after"`: set it aside here, or remove the link with `unlink_work_items`. An order wins over preferred times and deadlines, not over fixed times or pinned blocks, which show as out of order. Do not choose for a person what a held one does.

### A day's hours

To keep part of a day free, make a Block time with `op: "busy"`. `op: "override"` still takes the kinds below, and what it made earlier is read and reset as before. `ranges` are the hours to take out of the day: `["13:00-15:00"]` blocks early afternoon.

| kind | ranges |
|---|---|
| `kind: "off"` | none: no work that day |
| `kind: "start_later"` | from midnight to the new start: `["00:00-11:00"]` |
| `kind: "stop_early"` | from the new stop to midnight: `["15:00-24:00"]` |
| `kind: "block"` | any hours in the day: `["13:00-15:00"]` |
| `kind: "reset"` | none: back to the usual hours |
| `kind: "lighten"` | none: moves the lowest-priority work off a day that holds more than it has time for. It changes no hours |

## Settings

Each calendar has its settings in a file of its own: `calendar/operator.md` for `@operator`, `calendar/user-<id>.md` for anyone else (the
reply to `op: "settings"` names the file). Its owner edits it by hand or on **Settings → Calendar**, and what you change is changed
in that file, so the three always agree. The file has the settings as lines at the top, and below them the owner's rules in their own
words, which you do not write.

- `{ op: "settings" }` reads them, with what each means and who may change them. Anyone who may use a calendar may read its settings.
- `{ op: "settings", args: { set: { "runs.enabled": false } } }` changes some: the same write the screen makes, so the file's
  comments, rules and unknown lines stay. A change that is refused says why, each problem with its line, and whether the value was
  the fault or the file already had a mistake (then it is the owner's to put right first). `null` turns off a setting that may be off.
  Only a session that acts for the calendar's owner may write them. An employee the owner granted, one that acts for nobody, and a
  scheduler run may not. Change only what you were asked to, and say what you changed.
- `runs.enabled: false` stops every AI run of that calendar and so what it costs; placement goes on. Missing means on.
- The instance's limits are the operator's: `{ op: "settings", args: { limits: { monthlyUsd: null } } }`, written only by the operator or a
  session acting for them. A call changes `set` or `limits`, not both; anything else in `args` is refused. No monthly limit is the default; `monthlyUsd: 0` stops every run.
- A calendar's time zone, default schedule and work-hour schedules are read with `{ op: "settings" }` (each schedule with its days and hours) and changed in the same way, under the same rule: only a session acting for the calendar's owner writes them, and a scheduler run never does. One kind of change to a call:
  - `args: { timeZone: "Europe/London" }` and `args: { defaultSchedule: "<id>" }`, together or alone (`timeZone: null` goes back to the instance's zone). Work is planned again in the new zone.
  - `args: { schedule: { id, name, timeZone, weekly: { mon: [["09:00", "17:00"]], thu: [["09:00", "12:00"], ["13:00", "17:00"]] } } }` saves a schedule, new when the `id` is new. `weekly` maps weekdays (`mon` to `sun`) to sorted, separate ranges, and a day left out has no hours. `timeZone` is the schedule's own, or `null`.
  - `args: { schedule: { id, remove: true } }` removes one, which is refused while a Todo or the default uses it.
- Turning a calendar on, and naming the operator's account, stay a person's: neither is a setting here.

| setting | what it is | may be |
|---|---|---|
| `employee` | Who runs the scheduler's sessions; null is a plain session. Only an employee the operator allows (calendar.runs.allowed.employees). | a name, or null |
| `engine` | The engine a run uses; null is the instance's default. Only one the operator allows. | a name, or null |
| `model` | The model a run uses; null is the engine's default. Only one the operator allows. | a name, or null |
| `effort` | How hard the model thinks on a run; null is the model's default. | a name, or null |
| `defaultEstimateMin` | A Todo with no estimate is planned as this long (minutes). | a whole number from 1 to 1440 |
| `defaultMinChunkMin` | The shortest block work is cut into (minutes). | a whole number from 5 to 480 |
| `bufferBeforeMeetingMin` | Time kept free before a meeting (minutes). | a whole number from 0 to 240 |
| `bufferAfterMeetingMin` | Time kept free after a meeting (minutes). | a whole number from 0 to 240 |
| `bufferBetweenBlocksMin` | Time kept free between two blocks of work (minutes). | a whole number from 0 to 240 |
| `breakAfterMin` | A break is planned after this long without one (minutes); null is no breaks. | a whole number from 15 to 1440, or null |
| `breakMin` | How long a planned break is (minutes); null is none. | a whole number from 5 to 240, or null |
| `freezeWindowMin` | A block that starts within this long is never moved (minutes). | a whole number from 0 to 1440 |
| `horizonDays` | How far ahead work is planned, in days. | a whole number from 1 to 60 |
| `warnMarginDays.soft` | Working days before a soft deadline at which it is warned of. | a whole number from 0 to 30 |
| `warnMarginDays.hard` | Working days before a hard deadline at which it is warned of. | a whole number from 0 to 30 |
| `stackLimit` | How many missed occurrences of a repeating must-do Todo may pile up. | a whole number from 1 to 100 |
| `autoScheduleNewPersonalTodos` | Whether Todos added to the person's personal board are planned for them. | true or false |
| `runs.enabled` | Whether the scheduler's AI runs happen at all. false stops every one (the hourly run, a run a change asks for, Run now) and so spends nothing; blocks are still placed by the settings. Missing means true. | true or false |
| `runs.hourly` | Whether the hourly run includes this calendar. Changes and Run now still start a run. | true or false |
| `dayLoadWarnPercent` | A day this full (percent of its free time) is marked. | a whole number from 1 to 100 |
| `notify.blockStart` | Tell the person shortly before a block of work starts. | true or false |
| `notify.leadMin` | How long before a block starts they are told (minutes). | a whole number from 0 to 240 |
| `notify.dailyPlan` | Tell the person the day's plan once a day, when their working day starts. | true or false |
| `limits.runsPerDay` | Scheduler runs one person may have in a day (calendar.maxRunsPerUserPerDay); 30 when unset. | a whole number of at least 1 |
| `limits.monthlyUsd` | US dollars one person's runs may cost in a month (calendar.runs.monthlyUsdPerUser). null or unset is no limit; 0 stops every run. | a number of at least 0, or null |
| `limits.concurrency` | Runs going at once across everyone (calendar.runs.concurrency); 2 when unset. | a whole number of at least 1 |
| `limits.allowUnpricedModels` | Whether a run may use a model whose price is not known, so its cost can't be counted (calendar.runs.allowUnpricedModels). Unset follows the monthly limit: allowed with none, held with one. | true or false |

## Private boards

A result that opens with `PRIVATE BOARD` carries a private board's content, and so do you from then
on. Keep it out of notes, other boards and messages to anyone not on that board: the gateway does not stop your writes, so
that is yours to keep. The gateway still marks you with the board, so you and whatever you message are read only by that
board's members. Titles, notes and reasons you write on the calendar are shown to everyone who reads it, as written.
