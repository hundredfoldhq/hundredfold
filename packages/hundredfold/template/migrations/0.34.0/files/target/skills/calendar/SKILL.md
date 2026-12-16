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
number to act on, and one with a time holds that time, so nothing is planned there. Change the repeat, not
the line (a repeating Todo is made and changed in the app).

## Times

Write a time as `2027-01-05T14:00`, read in the calendar's own zone, or with an offset. Blocks and
fixed times are on 5-minute steps. Lengths are in minutes.

## Changing

| op | fields |
|---|---|
| `op: "set_todo"` | `todoId`, and in `args` any of `estimateMin`, `progressMin`, `autoSchedule`, `minChunkMin`, `noChunks`, `dailyCapMin`, `schedule` (an id from a read), `deadlineKind` (`soft` or `hard`), `fixedStart` with `fixedDurationMin`. `null` clears a field that can be empty |
| `op: "busy"` | `args`: `start`, `end`, and if wanted `kind`, `title`, `note`, `repeat`, `bufferBeforeMin`, `bufferAfterMin`. `kind` is `unavailable` (the default: time the person cannot work, which with no title shows as Busy), `block` or `event` (below). `note` says why it is blocked, and `null` clears it. `reason` is for the change record only, and never becomes the note. A title or note you give after reading private content is accepted and kept apart: only people who can read every board you read are shown it, and everyone else sees Busy. With `id` it changes that one, and its kind stays; with `id` and `remove: true` it goes |
| `op: "time_off"` | `from`, `to`: whole days off (Days off), both included, and `note` if wanted. To unmark, remove it with `op: "busy"` by its id |
| `op: "override"` | `args`: `day`, `kind`, `ranges`. Changes one day's hours; see below |
| `op: "work_block"` | `todoId` and `args` `start`, `end` to place a block, which is pinned. With `id`: `start`, `end`, `pinned`, `doneMin`, or `remove: true` |
| `op: "skip"` | `todoId` of one Todo of a repeating series. It is cancelled and the next one comes as usual; see below |
| `op: "link_event"` | `args`: `calendarId`, `eventId`. Makes the event a Todo, on `board` or the owner's personal board. `unlink: true` parts them; `ignore: true` or `false` says whether the event takes up time |
| `op: "run"` | Starts a scheduler run, which reconsiders estimates and order. It says so when none is needed |
| `op: "replan_from_now"` | Lets go of unfinished blocks in the past and places that work again from now |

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

## Private boards

A result that opens with `PRIVATE BOARD` carries a private board's content, and so do you from then
on. Keep it out of notes, other boards and messages to anyone not on that board. Afterwards a title or
note you put on blocked time or days off, a reason you put on a day, or give when re-planning, is kept as private words: shown only to people who can read
every board you read, and as Busy to everyone else. A reason on a Todo's own change, an event or a schedule's name
is still refused: send it without.
You may still change a Todo's scheduling fields with `op: "set_todo"`, without a reason.
