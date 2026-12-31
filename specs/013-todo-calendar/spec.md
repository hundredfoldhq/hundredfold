# Feature Specification: Calendar and Auto-Scheduling for Todos

**Feature Branch**: `spec/todo-calendar`

**Created**: 2026-12-13

**Status**: Ready to build. All clarification questions (Q1 to Q7) are answered; see
[Clarifications](#clarifications). Re-checked against `main` on 2026-12-14. Released since.
**Agreed on top, not built** (2026-12-16): one operator, personal departments and
recurring work, FR-080 to FR-094, designed in [personal-department.md](personal-department.md). How board
members get agents of their own, FR-095 to FR-100, is proposed in its section 6.
A requirement they change says so in a note that starts "Proposed".

**Input**: Extend Todos into a calendar with automatic scheduling, so the operator can plan
their own day in Hundredfold instead of a separate AI calendar product such as Motion. The
calendar builds on Todos and does not replace them. Requirements: a calendar view that works
on a phone; fixed times and deadlines on Todos; sync with the operator's real calendar,
Google first; blocked-out time up to whole days; per-Todo auto-scheduling by estimated
duration, with chunking and partial progress; native repeating Todos of two kinds; a
scheduler that is an ordinary session following a skill and a user-editable config file, run
by a built-in hourly cron and by board hooks; and Hundredfold MCP tools that let agents
change the calendar. The first focus is the operator's own tasks. Scheduling agents' work
comes later, and nothing in this spec may rule it out.

## Problem

Todos already carry a start date, a deadline, a priority and a sprint. Nothing turns them
into a plan for the day. Verified on `main` (0de6e984f; first verified at 5ae42c4f8):

- `startAt` and `dueAt` are stored as UTC instants. The API accepts a time of day
  (`packages/hundredfold/src/gateway/work-item-query.ts:56`). The web date picker has no
  time of day: it writes 12:00 UTC for a deadline and 00:00 UTC for a start
  (`packages/web/src/routes/todos/pickers/picker-contents.tsx:274`). Neither the instance nor
  the operator has a time zone setting.
- `startAt` only holds a backlog Todo back from dispatch
  (`packages/hundredfold/src/work-items/start-date.ts:99`). `dueAt` is display only.
- There is no duration estimate, no recurrence, no calendar or timeline view, and no
  connection to any external calendar. The gateway has no outbound OAuth flow.
- An `@operator` assignee already keeps a Todo from being auto-started
  (`packages/hundredfold/src/board-walk/board.ts:93`). That is the nearest thing today to a
  "personal" Todo.
- Boards are departments. A user holds a role on each board they can see: viewer,
  collaborator or owner (`packages/hundredfold/src/accounts/board-members.ts:4`,
  `packages/hundredfold/src/accounts/schema.ts:27`). No board belongs to one person, and
  no board can be made private.

The operator plans personal work in a separate product that schedules tasks around their
meetings. Their tasks, deadlines and commitments are therefore split across two systems, and
their agents cannot see or change the plan.

## Terms

- **User**: a person with an account on the instance. Every user has a calendar of their
  own (Q6). Where this spec says "the operator" about a calendar, read "the user who owns
  it": the operator is the first such user. Instance-wide settings (the Google OAuth client,
  limits on runs) are the operator's alone.
- **Board**: the existing grouping of Todos. In this spec a board is a department. Projects group
  Todos inside one (spec 018). They carry no roles and no privacy of their own.
- **Private board**: a board whose Todos, comments, attachments and linked sessions are
  readable only by its members. Any board can be marked private.
- **Personal board**: a private board that belongs to one user. Every user has one, shown
  apart from the other boards. Its Todos are never dispatched to an agent. *(Proposed, call C83:
  except to that person's own personal agents.)*
- **Personal department** *(proposed)*: the personal board seen as a department, with agents of
  its own. A **personal agent** is one whose department it is. It reads what its person reads.
- **Calendar**: the operator's time from now onwards: their external commitments, time they
  have blocked out, and the Todo work placed into the free time.
- **Schedulable Todo**: a Todo with an estimated duration that can be placed on the calendar.
- **Auto-scheduled**: a Todo whose placement the scheduler owns. Other Todos are placed only
  by a person (or by an agent acting on their behalf).
- **Work block**: one stretch of time reserved for one Todo. A Todo split into chunks has
  several work blocks.
- **Pinned**: a work block the scheduler must not move. A block placed or moved by hand is
  pinned.
- **Fixed time**: an exact start (and duration) given to a Todo by a person. It is a pinned
  work block that the Todo always has.
- **Deadline**: the existing `dueAt`. **Hard** means it must be met even outside working
  hours; **soft** means it is a target and may slip, with a warning.
- **Schedule (named)**: a weekly pattern of hours in which certain Todos may be placed, such
  as "Work hours" (Mon to Fri, 09:00 to 17:30) or "Evenings" (18:00 to 20:00). Each
  auto-scheduled Todo uses one schedule.
- **Busy block**: time the scheduler must leave free of Todo work: an external meeting, or a
  block the operator adds ("dentist", "no tasks today").
- **Buffer**: free time the scheduler keeps next to something: before or after a meeting,
  between work blocks, or as a break after a long stretch of work.
- **Placer**: deterministic code in the gateway, with no model, that proposes where work
  goes under the scheduling rules (Q4).
- **At risk**: a Todo whose current plan finishes too close to its deadline, after it, or not
  at all. See FR-032.
- **Time off**: a busy block covering whole days.
- **Minimum chunk**: the shortest work block a Todo may be split into. "No chunks" means the
  Todo is done in a single block.
- **Progress**: minutes of a Todo already done. Only the remainder is scheduled.
- **Repeating Todo**: a series that creates one Todo per occurrence. **Must-do**: every
  occurrence must be done, so missed ones remain open and accumulate. **Skippable**: a missed
  occurrence is closed as skipped when the next one becomes due.
- **Scheduler run**: one pass of the scheduling session over the calendar, from a trigger to
  an applied set of changes and a record of what it did.
- **External calendar**: the operator's calendar account with an outside provider (Google
  first).

## Prior art

Desk research on Motion, Reclaim, Akiflow, Sunsama, SkedPal, FlowSavvy, Morgen, Trevor,
Amie, Todoist, TickTick, Things and open-source schedulers shaped the requirements below. The
points it changed:

- **Visible failure.** Every product the operator might compare this to shows the work
  that did not fit: Motion's "could not fit" and at-risk markers, FlowSavvy's list of late
  tasks, Sunsama's "Overcommitted?" dialog. Products that reshuffle silently lose users' trust.
  This spec has an at-risk list (FR-030).
- **Pinning.** Motion, Reclaim and FlowSavvy treat a hand-placed block as fixed.
  Reviews of Reclaim complain when an exact-time item was moved anyway. Pins here are
  inviolable (FR-022).
- **Hard and soft deadlines.** Motion has both; only a hard deadline may break working hours.
- **Default estimates.** Reclaim and Sunsama fall back to a default duration. Motion refuses
  to schedule a task without a duration, which users find surprising. Here the session guesses one, marked as a guess (FR-013).
- **Repeating Todos.** Todoist, TickTick and FlowSavvy skip missed occurrences. No surveyed
  product documents a must-do mode in which missed occurrences stack, so the rules here are
  spelled out in full (FR-040 to FR-047).
- **External calendar.** Motion and Reclaim write task blocks into the user's primary
  calendar and do not read edits back. This spec writes to a dedicated calendar, which the user
  can remove in one step, and syncs both ways: its own events, and events the user turns
  into Todos (FR-064).
- **Agent access.** Reclaim, Akiflow, Sunsama and Morgen now ship MCP servers. Agent access
  to the calendar is expected, not novel.
- **Vendor risk.** Clockwise shut down in March 2026. Keeping the calendar's source of truth
  in the operator's own instance is a feature in itself.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - See my Todos on a calendar (Priority: P1)

The operator opens the calendar and sees their week. It shows their external meetings, the
Todos that have fixed times, the work blocks placed for other Todos, and each day's deadlines
in a strip at the top of the day ("Deadline: Send the quote"). On a phone the same calendar
opens as a day view that scrolls by day.

**Why this priority**: every other story needs somewhere to be seen. Seeing deadlines and
fixed times against real meetings is useful on its own, before any automation.

**Independent Test**: give three Todos a fixed time, a deadline and nothing respectively.
Open the calendar on a desktop and at phone width. The first appears at its time, the second
in the deadline strip of its day, and the third nowhere.

**Acceptance Scenarios**:

1. **Given** a Todo with a fixed time of Tuesday 14:00 for 45 minutes, **When** the operator
   opens the week view, **Then** a 45-minute block titled with the Todo appears on Tuesday at
   14:00, and opening it opens the Todo.
2. **Given** a Todo due Friday with no time of day, **When** the operator views Friday,
   **Then** "Deadline: <title>" appears in the strip at the top of Friday and nowhere in the
   timed grid.
3. **Given** a Todo due Friday at 16:00, **When** the operator views Friday, **Then** it
   appears in the strip as "Deadline 16:00: <title>", and a marker at 16:00 shows it in the
   grid.
4. **Given** a sub-Todo with a fixed time, **When** the calendar is shown, **Then** the
   sub-Todo appears like any other, labelled with its parent.
5. **Given** a phone-width screen, **When** the operator opens the calendar, **Then** it
   shows one day with the deadline strip on top. They can swipe or step between days and jump
   to today, without scrolling sideways.

---

### User Story 2 - Give Todos times, estimates and scheduling rules (Priority: P1)

From the Todo page, or straight from the calendar, the operator sets any of the following:
an exact time; a start date and a deadline, each with or without a time of day; an estimated
duration; whether the deadline is hard; whether the Todo is auto-scheduled; which named
schedule it uses; and its minimum chunk, or "no chunks". Dragging a Todo onto the calendar
gives it a time. Dragging an existing block moves it and pins it.

**Why this priority**: these are the inputs the scheduler and the calendar need, and today
the web cannot even set a time of day.

**Independent Test**: set every field on one Todo from the Todo page, reload it, and read
the same values back through the API and an MCP tool.

**Acceptance Scenarios**:

1. **Given** the Todo page, **When** the operator sets the deadline to "Fri 16:00", **Then**
   the stored deadline is 16:00 in the operator's time zone, not UTC.
2. **Given** an unscheduled Todo in the calendar's side list, **When** the operator drags it
   to Wednesday 10:00, **Then** it gets a pinned work block of its estimated duration there.
   If it has no estimate, the block takes the default length and the estimate is marked
   suggested.
3. **Given** an auto-placed work block, **When** the operator drags it to another time,
   **Then** it stays where they put it on every later scheduler run, until they unpin it.
4. **Given** a Todo with "no chunks", **When** it is scheduled, **Then** it gets exactly one
   work block of its full remaining duration, or none if no gap is long enough.

---

### User Story 3 - Block out time and days off (Priority: P1)

The operator adds a busy block ("school run", 15:00 to 15:30 daily) or marks a whole day
as time off ("no tasks today"). No Todo work is placed there. Any work already placed there
leaves straight away, and the scheduler then places it again.

**Why this priority**: scheduling around commitments is the core of the product, and not
every commitment is in the external calendar.

**Independent Test**: with work blocks on Thursday, mark Thursday as time off. Within a
minute no work block remains on Thursday, and the scheduler run that follows has placed that
work on other days.

**Acceptance Scenarios**:

1. **Given** work blocks placed on Thursday, **When** the operator marks Thursday as time
   off, **Then** those blocks leave Thursday at once and a scheduler run starts.
2. **Given** a pinned work block or a fixed-time Todo on Thursday, **When** Thursday is marked
   as time off, **Then** it is not moved. It is flagged as a conflict for the operator to
   resolve.
3. **Given** a repeating busy block (daily at 15:00 for 30 minutes), **When** the scheduler
   runs, **Then** no work block overlaps any of its occurrences.

---

### User Story 4 - Auto-schedule my Todos around my commitments (Priority: P1)

For each auto-scheduled Todo, the scheduler finds time inside that Todo's schedule. It avoids
busy blocks and external meetings, respects the start date, keeps to the minimum chunk, and
aims to finish before the deadline, with more urgent work first. It runs about hourly, and
straight away when something relevant changes. Work that cannot fit before its deadline is
listed as at risk, with the reason.

**Why this priority**: this is what replaces the product the operator uses today.

**Independent Test**: on a test instance with a fixed set of meetings, busy blocks and five
auto-scheduled Todos with estimates, deadlines and chunk rules, trigger a run. Check every
placement against the rules (FR-020 to FR-031) and check that the record of the run
explains it.

**Acceptance Scenarios**:

1. **Given** a 3-hour Todo due Friday with a 30-minute minimum chunk and gaps of 1 hour,
   45 minutes and 2 hours before Friday, **When** the scheduler runs, **Then** the 3 hours
   are placed across those gaps in blocks of at least 30 minutes, finishing before the
   deadline.
2. **Given** a Todo that cannot fit before its soft deadline, **When** the scheduler runs,
   **Then** it is placed after the deadline (or left unplaced), marked at risk, and listed
   with the reason ("needs 4 h before Fri 17:00, 2.5 h free").
3. **Given** a Todo with a hard deadline that cannot fit within its schedule, **When** the
   scheduler runs, **Then** it may be placed outside the schedule's hours before the
   deadline. If even that fails, it is at risk.
4. **Given** a Todo whose start date is next Monday, **When** the scheduler runs, **Then** no
   block is placed before next Monday.
5. **Given** a Todo that is not auto-scheduled, **When** the scheduler runs, **Then** its
   blocks and fields are untouched.
6. **Given** no relevant change since the last run, **When** the hourly trigger fires,
   **Then** no session is started, and the skip is recorded.

---

### User Story 5 - Record partial progress (Priority: P1)

After working on a 2-hour Todo for 30 minutes, the operator marks 30 minutes done. Only the
remaining 90 minutes stay scheduled. Marking a work block done records its length as
progress.

**Why this priority**: without it, the scheduler keeps placing work that is already done,
which is one of the commonest complaints about auto-scheduling products.

**Independent Test**: mark 30 of 120 minutes done and run the scheduler. The future blocks
total 90 minutes.

**Acceptance Scenarios**:

1. **Given** a Todo with a 120-minute estimate, **When** 30 minutes are marked done,
   **Then** the remaining time shown is 90 minutes and the scheduled future blocks total 90.
2. **Given** a past work block that was never marked done, **When** the next run happens,
   **Then** the scheduler does not count it as progress, and the remaining work is placed
   again.
3. **Given** progress at or over the estimate, **When** the Todo is not yet closed, **Then**
   it shows as "over estimate" and nothing more is scheduled until the estimate is raised.

---

### User Story 6 - See my plan in my real calendar (Priority: P1)

Work blocks, fixed-time Todos and deadlines appear in the operator's Google Calendar, on a
calendar of their own, so the plan is visible on any device and to people who book the
operator's time. Meetings in the operator's chosen Google calendars count as busy.

**Why this priority**: the operator named external sync a must. Without reading their
meetings the scheduler would place work on top of them.

**Independent Test**: connect a test Google account and schedule three Todos. All three
appear on the Hundredfold calendar in Google within one sync interval. Add a meeting in
Google over one of them, and the next run moves that block.

**Acceptance Scenarios**:

1. **Given** a connected Google account, **When** a work block is placed, **Then** a private
   event appears on the dedicated Hundredfold calendar in Google within the sync interval.
   It is marked busy, and its title is the Todo title unless titles are hidden.
2. **Given** a Todo deadline, **When** it syncs, **Then** it appears as an all-day (or timed)
   "Deadline: <title>" event marked free, so it blocks nobody's booking.
3. **Given** a new meeting in a chosen Google calendar that overlaps a work block, **When**
   the next sync and scheduler run complete, **Then** the work block has moved off the
   meeting.
4. **Given** the operator moves one of Hundredfold's work-block events in Google, **When**
   the next sync runs, **Then** the block is pinned at its new time. Deleted there, the
   block is placed elsewhere by the next run. Neither is ever silently put back.
5. **Given** a meeting in a chosen Google calendar, **When** the operator turns it into a
   Todo (from the calendar or through a tool), **Then** a Todo with the event's title and
   time as its fixed time is created and linked to the event. Moving or renaming either one
   changes the other at the next sync, where the operator may edit the event in Google.
6. **Given** a fixed-time Todo's event is renamed or moved in Google, **When** the next sync
   runs, **Then** the Todo's title or fixed time follows. When both sides changed since the
   last sync, the later change wins and the other is kept in the Todo's history.
7. **Given** the operator disconnects Google, **When** they choose to remove Hundredfold's
   calendar, **Then** every event Hundredfold created is gone in one step. Linked Todos stay,
   unlinked.

---

### User Story 7 - Repeating Todos (Priority: P1)

The operator creates "Weekly review, every Friday, 1 hour" as must-do, and "Gym, Mon, Wed
and Fri at 07:00" as skippable. Each occurrence is a Todo of its own. A missed must-do
occurrence stays open and stacks up with the next. A missed skippable occurrence is closed
as skipped when the next one becomes due.

**Why this priority**: the operator put it in the first release (Q1), and personal routines
depend on it. It builds on stories 1 to 4 and is built after them, as separate jobs.

**Independent Test**: create one series of each kind, let two occurrences pass undone, and
check open, skipped and scheduled occurrences against FR-040 to FR-047.

**Acceptance Scenarios**:

1. **Given** a must-do weekly series whose last two occurrences were not done, **When** the
   calendar is viewed, **Then** both overdue occurrences are open and visibly stacked
   ("Weekly review ×2 overdue"), and the scheduler places them oldest first.
2. **Given** a skippable series whose Monday occurrence was not done, **When** Wednesday's
   occurrence becomes due, **Then** Monday's is closed as skipped and shown faded on Monday.
3. **Given** a series with a fixed time (07:00), **When** an occurrence is created, **Then**
   it is a fixed-time Todo at 07:00 on its day. A series without a fixed time creates
   auto-scheduled occurrences, each due by the end of its period.
4. **Given** the operator edits the series, **When** they save, **Then** future occurrences
   change. Occurrences already created, done or skipped do not.
5. **Given** a must-do series with many missed occurrences, **When** the stack passes the
   series' limit (default 5), **Then** the oldest are not dropped. The series is flagged on
   the at-risk list, and no further occurrences are placed until the stack shrinks.

---

### User Story 8 - Agents change the calendar for me (Priority: P2)

The operator tells an agent "I'm off on Friday" or "make the tax return 2 hours, no
chunks". The agent makes the change through Hundredfold's tools, and the scheduler
responds as it would to the operator's own edit. Every change records who made it, and the
operator can undo it.

**Why this priority**: the operator asked for any agent to be able to do this. It is
also how voice and chat requests reach the calendar.

**Independent Test**: from an agent session, mark a day as time off, add a busy block,
change a Todo's minimum chunk and estimate, and pin a block. Each change appears in the
calendar and in its history under that agent's name.

**Acceptance Scenarios**:

1. **Given** an agent session, **When** it marks Friday as time off, **Then** the change
   takes effect as in story 3, and Friday's history names the agent and the reason given.
2. **Given** an agent changes a pinned block or a fixed time the operator set, **When**
   the change is made, **Then** it is allowed. It is listed in the operator's recent calendar
   changes with a one-step undo.
3. **Given** a department-scoped agent, **When** it reads the calendar, **Then** it sees
   busy times and the Todos it can already see. It does not see the titles of the operator's
   Todos on private boards it is not a member of, or of their external events (FR-073).

---

### User Story 9 - Tune how the scheduler thinks (Priority: P2)

The operator edits a plain config file, the same kind as the board walk's: working rules in
prose ("keep mornings for deep work", "never schedule after 19:00 on Fridays"), plus
settings for the engine, model, agent, run frequency, default estimate and buffer
between blocks. The next run follows it.

**Why this priority**: the operator wants control without code. A config file plus a skill
is how the board walk already works.

**Independent Test**: add "nothing before 10:00" to the config file and run the scheduler.
No new block starts before 10:00, and the record of the run cites the rule.

**Acceptance Scenarios**:

1. **Given** the config sets the agent, engine and model, **When** the scheduler runs,
   **Then** the session uses them. With none set, it runs as a plain session with no
   agent.
2. **Given** an edit to the config file, **When** the next run starts, **Then** the run
   reads the new file. No restart is needed.
3. **Given** a config rule the deterministic rules forbid (for example, placing work over a
   pinned block), **When** the run applies its changes, **Then** the rule loses, and the
   record of the run says why.

---

### User Story 10 - Agent work on the calendar (Priority: P3, later phase)

Later, an agent's Todo can carry a fixed time or an estimate and appear on the calendar,
and dispatch can wait for its time. The first release does not schedule agents. It only
keeps their path open: blocks belong to an owner (a user), and the scheduler places only
users' own work.

**Why this priority**: the operator said that scheduling agents' work is secondary and may
come later.

**Independent Test**: not tested in the first release. The data model review at the plan
gate checks that agent work can later be placed without a migration of existing calendar
data.

---

### User Story 11 - Private boards (Priority: P1)

Each user has a personal board, and any board can be marked private. The operator keeps "House
move" as a project on their personal board, or as a private board of its own when others share it. Members of a private board,
and the agents on it, see its Todos; nobody else does, and their calendars show only
busy time. An agent working on a private Todo is told the board is private and is
stopped by the gateway from copying it anywhere shared.

**Why this priority**: the operator asked for personal and private work to be kept apart
(Q2, Q7), and the calendar puts that work next to shared work.

**Independent Test**: mark a board private, give one agent access, and drive a second,
non-member agent and a non-member user through every list, search and feed. Then have
the member agent read a private Todo and try a shared-note write and a delegation to the
non-member.

**Acceptance Scenarios**:

1. **Given** a private board, **When** a non-member user searches for one of its Todo
   titles, **Then** nothing is found, and its blocks show on shared views as busy only.
2. **Given** an agent dispatched on a private Todo, **When** its session starts, **Then**
   its instructions name the board as private and say what it must not do (FR-077).
3. **Given** that session, **When** it tries to write a shared note or delegate to a
   non-member, **Then** the gateway refuses with a reason, and the refusal is recorded.
4. **Given** a personal board, **When** any dispatch route is tried, **Then** nothing is
   dispatched (FR-070).

---

### User Story 12 - Agents of my own (Priority: P1)

The operator adds an agent to their personal department. It plans their calendar across every
board they can see, works on their personal Todos when started, and talks with the other agents
as they need. Nobody else can open what it reads or its chats. A second person with an owner account
runs the same company and has a calendar, a board and agents of their own.

**Why this priority**: the operator asked for agents that work on personal things without being
cut off from the rest of the company.

**Independent Test**: two owner accounts, one chosen as the operator's, one personal agent, one
company agent and one private board shared with a member. Drive every row of the two tables in
personal-department.md, sections 1 and 3, through the API and the tools.

**Acceptance Scenarios**:

1. **Given** a chosen operator's account, **When** another owner account asks for the operator's
   personal board, calendar or runs by any route, **Then** they answer as if they did not exist, and
   company settings, open boards and ordinary chats work as before.
2. **Given** a personal agent that has read the person's calendar with its Google titles,
   **When** it delegates to a company agent, **Then** it is allowed, the new session is not
   marked, and it cannot open the personal board.
3. **Given** the same session, **When** it writes a shared note, **Then** it is refused.
4. **Given** it has read a Todo on a private board shared with others, **When** it messages an
   agent who is not on that board, **Then** it is refused.
5. **Given** a session that acts for another person, **When** it messages or starts the personal
   agent, **Then** it is refused.
6. **Given** a Todo on the personal board, **When** the person dispatches it to a personal agent,
   **Then** that agent starts. To any other agent, every route still refuses.
7. **Given** a shared Todo, **When** it is assigned to a personal agent, **Then** it stays on its
   board.
8. **Given** a board member an owner has allowed, **When** they chat with their own agent and ask it
   in any words to run a command, open a file or have a company agent do it, **Then** nothing runs,
   nothing is read and nobody is started.
9. **Given** that member has reached their monthly limit, **When** they send a message, **Then** no turn
   starts, and they and the owners are told.

---

### Edge Cases

- **The chosen operator's account is disabled, deleted or made a member** *(agreed, not built)*. Personal
  things stay closed to other owners until one of them chooses again, which is recorded.
- **A personal agent's person loses a private board, or their account is disabled** *(agreed, not built)*.
  The agent loses it on its next request; with the account off, it is not started.
- **An owner with personal agents is made a board member** *(proposed)*. Their old chats stop and
  don't open for them. Their agents wait until an owner allows them, and then work in new chats, held.
- **A board member with agents is made an owner** *(proposed)*. Their old chats stop. They can read and
  archive them, and start new ones.
- **An engine is updated while a member's chats are in use** *(proposed)*. They wait until the gateway has
  checked that the new version can be held.
- **Time zones and travel.** All times display in the user's time zone (a new setting per
  user, defaulting to the instance's, which defaults to the host's). Changing it moves nothing in absolute time. Floating rules such
  as "07:00 daily" follow the new zone from then on.
- **Daylight-saving changes.** A daily 07:00 fixed time stays at 07:00 local across the
  change. An hour that does not exist (spring forward) shifts to the next valid time.
- **A Todo closed early.** When a Todo is cancelled, its future work blocks are removed. When it is
  done they stay where they are, shown as done. Either way the time is freed at the next run.
- **A Todo reopened.** Its remaining work is placed again by the next run, if it is
  auto-scheduled.
- **Overlapping fixed times.** Two fixed-time Todos may overlap. Both are kept and both are
  shown, side by side, as a conflict.
- **No estimate.** The session guesses one and marks it suggested; failing that, the
  config's default (30 minutes) applies, also marked (Q3). Such a Todo is never silently
  ignored.
- **Deleted in Google.** A meeting linked to a Todo is deleted or declined in Google. The Todo
  stays open, loses its fixed time and link, and is flagged for the user to decide.
- **Buffers that do not fit.** Two meetings 5 minutes apart leave no room for a 10-minute
  buffer. No work is placed between them; the meetings themselves are never moved.
- **Moving work from a busy day.** Blocks on a day newly marked busy leave it at once
  (story 3). Nothing else moves until the next run.
- **Two triggers at once.** Hook and hourly triggers that arrive while a run is in progress
  are folded into one follow-up run. Two runs never apply changes at the same time.
- **Manual edit during a run.** A pin, move or time-off made while a run is in progress beats
  the run. The run's changes are checked against the latest state when applied, and any
  change that conflicts with a newer manual edit is dropped and reported.
- **The scheduler session fails** (usage limit, error or timeout). The calendar stays as it
  was. Placements already made stay valid, the failure appears in the run history, and the
  next trigger tries again.
- **Google unreachable or authorisation expired.** Scheduling continues on the last known
  busy times. The calendar view shows when it last synced, and the operator is told once.
  Hundredfold's own blocks queue for upload.
- **An external event moved onto a pinned block.** The pin stays. Both are shown, flagged as
  a conflict.
- **Very long Todos.** A Todo whose remaining estimate is larger than all free time before
  its deadline is at risk. It is not split below its minimum chunk to fit.
- **Sub-Todos.** A parent and its sub-Todos may both carry estimates. A parent's estimate
  covers only the parent's own work, not its children's.
- **A deleted repeating series.** Future occurrences not yet created are dropped. Open
  occurrences remain unless the operator chooses to close them too.

## Requirements *(mandatory)*

### Functional Requirements

**Calendar view**

- **FR-001**: The web app MUST provide a calendar view of Todos with day, week, month and agenda layouts
  (the agenda is one list from today on, grouped by day, with what is overdue first), a
  side list of unscheduled and at-risk Todos, and a jump to today.
- **FR-002**: On desktop the rail's Calendar item MUST open a Calendar sidebar, like the
  Chats and Consoles sidebars: today's day view first, or the agenda or a small month when the
  person has picked one of them from its view menu (kept per browser, apart from the tab's view),
  then the at-risk, unscheduled and repeating lists further down, and a View all button that opens the full calendar. The
  full calendar MUST be an ordinary tab in the shared strip (icon, title, close, like a Todo
  tab), not a pinned page icon. On a phone the calendar MUST default to the same daily home in
  a day layout that fits the screen width, with day-to-day navigation, reached from the tab
  bar, where it takes the slot Notes has while the calendar is turned on for the instance;
  its views are the day, the agenda and the month, and its View all opens the agenda. It is not a third view beside Board and List.
- **FR-003**: The calendar MUST show external busy time, busy blocks, time off, fixed-time
  Todos, work blocks (auto-placed and pinned, visibly different), and at-risk markers.
- **FR-004**: Deadlines MUST appear in a strip at the top of their day as
  "Deadline: <title>", with the time when one is set. A timed deadline also appears as a
  marker in the grid.
- **FR-005**: Opening an item on the calendar MUST open its Todo, using the app's existing
  way of opening a Todo (a tab beside a chat on desktop).
- **FR-006**: The calendar MUST support dragging an unscheduled Todo onto a time, and moving
  or resizing a work block. Every such action pins the result.
- **FR-007**: The calendar MUST follow the Hero design now on `main`: the design in
  `docs/design/hero-theme/` (`CONTRACT.md`, where v4.1 wins, and the mock-ups in
  `mockups/site`, which draw the calendar screens) and `specs/014-hero-ui/`. It MUST use
  Hero tokens and the shared primitives only: one dialog, popover, menu and tab system. The
  calendar and Settings → Calendar open as tabs in the one tab system, like every other
  destination; nothing opens as a separate page or a dialog-only screen. No raw colours, no
  `.glass-*` classes, and every state is shown with text or an icon as well as colour.
- **FR-007a**: Every calendar screen and state MUST be checked at desktop 1440×900 and phone
  390×844, in light and dark, with zero AA contrast failures and nothing clipped.
- **FR-008**: On a phone the user MUST be able to mark a block done or partly done, move a
  block (with a sheet rather than a drag), and ask for a re-plan, each from the day view.
- **FR-009**: The calendar MUST show when the external calendar last synced and, while sync
  is failing, the last error and how to fix it.

**Time on Todos**

- **FR-010**: Start date and deadline MUST each accept a date with or without a time of day,
  in the web app, the API and the MCP tools. A date without a time means the whole day.
- **FR-011**: Each user MUST have a time zone setting, defaulting to an instance setting that
  defaults to the host's. The API and tools MUST accept a date and time without an offset
  (today only `Z` or an offset is accepted), and read it in the zone of the user entering
  it, or for a tool call, the calendar owner's. The existing date-only
  behaviour (UTC midnight or noon) MUST be migrated so that existing Todos keep the same
  calendar day.
- **FR-012**: A Todo MAY have a fixed time: an exact start and a duration. A fixed time is a
  pinned work block that the scheduler treats as busy.
- **FR-013**: A Todo MAY have an estimated duration, in minutes, with a flag saying whether
  it is confirmed, suggested or default. Only a person confirms an estimate, or a tool call
  that says it is confirming one. When an auto-scheduled Todo has no estimate, the scheduler
  session guesses one and marks it suggested; if it cannot, the config's default (30
  minutes) applies, marked default (Q3). Suggested and default estimates show as such ("~45m")
  until confirmed.
- **FR-014**: A Todo MAY have a recorded progress, in minutes done. The remaining duration is
  the estimate minus the progress, and never less than zero.
- **FR-015**: The start date MUST also mean "not before" for placement: the scheduler places
  no work on a Todo before its start date. Its existing meaning, holding back dispatch, is
  unchanged, except that a whole-day start begins at 00:00 of that day in the time zone of the
  calendar the Todo is on, whether calendars are switched on or off, and a dispatch scheduled
  for that day fires then (plan call C43).
- **FR-016**: A deadline MUST be either hard or soft, soft by default.

**Scheduling rules** (the deterministic rules every run obeys, whatever the session decides)

- **FR-020**: Only Todos marked auto-scheduled are placed by the scheduler. Auto-scheduling
  is set per Todo, off by default. The config file may set a default for new personal Todos.
- **FR-021**: Work is placed only inside the Todo's named schedule (default: the operator's
  default schedule), after its start date, and outside busy time, time off, external busy
  time, fixed times and pinned blocks. The one exception is a hard deadline (FR-024).
- **FR-022**: Pinned blocks and fixed times MUST never be moved, shortened or removed by a
  scheduler run.
- **FR-023**: Every work block MUST be at least the Todo's minimum chunk, except the final
  remainder when that is shorter. A "no chunks" Todo gets one block of its whole remaining
  duration. The minimum chunk is set per Todo, defaulting to the config's value (30 minutes
  unless changed).
- **FR-024**: A hard deadline MAY place work outside the Todo's schedule, but never over busy
  time, time off or pinned blocks.
- **FR-025**: Buffers MUST be configurable, and the placer MUST keep them free of work:
  before meetings (default 0 minutes) and after them (default 10 minutes); between
  consecutive work blocks (default 0); and a break after a stretch of continuous work
  (default off; for example 15 minutes after 2 hours). A meeting here is busy time from an
  external calendar or a busy block, not a work block. A busy block or external event MAY
  override its own buffers (for example, 30 minutes of travel before an event with a
  location). Buffers are shown on the Hundredfold calendar and are not written to external
  calendars. A hard deadline (FR-024) MAY use buffer time; nothing else may.
- **FR-026**: Blocks starting within a configurable freeze window (default 60 minutes) MUST
  NOT be moved by a run unless they now overlap busy time. This stops the plan for the next
  hour from shuffling under the operator.
- **FR-027**: When there is not room for everything, work is ordered by: hard deadlines that
  are at risk; then deadline, soonest first; then priority; then age. The session may change
  this order only within the limits of FR-021 to FR-026, and the record of the run MUST say
  when it did.
  [024-calendar-order](../024-calendar-order/spec.md) FR-013 changes the urgency of a Todo
  that others wait for.
- **FR-028**: Cancelled Todos MUST have their future work blocks removed at the next run, or
  straight away when closed from the calendar. A done Todo's MUST stay at their date and time,
  shown as done, and hold no time: other work may be planned there (plan call C102).
- **FR-029**: Placement MUST be in whole 5-minute steps.
- **FR-029a**: The operator MUST be able to override a single day's hours without editing
  a schedule ("start later today", "stop early today", "block 13:00 to 15:00", "no tasks
  today"). The override applies to that date only, triggers a run as time off does, and
  can be reset in one step.
- **FR-030**: Every run MUST leave an at-risk list: Todos that missed a deadline or will miss
  it, Todos not placed and why, Todos needing an estimate, and conflicts (overlapping pins,
  external events over pins). The list is visible on the calendar and readable by tools.
- **FR-031**: Work blocks in the past are never moved, except that a block the placer or a
  scheduler run placed that ended with none of it marked done gives way once its work is planned
  elsewhere: placed again, it is let go in the same change (one move, not an add beside it), and
  where blocks that have not ended already hold all the work left, the next placement lets it go,
  unless progress was recorded on the Todo itself, as the block may be where that work was done.
  So a Todo does not keep a block for every time its work slid by. With no room to place the work
  again it stays, as does one somebody put back, by an undo, when it was already over. A past
  block not marked done does not count as progress (story 5).
- **FR-032**: Deadline warnings. After every placement, and as time passes, each Todo with a
  deadline MUST get a deadline state, computed by the placer: **on track**; **at risk**, when
  its last block ends less than a configurable margin before the deadline (default: 1 working
  day for soft deadlines, 2 for hard); **will miss**, when the plan ends after the deadline or
  some of the work could not be placed; or **missed**. A repeating Todo's occurrence has no
  margin when it would reach back to the start of its own period, as a daily one's always would
  (plan call C42). The state MUST show on the Todo, on its
  blocks and deadline on the calendar, and in the at-risk list (FR-030), and be readable by
  tools.
- **FR-033**: When a Todo enters at risk or will miss, its owner MUST be told once per change
  of state: in the app, and for the operator also through the operator's connector (other
  users' connectors are a later change; plan call C12). A skippable occurrence of a repeating Todo
  is not sent to the connector: it shows in the app only, being skipped when its successor is due
  (FR-045). That holds while the repeat is paused; one left open after the repeat is deleted is sent,
  since nothing skips it. The warning
  names the Todo, the deadline, the shortfall in minutes, and the quickest fixes the placer can
  check: move the deadline, raise the priority, allow work outside the schedule (make the
  deadline hard), shorten the estimate, or free a named block. Choosing a fix applies it and
  re-runs the placer. Warnings do not wait for a scheduler session. A warning MUST also show,
  on the Todo, why it is at risk: the free minutes before the deadline against the work left,
  and what took the time.
- **FR-034**: Whenever a run or the placer moves or removes blocks the user can see, the
  user MUST be able to see what changed: a list of moved, added and removed blocks since they
  last looked, each with its reason.
- **FR-035**: Each day on the calendar MUST show its load: planned work against the free time
  in its schedules. Near capacity (default 85 %) it is marked; over capacity it is marked
  differently and offers to move the lowest-priority movable work to later days.
- **FR-036**: The user MUST be able to "re-plan from now" in one step: every unfinished,
  unpinned block before now is released and its remaining work placed again from now on. A
  past block marked done is kept.
- **FR-037**: A user MAY turn on notifications when a work block or fixed time starts, with a
  lead time of their choice (default 5 minutes), and MAY turn on a daily "today's plan"
  summary at the start of their working day. Both are off by default and go in the app and,
  for the operator, through the operator's connector. In the mobile shell the phone shows them itself
  with the app in the background, set ahead from the calendar the app last read, with no push service
  (calls C48 and C77).
- **FR-038**: A Todo MAY carry a daily cap: at most N minutes of it per day. The placer
  spreads its work across days within the cap.
- **FR-039**: Every work block MUST be able to say, on demand, why it is where it is: the rule
  or choice that placed it, and which run or person placed it.

**Repeating Todos**

- **FR-040**: The operator MUST be able to create a repeating series with: title and the
  usual Todo fields; a rule (daily, weekly on chosen days, monthly on a day, every N
  days/weeks/months); an optional fixed time of day; an estimate; and a kind, must-do or
  skippable.
- **FR-041**: Each occurrence MUST be a Todo of its own, linked to its series, created no
  later than when its period starts (by default, a configurable lead time before).
- **FR-042**: An occurrence without a fixed time is auto-scheduled within its period and due
  at the end of it (by default, the next occurrence's start).
- **FR-043**: Must-do: an occurrence not done by its deadline stays open and overdue. Open
  occurrences of one series are shown stacked with a count and are placed oldest first,
  ahead of other work of the same priority.
- **FR-044**: Must-do: a series has a stack limit (default 5). Beyond it, no further
  occurrences are placed and the series is on the at-risk list. Nothing is closed
  automatically.
- **FR-045**: Skippable: when an occurrence's successor becomes due, the earlier one, if
  still open, is closed as skipped. It stays visible, faded, on its day, and is never
  counted as done.
- **FR-046**: Any occurrence MAY be skipped by hand. A must-do occurrence skipped by hand is
  recorded as skipped by that person.
- **FR-047**: Editing a series changes only occurrences not yet created. Occurrences already
  created can be edited one at a time like any Todo.
- **FR-048**: A series MAY have an end date, and MAY be paused and resumed. A paused series
  creates no occurrences; open occurrences stay as they are.

**The scheduler**

- **FR-050**: There MUST be no scheduling model built into the gateway. Placement has two
  steps (Q4). The **placer** is deterministic gateway code: it proposes a placement under
  FR-021 to FR-031, and it runs on every relevant change without starting a session, so time
  off clears and warnings update at once. A **scheduler run** is an ordinary session that
  follows a shipped skill and reads the user's config file: it adjusts the placer's proposal
  (guessed estimates, ordering, the config's prose rules) and submits the result. The
  gateway validates it (FR-056) and applies it.
- **FR-051**: Each user MUST have a config file, kept in the instance home and editable from
  the web app (members cannot reach the instance's files). It MUST be re-read at the start of
  every run, and MUST never be overwritten by an upgrade. It holds settings (employee, none
  by default; engine; model; effort; default estimate; default minimum chunk; buffer; freeze
  window; horizon; stack limit; run limits) and free-text rules.
- **FR-052**: A built-in cron job MUST trigger runs about hourly, for each user whose
  calendar is turned on, one run per user. It is shipped disabled until the first user turns
  a calendar on, and its schedule is editable like any cron job. Each user turns their own
  calendar on.
- **FR-053**: Before starting a session, the trigger MUST check deterministically whether
  anything relevant has changed since the last applied run: Todo scheduling fields, Todo
  status, busy time, external calendar, time passing a block's start, or the config file. If
  nothing has, no session starts and the skip is recorded.
- **FR-054**: Board hooks MUST be able to fire on calendar events: time off added or removed,
  a busy block changed, a Todo's scheduling fields changed, a work block pinned or moved, a
  sync bringing external changes, and the at-risk list changing. The shipped configuration
  MUST trigger a scheduler run on time off and on busy-block changes.
- **FR-055**: Only one run applies changes at a time. Triggers that arrive during a run are
  folded into one follow-up run.
- **FR-056**: A run MUST apply its result as one change set, checked against the calendar's
  current state. Changes that break FR-021 to FR-026, or that conflict with a manual edit
  made since the run started, are rejected one by one and reported. The rest apply.
- **FR-057**: Every run MUST be recorded: trigger; start and end; who ran it, on what engine
  and model, at what cost; what it placed, moved and removed; what it could not place and
  why; and what it decided against when that was a choice. The operator MUST be able to undo
  the last applied run in one step.
- **FR-058**: Runs MUST be bounded, by limits the operator sets: a maximum number of runs
  per user per day (default 30), a monthly cost per user (default 10 USD), a number of runs
  at once across the instance (default 2), and a list of the engines, models and agents
  users may choose for their runs; and by the operator's existing spending controls. Above a
  limit, triggers are recorded and skipped until it resets, and the operator is told once a
  day per user.
- **FR-059**: The scheduler MUST be able to run with no external calendar connected, using
  only Hundredfold's own busy time.

**External calendar**

- **FR-060**: Each user MUST be able to connect their own Google account from the web app,
  without the install needing a public address. The operator sets up the instance's Google
  OAuth client once; each user then only consents. The operator's setup MUST be possible in
  about 15 minutes from written instructions.
- **FR-061**: Hundredfold MUST write work blocks, fixed-time Todos and deadlines to a
  dedicated calendar in the connected account. It MUST NOT write to any other calendar,
  except to change an event the user linked to a Todo (FR-064).
- **FR-062**: Written events MUST be private and carry a Hundredfold marker. Work blocks and
  fixed times are busy; deadlines are free. The operator MAY choose to hide Todo titles, in
  which case events read "Busy (Hundredfold)".
- **FR-063**: The user MUST choose which of their calendars are read. Their events (title,
  time, free or busy, whether the user may edit it) are read incrementally at least before
  every placement that a sync could affect and at the sync interval (default 2 minutes).
  Descriptions and attendee lists are read only when an event is turned into a Todo.
- **FR-064**: Sync MUST be two-way (Q5, option C):
  - **Hundredfold's own events.** A work block moved in Google is pinned at its new time; one
    deleted there is placed again by the next run. A fixed-time Todo's event moved or renamed
    in Google changes the Todo's fixed time or title; deleted there, the fixed time is
    cleared and the Todo flagged.
  - **Events becoming Todos.** The user MAY turn any read event into a Todo, from the
    calendar or through a tool, and MAY name calendars or a title tag whose events become
    Todos automatically. The Todo is linked to the event and takes its title and time as a
    fixed time. Changes to either side follow to the other at the next sync, where the user
    may edit the event: they organise it, nobody else is invited, and it is on a calendar
    they own. Otherwise the Todo's time is read-only and follows Google, so Hundredfold
    never reschedules other people's meetings.
  - **Conflicts.** When both sides changed since the last sync, the later change wins, and
    the other is recorded in the Todo's history with undo.
  - **Never.** Hundredfold MUST NOT create, delete or invite people to events outside its own
    calendar, or change anything but title and time of a linked event.
- **FR-065**: Disconnecting MUST offer to delete the dedicated calendar and everything
  Hundredfold wrote to it. Closing or deleting a Todo MUST remove its events from Google at
  the next sync, and Hundredfold MUST never write an event without its marker.
- **FR-066**: Microsoft 365/Outlook and CalDAV (iCloud, Fastmail, Nextcloud) MUST be
  possible to add later without changing how the calendar or the scheduler works. They are
  not in the first release.
- **FR-067**: Credentials for the external calendar MUST be stored as secrets: never shown
  back in full, never in the config file's readable settings, and never given to a session.
- **FR-068**: The plan MUST name the smallest set of Google scopes that meets FR-061 to
  FR-064, and confirm that none is on Google's restricted list. The research found the
  calendar scopes sensitive, not restricted: an instance's own OAuth client in production
  mode works after a one-time "unverified app" warning per user, for up to 100 users per
  client. Testing mode is not usable, as its grants expire after 7 days.
- **FR-069**: The user MUST be able to mark one external event, or one whole calendar, as
  "ignore for scheduling" without deleting it; its time is then free for work.

**Boards, privacy and agent access**

- **FR-070**: Todos on a personal board MUST never be dispatched to an agent, by any route
  (board walk, auto-start, Dispatch, delegation, hooks). They are placed only on their
  owner's calendar. Todos on other private boards dispatch as today, but only to agents
  that are members of the board. *(Proposed, call C83: a personal board's Todos also dispatch, to the
  agents of that personal department only. The board walk and auto-start still never start one.)*
- **FR-071**: Agents MUST be able to do the following through Hundredfold MCP tools: read
  the calendar for a time range; add, change and remove busy blocks; mark and unmark time
  off; set and clear a Todo's fixed time, estimate, progress, minimum chunk, "no chunks",
  schedule, hard/soft deadline and auto-scheduled flag; pin and unpin a block; skip an
  occurrence; and trigger a scheduler run.
- **FR-072**: Every calendar change MUST record who made it (a user, an agent or
  session, the placer, or a scheduler run) and an optional reason. Changes made by anyone
  other than the calendar's owner MUST appear in the owner's "recent changes" list with
  undo, except that changes to a repeating Todo and skips of its Todos are listed without
  undo and say how to put them right by hand. After a skip that is to open the skipped
  Todo again, which the calendar's owner MUST be able to do (plan call C40). A Todo made
  from an external event is also listed without undo (plan call C46).
- **FR-073**: A Todo on a private board MUST be readable only by the board's members: users
  with a role on it, agents that belong to or are granted on it, and the scheduler acting
  for a member, and sessions acting for a member (a session's requester is a member). Everyone
  else sees its calendar time as busy, with no title, and finds nothing of it, or of its board's
  projects (their names, descriptions and existence), in lists, search, trees, feeds, notifications,
  session lists and transcripts, hook payloads and logs, or the details of relations to Todos on
  other boards; every route about one Todo answers "not found". For agent sessions, default lists and searches leave private boards out
  unless the request names the board or one of its Todos; people in the app see the private
  boards they can read as usual. A session dispatched on a Todo acts for its human assignee
  on that Todo's board only. Moving a Todo off a private board to one
  with other readers, by a board move or a reparent, needs the private board's owner and a
  confirmation. An external event's title is readable only by its owner and the agents
  the owner grants on their personal board. A department-scoped agent sees nothing it
  cannot already see today, apart from busy/free time. *(Proposed, calls C78, C82 and C86: an owner
  account other than the operator's is a person like any other here; a personal agent reads as its
  person; a run on any calendar is read by its person alone.)*
- **FR-074**: The calendar tools MUST fit the MCP tool budget. The plan MUST choose the
  lowest rung of the constitution's Footprint Ladder that meets FR-071 (extending
  existing tools, a skill, or a gated toolset), with token arithmetic if it adds core tools.
- **FR-075**: Every user MUST have exactly one personal board, created when first needed,
  listed apart from the other boards wherever boards are listed or switched. It is always
  private, cannot be deleted, archived or made not private, and takes no invites. *(Proposed, call
  C81: it may have agents of its own. Agents of other departments are no longer added to it.)*
- **FR-076**: A board's owner MUST be able to mark it private or not. Marking a board not
  private MUST ask for confirmation, because it shows its Todos to everyone who can read
  boards. Users MUST be able to create boards of their own for work they share with chosen people; a board a user
  creates is private by default, with the user as its owner.
- **FR-077**: Every session the gateway gives private-board content (dispatched or delegated
  to it, started by a hook, or read through a tool) MUST be told so in its instructions: the
  board is private; its content must not be written to shared notes or memory, to other
  boards, or into messages to anyone who is not a member. Tool results carrying private
  content MUST be marked private.
- **FR-078**: Beyond instructions, the gateway MUST enforce what it can. A session that has
  received private-board content is marked for the rest of its life, and the gateway
  refuses, with an error that says why, that session's: writes to shared notes; new Todos or
  comments on boards with readers who are not members of the private board; and delegation,
  spawning or messages to agents or sessions that are not members. A delegation or spawn
  whose new session acts for the same member, and replies to the requester, are allowed.
  The session's own transcript becomes readable only by the board's members. Each refusal is
  recorded.
  *(Amended by plan.md C34: for a remote MCP connector's session the write refusals last 60
  minutes from its last private read; who may read it never lapses. Amended by plan.md C38: a
  scheduler run's session on a member's calendar is read by that member alone, marked or not.
  Amended by plan.md C49: a Todo's scheduling fields may be changed on any board the session
  may otherwise write to, without a reason. Amended by plan.md C54: so may its due and start
  dates, alone in the edit, with nothing beside them but the version. Proposed, calls C84 and C85:
  what a personal agent has read of its own person's board and calendar does not hold back its
  messages, delegations and Todos.)*
- **FR-079**: What the gateway cannot enforce MUST be stated in the product's documentation:
  an engine's own local memory and files a session writes on the host are bound by
  instructions only. Separate memory stores (private, per department) are a separate piece
  of work and are not part of this spec.

**One operator** *(agreed, not built; design in personal-department.md, sections 1 and 2)*

- **FR-080**: Once an account is confirmed as the operator's, every other owner account MUST find
  nothing of what is personal to the operator, nor the operator of theirs: personal board, calendar,
  Google events, scheduler runs, personal agents' chats, and private boards they hold no role on.
  A chat they can't read MUST answer them as one that doesn't exist, on every route that acts on a
  session and wherever a request or a comment names one; only a scheduler run may still be stopped.
  Apart from that, what an owner may do with the company MUST not change. (C78)
- **FR-081**: The choice MUST say, before it is confirmed, what closes and to whom, and what it can't
  stop. Nothing may close before it is confirmed. It MUST be recorded with who made it. An owner may
  first choose only their own account; once confirmed, only that account or the gateway's own token may
  change or unset it, and no other owner may demote, disable, delete or reset the password of that
  account. If it stops being an active owner, personal things MUST stay closed until the gateway's own
  token chooses again. A browser or connector with no account MUST NOT stand for the operator once the
  choice is confirmed; each one MUST be listed before that, with how to keep it. One documented command
  on the host MUST let the chosen account back in. (C79)
- **FR-082**: What was typed on the operator's account's other calendar MUST move only when its owner
  asks, after a preview, by the rule for each table in section 2. Its words MUST arrive as private
  words. No `calendar_runs` row may change owner. (C80)

**Personal departments** *(agreed, not built; section 3)*

- **FR-083**: A person's personal board MAY have agents of its own. Such an agent MUST read what
  that person may read and nothing more, whoever started its session, judged on each request. It MUST
  write with an agent's authority, never the person's. An agent's file MUST NOT be enough to make
  it one, and the person MUST be shown when it was changed outside the app. (C81, C82)
- **FR-084**: The person, another of their personal agents, a repeating Todo and a board hook MAY start
  a personal agent on a Todo of the personal board. No other agent may be given one by any
  route. Assigning a Todo of another board to a personal agent MUST not move it. (C83)
- **FR-085**: Reading its own person's board and calendar MUST not stop a personal agent from
  messaging, delegating, commenting or making Todos, and MUST not mark who receives it, the person's own
  chats with other agents included. Shared notes,
  files, skills, connectors and configuration stay refused, and so does moving a Todo off the
  personal board. What it read on another private board is held to FR-078 in full. (C84)
- **FR-086**: A personal agent's chats MUST be readable only by its person and that department,
  from their first moment. Nobody but its person may start, message, assign, tag or answer it, and no
  session with anybody else behind it: who started, dispatched or woke it, or wrote in it. (C85)
- **FR-087**: The documentation MUST say that how much a personal agent tells others is bound by
  its instructions only, and that what another owner wrote in a cron job, a hook, a Todo or a shared
  note can ask it once somebody else starts that. (C84, C85)

**The scheduler, cost and who adds them** *(agreed, not built; section 4)*

- **FR-088**: Turning a calendar on MUST, where its person may have personal agents (FR-091), make a
  planner in the personal department and name it in the calendar file. A calendar already on MUST be offered one, and its file MUST NOT be changed unasked. (C86)
- **FR-089**: A scheduler run on any calendar MUST be readable only by that calendar's person. (C86)
- **FR-090**: The month's cost shown for a person MUST hold their runs and their personal agents'
  chats, each counted once. (C87)
- **FR-091**: The person MUST be able to add, change and remove their personal agents in the app. A
  session MUST NOT. A board member may once an owner has allowed it for them (FR-099). (C88)

**Recurring work** *(built; section 5)*

- **FR-092**: A repeating Todo MAY start its agent on each Todo it makes, at its set time or as its
  day begins. Such a Todo MUST take no time on the person's calendar. On a board member's calendar it MUST
  start no agent but their own, judged each time. (C89)
- **FR-093**: A cron job MAY be set to keep no Todo for its runs. The default stays to keep one. A cron
  job MUST NOT run as a personal agent. (C90)
- **FR-094**: The Cron page MUST also list the repeating Todos that start an agent and that the
  viewer may read. (C90)

**Board members' agents** *(proposed; section 6)*

- **FR-095**: A session made for a personal agent whose person is not an active owner account, or for
  a scheduler run on a board member's calendar, MUST be held for good: no shell, no files, no browser and
  no tool but those the gateway lists for it. A session that was not held MUST NOT run for, or open to, a
  board member, and a held one MUST NOT run for an owner. (C91)
- **FR-096**: The hold MUST be checked on every turn, before anything can run, and on each new version of
  an engine, by what the engine was given and did and not by what the model says. A turn that can't be held MUST NOT run: another engine, a
  remote host, a version not yet checked. It MUST NOT move to another engine. (C92)
- **FR-097**: What a held session may do MUST be a list of what is allowed, held by the gateway as well
  as by what is offered: what its person may read, and no more than they may write by hand, less what is the person's to
  decide. What it writes MUST be recorded as the agent's, for its person. No tool on it may take a
  path. (C93)
- **FR-098**: Nothing a board member or their agent does MAY start a turn that isn't held, or hand
  their words to one: a message, a delegation, an assignment, a mention, a hook, a repeating Todo. Two
  things stay as they are: a company agent may read a Todo or comment of theirs, and a board's owner may
  answer, themself, a question a company agent asked. On their personal board a member MAY assign and
  start their own agents, and go on editing while every agent in the tree is held. (C94)
- **FR-099**: A board member MUST have no agents until an owner allows it for them, with a monthly
  limit set then. The limit MUST count their chats, their Todos' work and their scheduler runs, by when
  each turn ran, and MUST stop all three. Only an owner may raise it. Turning a member off MUST NOT lift it. (C96)
- **FR-100**: A member MAY read, start, write in, stop and archive chats with their own held agents and
  no others. Owners MUST see how many there are, what they cost and whether one runs, MUST be able to
  stop them and turn them off, and MUST NOT be shown what is said. The member MUST be told that it is
  stored on the company's machine. (C95, C97)

### Key Entities

- **Todo (extended)**: gains an estimate (minutes, confirmed or suggested), progress (minutes
  done), an auto-scheduled flag, a minimum chunk or "no chunks", a named schedule, a deadline
  kind (hard or soft), an optional fixed time, and an optional link to a repeating series.
  The existing start date, deadline, priority, assignee and status keep their meanings.
- **Board (extended)**: gains a private flag and, for a personal board, the user it
  belongs to.
- **Private-content mark**: on a session, the private boards whose content it has received,
  and when. Used by FR-078.
- **Work block**: a stretch of time for one Todo. Has a start, an end, a source (scheduler,
  person or fixed time), a pinned flag, an owner (a user), a done
  flag, and an external event reference once synced.
- **Busy block**: a stretch of time with no Todo work. Has a title, an optional repeat rule,
  and an owner. A whole-day busy block is time off.
- **Named schedule**: a name, a weekly pattern of hour ranges, and a time zone. One is the
  default.
- **Repeating series**: a template of Todo fields, a repeat rule, an optional fixed time of
  day, a kind (must-do or skippable), a stack limit, a lead time, and its occurrences.
- **Scheduler run**: a trigger, a timing, an actor (agent or none, engine, model), a cost,
  a change set (placed, moved, removed, rejected and why), an at-risk list, and an undo
  state.
- **Calendar change**: a record of one change to anything above: who made it, when, from
  where, the reason, and the before and after.
- **Calendar connection**: a provider, an account, stored credentials, the dedicated calendar,
  the calendars chosen as busy, sync state, the last successful sync, and the last error.
- **External event**: an event read from a chosen calendar: its title, start, end, free or
  busy, whether the user may edit it, buffers if overridden, and the Todo it is linked to, if
  any. Only its owner sees its title; others see busy time.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: The operator can plan a normal week entirely in Hundredfold. On a set of 20
  auto-scheduled personal Todos and a week of real meetings, every placement obeys FR-021 to
  FR-026, as checked by a script on the record of the run.
- **SC-002**: A day marked as time off is clear of movable work blocks within 1 minute, and
  re-planned by the next run within 10 minutes when a run is not already in progress.
- **SC-003**: A change made in Hundredfold appears in Google within one sync interval
  (default 2 minutes). A meeting added in Google is avoided after the next sync and run.
- **SC-004**: An hour with no relevant change starts no session, so a quiet day costs no
  model usage for the hourly trigger.
- **SC-005**: Every block the scheduler placed or moved can be traced to the run that did it
  and the reason, from the web app, in under 3 clicks.
- **SC-006**: On a phone, the operator can see today's plan and the day's deadlines, and
  mark a block done, without horizontal scrolling and in under 3 taps from the app's home.
- **SC-007**: A pinned block or fixed time is never moved by a scheduler run. A red test
  drives a run that tries to move one and shows the change rejected.
- **SC-008**: Connecting Google takes a new operator 15 minutes or less from written
  instructions, with no public address, domain or payment.
- **SC-009**: No Todo on a personal board is ever dispatched to an agent. A red
  test tries every dispatch route. *(Proposed, call C83: to an agent who is not of that personal
  department.)*
- **SC-010**: A user or agent that is not a member of a private board finds none of its
  content through any list, search, feed, hook or relation. A session that has read a
  private Todo is refused a shared-note write and a delegation to a non-member. Red tests
  cover each route.
- **SC-011** *(proposed)*: With two owner accounts and one confirmed, a test that asks for every personal
  thing of the one as the other, by every list, search, feed, socket, tool and route that is sorted by
  board, finds none. Not covered, and named in the documentation: the files the app serves, notes, logs,
  a terminal, and the host itself.
- **SC-012** *(proposed)*: A personal agent that has read its person's calendar delegates, messages
  and comments, and the colleague's session can still write on its own board. The same agent is
  refused a shared note.

## Clarifications

### Session 2026-12-13 (answered)

Five questions were put to the operator with options and a recommendation. Answers are
recorded as `- Q: … → A: …` and applied to the sections they change.

- Q: Which stories ship in the first release? → A: Option B. Stories 1 to 9, repeating Todos
  (story 7) included. Story 10 stays a later phase. The build is split into smaller jobs.
- Q: Where do personal Todos live, and who can read them? → A: Every user gets their own
  personal board, clearly distinct from the shared boards. Personal Todos can be grouped into
  projects, and a project can be marked personal, which sets its visibility: personal is
  private, otherwise shared.
- Q: What happens to an auto-scheduled Todo with no estimate? → A: Option A. The scheduler
  guesses one and marks it suggested ("~45m"); if it cannot, a configurable default of 30
  minutes applies (FR-013).
- Q: Who decides where blocks go? → A: Option A. A script (the placer) chooses and suggests a
  good placement; an agent can then adjust it; the gateway validates the adjustments
  (FR-050, FR-056).
- Q: How far does Google sync go? → A: Option C if possible, else B. C is specified: full
  two-way sync, where Google events can also become Todos (FR-064). It is practical: it
  needs only sensitive scopes, which an instance's own OAuth client may use (FR-068), and
  polling works without a public address. No fallback to B was needed.

### Follow-up 2026-12-13 (raised by the Q2 answer)

- Q: Does every user get a calendar of their own in the first release, or only the
  operator? → A: Option A. Every user gets their own calendar, scheduler runs and Google
  connection (FR-011, FR-051, FR-052, FR-060).
- Q: Who can read a shared project, and can projects exist on shared boards? → A: A board
  is a project; there is no separate project layer inside boards, which replaces the
  projects in the Q2 answer. Any board can be marked private. Agents working with a private
  board are told so in their instructions and, above all, must not write its content to
  shared memory; the gateway enforces what it can beyond that (FR-073, FR-075 to FR-079).
  Splitting memory into separate stores is tracked separately. *(Superseded on 2026-12-14: the operator
  asked for projects inside departments (spec 018). Any board can still be private; a project cannot be,
  on its own.)*

### Operator requests 2026-12-13

- Deadline-at-risk warnings: added as FR-032 and FR-033.
- Buffer time, around meetings among others: FR-025 extended.

### Hero UI baseline (operator, 2026-12-14)

The Hero design is on `main`, so the earlier "Hero favoured, not hard-wired" no longer
applies. FR-007 is rewritten and FR-007a added: Hero tokens and shared primitives only,
every destination a tab, no raw colours or `.glass-*` classes, state shown with text as
well as colour, desktop 1440×900 and phone 390×844, light and dark, zero AA contrast
failures, no clipping.

### Re-check before the build (2026-12-14)

The clarify and analyze passes were run again against `main` at `0de6e984f`, after the Hero
UI merge and 130 further commits. The coverage scan found no ambiguity that needs the
operator: every category is clear or covered by a recorded call. The analysis found two
requirements with no task (redaction of another owner's calendar, and risk R-e's backup
option) and the build order needed splitting for parallel work; plan calls C20 to C24 and
the regenerated tasks.md cover them. Drifted `path:line` references were re-pinned. The
operator's security sign-off on tokens in backups (plan R-e) is still open and is asked for
when the Google sync stream passes review.

### Operator decisions 2026-12-15 (after the release)

- One calendar for each person, with no overlay to read. Shared and personal Todos are placed on it
  together, since one person does one thing at a time.
- A personal department with several agents of its own, not agents lent to the board.
- They see every Todo the person sees, and no more: they act as the person, not as an all-seeing
  admin.
- Communication is free, in and out.
- The scheduler is one of those agents, and its runs are the person's to read.
- Cron and repeating Todos: an open design call, answered by C89 and C90.

### Operator decisions 2026-12-16 (the personal department)

- Other owner accounts stop seeing what is personal to the operator.
- Only instructions limit what a personal agent tells the others.
- It is not as free with private boards shared with other people.
- Board members have agents of their own in the first version, each in a department of their own.
- A cron job has a switch for whether it keeps a Todo.

### Research on what users love and request (folded in 2026-12-13)

A further research pass gathered what users of these products love, request and complain
about, scheduling side only. Folded in as my calls (reversible): FR-008 (phone actions),
FR-009 (sync status), FR-033 extended (why at risk), FR-034 (what moved), FR-035 (day load),
FR-036 (re-plan from now), FR-037 (block-start notifications and daily plan, off by default),
FR-038 (daily cap per Todo), FR-039 (why a block is here), FR-048 (series end date and
pause), FR-065 extended (no stray events) and FR-069 (ignore an event). Left out: tracking
actual time against planned time (A10) and habit windows (repeating series cover the need).

## Assumptions

Chosen where the requirements were silent. Each is a default the operator can overturn at
the gate.

- **A1.** Every user has a personal board (Q2) and a calendar (Q6). Agents get no
  calendars of their own (story 10).
- **A2.** Times display in each user's time zone setting. The scheduler plans ahead over a
  14-day horizon by default (configurable).
- **A3.** The default minimum chunk is 30 minutes; buffers 0 before and 10 after meetings, 0
  between work blocks, breaks off; the freeze window 60 minutes; the deadline-warning margin
  1 working day (soft) and 2 (hard); and the must-do stack limit 5.
- **A4.** Any agent may change the operator's calendar (the operator's requirement). With
  calendars for every user (Q6), an agent may change another user's calendar when acting
  on that user's request (the session's requester is that user), or when that user grants it
  on their personal board. The safeguards are the audit record,
  the recent-changes list with undo, and pins that no scheduler run can move.
- **A5.** The scheduler session decides judgement calls: guessing estimates (Q3),
  ordering within the rules, applying the config's prose rules, and explaining the run. The
  placer and the gateway's validation decide every hard rule (Q4).
- **A6.** Deadlines sync as free events, so they never block other people's bookings.
- **A7.** Priority keeps its existing four levels. Motion's "ASAP" is not added; the highest
  priority plays that part.
- **A8.** Recurrence covers daily, weekly on chosen days, monthly on a day, and every N
  days/weeks/months. Rules such as "last weekday of the month" come later.
- **A9.** Existing Todos are untouched by the feature until someone gives them an estimate,
  a fixed time or auto-scheduling.
- **A10.** No feature in this spec books meetings for other people, takes meeting notes, or
  tracks actual time against planned time. These were seen in comparable products and left
  out.
- **A11.** Dependencies between Todos do not affect placement in the first release. A Todo
  waiting on another can be held back with its start date. Motion places a blocker before
  the work it blocks; that can follow later if Todo relations are used for it.
  It has followed: [024-calendar-order](../024-calendar-order/spec.md) places a blocked Todo
  after its blocker, and adds "Comes after" and "Must come after".

## Out of Scope (first release)

- Scheduling agents' work and dispatching at a block's start (story 10).
- Microsoft 365/Outlook and CalDAV providers (FR-066).
- An ICS feed. Google and Outlook fetch feeds from their own servers, which cannot reach an
  install on a private network.
- Push notifications from Google. They need a public HTTPS endpoint; polling is used
  instead.
- Booking links, meeting notes, travel time computed from locations, and team calendars.
- Separate memory stores for private boards (FR-079).
