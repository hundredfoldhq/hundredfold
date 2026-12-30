# Feature Specification: Order Between Todos on the Calendar

**Feature Branch**: `spec/calendar-order`

**Created**: 2026-12-30

**Status**: Draft, waiting on five answers (see [Clarifications](#clarifications)). No plan yet.

**Input**: Some Todos depend on the order they are done in, repeating Todos included. The calendar and the automatic
scheduler should support that in general, not for one pair only. Example: a repeating lunchtime walk is always placed
after the repeating morning walk. There are two separate settings, "Comes after" and "Must come after", and the existing
"Blocked by" link is respected when time is placed.

## Terms

- **Earlier one / later one**: the two ends of an order. Each is a Todo or a repeating Todo.
- **Comes after**: order only. If the earlier one is skipped or cancelled, the later one still goes ahead.
- **Must come after**: the later one does not happen unless the earlier one gets done.
- **Blocked by**: the link that exists today between two Todos. Not the `Blocked` column on the board, which this feature
  does not touch.
- **Pair**: one day's Todo from the earlier repeat and the one from the later repeat that it is matched with.
- **Planned time**: a Todo's work blocks on the calendar, or its fixed time.
- **Placed by hand**: a block a person dragged, pinned or gave a time to.

## What exists today

Checked on `main` at `0cdb959f6`. **Nothing that places time reads a link between Todos.** Two throwaway tests against the
real routes agree: with A blocking B, B was planned at 09:00 and A at 10:00, and **Re-plan from now** left them there; with
two daily repeats aimed at 09:00 and 12:00 and a busy morning, the 12:00 one was placed at 12:10 and the 09:00 one after it,
at 12:40.

| `path:line` | What it does | Meaning for this feature |
| --- | --- | --- |
| `packages/hundredfold/src/calendar/snapshot.ts:69` | Reads everything the placer is told about a Todo; no links | The placer cannot know of an order |
| `packages/hundredfold/src/calendar/placer/types.ts:92` | The placer's Todo has a start date, a fixed time and a preferred time, and nothing about another Todo | Has to carry the order |
| `packages/hundredfold/src/calendar/placer/order.ts:85` | Work gets time by hard deadline at risk, then deadline, priority and age | The later one is placed first whenever it is due sooner |
| `packages/hundredfold/src/calendar/placer/pass.ts:629` | Work slides up into time that has been freed | Could slide a later one ahead of its earlier one |
| `packages/hundredfold/src/calendar/preview-plan.ts:111` | Plans the coming days of a repeat before their Todos exist | Coming days have to keep the order too |
| `packages/hundredfold/src/calendar/runs/validate.ts:233` | Checks a scheduler run's changes against the placer's rules | Has to refuse a change that breaks an order |
| `packages/hundredfold/src/calendar/series.ts:440`, `:455` | Skips a repeat's Todo when the next is due, or by hand; the Todo is closed as cancelled | Where a pair's later one would be dropped |
| `packages/hundredfold/src/work-items/relations.ts:93` | `blocks` links cannot form a loop | The same is needed across all three kinds of order |
| `packages/hundredfold/src/work-items/relations.ts:224` | A Todo stops reading as blocked once its blocker is done **or cancelled** | See Question 4 |
| `packages/hundredfold/src/work-items/dependency-release.ts:21` | A Todo waiting in the `Blocked` column is released only when its blockers are **done**; a cancelled one leaves it for a person | See Question 4 |
| `packages/hundredfold/src/calendar/not-scheduled.ts:18` | The words for why a Todo has no time | Gains "waiting for another Todo" |
| `packages/web/src/routes/todos/task-page/relations.tsx:22` | The Todo page's list of links | Where the two settings are added for a Todo |

Links join Todos only. A repeat is not a Todo: it makes one for each day, so a link set on one day's Todo says nothing about
the next day. An order between repeats has to be kept on the repeats themselves. The calendar's first specification left this
out on purpose (`specs/013-todo-calendar/spec.md`, A11).

## Clarifications

### Session 2026-12-30

Agreed before this specification:

- Q: One setting with a tick box, or two? → A: Two separate settings, "Comes after" and "Must come after", on one-off and
  repeating Todos alike.
- Q: What if the earlier one of a "Must come after" is cancelled? → A: For repeats, only that day's later one is dropped. For
  one-off Todos, the later one is held and the person is asked.
- Q: Does automatic scheduling respect "Blocked by"? → A: Yes. A Todo is placed after the Todo that blocks it.
- Q: Is the `Blocked` column part of this? → A: No.

**Open.** The requirements below are written with the recommended answer, and name the question they rest on, so a
different answer changes only those.

**Question 1: When the order clashes with something else, which one wins?** It decides whether "always after" is true.

| Option | Description |
| --- | --- |
| **A (recommended)** | The order wins over preferred times and deadlines. Fixed times and blocks placed by hand win over the order, and the clash is shown. The earlier one is given time as if it were as urgent as the later one. No minimum or maximum gap for now |
| B | "Must come after" and "Blocked by" as in A, but "Comes after" is only a preference and gives way to deadlines and preferred times |
| C | As A, with an optional minimum gap ("at least 2 hours after") |

Why A: the example says "always", and moving the earlier one up avoids most deadline clashes. A preferred time already
keeps two repeats apart on an ordinary day. A gap can be added later without changing anything else.

**Question 2: What happens when the earlier one's time passes and it was not marked done?** This is the everyday case,
because people forget to tick things off, and the scheduler then plans the earlier one again later in the day.

| Option | Description |
| --- | --- |
| **A (recommended)** | "Must come after" always waits behind the new time. "Comes after" waits too for one-off Todos, but between repeats the earlier one has had its turn: the later one keeps its time |
| B | Both settings always wait behind the new time |
| C | Neither waits: once the earlier one's time has passed, the later one goes ahead |

Why A: with B, an unticked morning Todo would push the lunchtime one back again and again through the day. Under every
option an earlier one done late counts as done, and the later one takes whatever room is left in its day.

**Question 3: How are two repeats matched when they do not repeat on the same days?**

| Option | Description |
| --- | --- |
| **A (recommended)** | Each later one is matched with the most recent earlier one since the last time the later one came round. A later one with no match goes ahead as if there were no order, under both settings |
| B | Only the same day matches. Anything else has no order |
| C | As A, but under "Must come after" a later one with no match does not happen |

Why A: for two daily repeats it is exactly day by day. It also gives the answer people expect elsewhere: weekdays and daily
(weekends are free), Monday and Wednesday (matched within the week), daily and every Thursday (Thursday's one).

**Question 4: On the calendar, does "Blocked by" act exactly like "Must come after"?**

| Option | Description |
| --- | --- |
| **A (recommended)** | Yes. If the blocker is cancelled, the later one is held and the person is asked. If the blocker is open but has no planned time, the later one goes after the blocker's due date, or gets no time and says "waiting for …" when there is none |
| B | It sets the order only. If the blocker is cancelled, the later one goes ahead |

Why A: a Todo in the `Blocked` column already waits for a person when its blocker is cancelled. The two stay separate
settings because "Blocked by" also marks the Todo as blocked on the board, and "Must come after" affects the calendar only.

**Question 5: What happens when somebody drags a block out of order?**

| Option | Description |
| --- | --- |
| **A (recommended)** | It is allowed and stays where it was put. The other one moves to restore the order if it can. If it cannot, both blocks are marked "Out of order" and listed under At risk, with ways to fix it |
| B | It is allowed after a confirmation, and nothing else moves |
| C | It is refused, with the reason |

Why A: today a block placed by hand always wins, and dragging never asks.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - One repeat always follows another (Priority: P1)

A person has a daily "Warm-up" around 08:00 and a daily "Practice" around 12:00. They open "Practice" and set **Comes after:
Warm-up**. From then on, every day's Practice is planned after that day's Warm-up, the days still to come included.

**Why this priority**: It is the request, and nothing in the product can do it today. A start date can hold back a one-off
Todo, but not each day of a repeat.

**Independent Test**: Create the two repeats and the order, block out one morning so that Warm-up can only be planned after
12:00, and read every day the calendar plans ahead.

**Acceptance Scenarios**:

1. **Given** the two repeats and the order, **When** the calendar plans, **Then** on every planned day Practice starts at or
   after the end of Warm-up, whether that day's Todos exist yet or are still shown with a dashed edge.
2. **Given** a morning that is taken until 12:00, **When** Warm-up is planned at 12:10, **Then** Practice is planned after it.
3. **Given** Warm-up is skipped on Tuesday, **When** the calendar plans, **Then** Tuesday's Practice goes ahead at its usual
   time.
4. **Given** Warm-up's time has passed and it was not marked done, **When** it is planned again later that day, **Then**
   Practice keeps its time (Question 2).
5. **Given** Warm-up repeats on weekdays and Practice every day, **When** the weekend is planned, **Then** Practice is planned
   as if there were no order (Question 3).

---

### User Story 2 - Blocked work is planned after its blocker (Priority: P1)

A person has "Send the proposal", blocked by "Write the proposal", both scheduled automatically. The calendar plans the
writing first, even though sending is due sooner.

**Why this priority**: The link exists and people already use it. A plan that puts the blocked Todo first is wrong.

**Independent Test**: Link two Todos, schedule the blocked one first with the sooner deadline, and read the plan.

**Acceptance Scenarios**:

1. **Given** the blocked Todo is due sooner, **When** both are planned, **Then** the blocker is planned first, in time for the
   blocked Todo's deadline where there is room.
2. **Given** the blocker's work is split into three blocks, **When** the blocked Todo is planned, **Then** it starts after the
   last of them.
3. **Given** the blocker is marked done early, **When** the plan is updated, **Then** the blocked Todo may move up into the
   freed time.
4. **Given** the blocker has no planned time and no due date, **When** the blocked Todo is planned, **Then** it gets no time and
   says which Todo it is waiting for (Question 4).
5. **Given** the blocker is cancelled, **When** the plan is updated, **Then** the blocked Todo is held and the person is asked
   what to do (Question 4).

---

### User Story 3 - The later one only happens if the earlier one was done (Priority: P2)

A person has a daily "Defrost dinner" and a daily "Cook dinner", and sets **Must come after**. If they skip the first on
Wednesday, Wednesday's second is dropped, and Thursday is unaffected.

**Why this priority**: It is the second of the two settings. It builds on the order in story 1.

**Independent Test**: Set the order on two daily repeats and on two one-off Todos. Skip or cancel the earlier one of each and
read both days and the held Todo.

**Acceptance Scenarios**:

1. **Given** two repeats, **When** Wednesday's earlier one is skipped or cancelled, **Then** Wednesday's later one is skipped
   with the reason "Skipped because … was skipped", and Thursday's pair is as it was.
2. **Given** that skip, **When** the person undoes it or reopens the earlier one, **Then** the later one that was dropped with it
   comes back.
3. **Given** two one-off Todos, **When** the earlier one is cancelled, **Then** the later one stays open, holds no planned time,
   and offers **Go ahead anyway**, **Wait for another Todo** and **Cancel this one too**.
4. **Given** the earlier one is planned again for 15:00, **When** the plan is updated, **Then** the later one moves after it.
5. **Given** the later one is being worked on or is in review, **When** the earlier one is skipped, **Then** the later one is
   left open.

---

### User Story 4 - See why, and see when the order cannot be kept (Priority: P2)

A person looks at a block and sees that it is there because it comes after another Todo. When the order cannot be kept, the
calendar says so rather than hiding it.

**Why this priority**: An unexplained late block reads as a bug.

**Independent Test**: Give two Todos fixed times in the wrong order and drag a third out of order; read the blocks, the Todo
pages and the At risk list.

**Acceptance Scenarios**:

1. **Given** a block placed later because of an order, **When** the person opens it, **Then** its reason names the earlier Todo.
2. **Given** two fixed times in the wrong order, **When** the order is set, **Then** neither moves, the person is told at once,
   and both are listed under **At risk** as out of order.
3. **Given** a block dragged ahead of its earlier one, **When** the earlier one can still be moved in front, **Then** it is moved,
   and nothing is marked (Question 5).
4. **Given** a later one that will miss its deadline because of the order, **When** the warning is shown, **Then** it says so, and
   one of its quick fixes removes the order.

### Edge Cases

- **A loop.** An order that would close a loop is refused, and the message names the Todos in it. "Comes after", "Must come
  after" and "Blocked by" are checked together, and a repeat's own Todos count as the repeat.
- **A chain.** With A, then B, then C, a held B holds C as well. Skipping A's day under "Must come after" drops B's and C's.
- **Several earlier ones.** The later one is placed after all of them. Under "Must come after", one of them being skipped is
  enough to drop or hold it.
- **An overdue earlier one that stays open** ("Must-do"). Monday's later one goes on waiting for Monday's earlier one. It does
  not hold back Tuesday's pair.
- **The earlier repeat is paused, has ended or is deleted.** It has no Todos on those days, so the later one has no match and
  goes ahead. Deleting it removes the order, and the later repeat says so.
- **One end is not scheduled automatically.** Its fixed time or hand-placed blocks still count as its planned time.
- **The earlier one's sprint has not started.** It has no planned time, so the rule for that case applies.
- **The earlier one is on another person's calendar.** Its planned time is not used, as that would tell the reader when the
  other person is busy. The order waits for its due date, or until it is done.
- **The earlier one can no longer be read** (a private board, a removed grant). The order still holds, and the later one says
  "a Todo you can't open" with no name.
- **The later one is about to start.** Breaking an order counts as a clash does today, so a block inside the freeze window may
  still move.
- **No time left that day.** A later one from a repeat gets no time and says why. It is not moved into another day.

## Requirements *(mandatory)*

### Functional Requirements

**Setting an order**

- **FR-001**: A person MUST be able to set **Comes after** and **Must come after** as two separate settings, on a Todo and on a
  repeating Todo, each naming one or more earlier ones.
- **FR-002**: The earlier one MAY be a Todo or a repeat. A repeat that follows a one-off Todo follows it on every day until that
  Todo is closed. A one-off Todo MUST NOT be set to follow a whole repeat; it can follow one day's Todo from it.
- **FR-003**: Both ends MUST show the order, the earlier one as the other's "Comes before".
- **FR-004**: An order that would close a loop, across both settings and "Blocked by", MUST be refused with the loop named.
- **FR-005**: One pair MUST have at most one of the two settings. Setting the other replaces it.
- **FR-006**: Setting an order MUST need the right to edit the later one and to read the earlier one.
- **FR-007**: Agents MUST be able to read, set and remove an order where they can already edit the Todo or the repeat.
- **FR-008**: An order on a repeat MUST take effect at once for its open Todos as well as for the days to come.

**Placing time**

- **FR-010**: Automatic scheduling MUST place all of the later one's work after the end of the earlier one's last planned time,
  for "Comes after", "Must come after" and "Blocked by", in every way work is placed: a new placement, a repair, a re-plan, work
  moving up into freed time, and the coming days of a repeat.
- **FR-011**: The order MUST win over preferred times and over soft and hard deadlines (Question 1).
- **FR-012**: Fixed times and blocks placed by hand MUST NOT be moved by an order. Where the later one is held in place by one,
  the earlier one MUST be placed before it if there is room (Questions 1 and 5).
- **FR-013**: When work competes for time, the earlier one MUST be treated as at least as urgent as the most urgent Todo that
  waits for it, by deadline and by priority (Question 1).
- **FR-014**: A scheduler run's change that breaks an order MUST be refused like any other broken rule, with the reason.
- **FR-015**: An earlier one that is done MUST NOT hold anything back, whenever it was done.
- **FR-016**: When the earlier one is open and has no planned time, a later one under "Must come after" or "Blocked by" MUST be
  placed after the earlier one's due date, or get no time when there is none. Under "Comes after" it MUST be placed as if there
  were no order until the earlier one has a time (Question 4).
- **FR-017**: With no order set and no "Blocked by" link, the plan MUST be exactly what it is today.

**Repeats**

- **FR-020**: Each Todo of a later repeat MUST be matched with the most recent one of the earlier repeat that starts on or before
  its day and after the later repeat's previous day. One with no match MUST be placed as if there were no order (Question 3).
- **FR-021**: Between two repeats under "Comes after", once the earlier one's planned time has ended without being marked done,
  it MUST no longer hold back the later one of that pair. In every other case the later one waits behind the new time
  (Question 2).

**When the earlier one is skipped or cancelled**

- **FR-030**: Under "Comes after", the later one MUST go ahead as if there were no order.
- **FR-031**: Under "Must come after", when the earlier one of a pair is skipped or cancelled, by a person or by the calendar,
  the later one of that pair MUST be skipped with a reason that names it. Other days MUST NOT change. One that is being worked
  on, is in review or has open sub-Todos MUST stay open.
- **FR-032**: Undoing or reopening the earlier one MUST bring back a later one that was skipped only because of it.
- **FR-033**: Under "Must come after" for one-off Todos, and under "Blocked by" (Question 4), a later one whose earlier one was
  cancelled MUST stay open, give up its planned time except blocks placed by hand, and ask the person to go ahead, wait for
  another Todo, or cancel it.
- **FR-034**: An order MUST NOT stop a person from doing the later one or marking it done.

**What people see**

- **FR-040**: A block placed because of an order MUST say so in its reason, naming the earlier one.
- **FR-041**: A Todo with no time because of an order MUST say "waiting for" and name the earlier one.
- **FR-042**: An order that cannot be kept MUST be marked on both blocks as "Out of order", in words and not by colour alone, and
  listed under **At risk** (Question 5).
- **FR-043**: Dragging a block out of order MUST be allowed, and the notice that follows MUST offer **Undo** (Question 5).
- **FR-044**: A deadline at risk because of an order MUST say so, and removing the order MUST be one of its quick fixes.
- **FR-045**: The name and the times of a Todo a person may not read MUST NOT be shown or be possible to work out through an
  order.

### Key Entities

- **Order**: an earlier one, a later one, which of the two settings it is, who set it and when. Either end is a Todo or a repeat.
- **Pair**: worked out from two repeats and never set by hand: one day's earlier Todo and the later Todo matched with it.
- **Held Todo**: a one-off Todo whose earlier one was cancelled, waiting for a person's choice.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Over 14 planned days of two ordered repeats, with meetings added and removed at random, no automatically placed
  later one starts before the end of its earlier one, other than in the case FR-021 allows.
- **SC-002**: A person can set an order between two repeats in under 20 seconds, from the calendar, on a phone or a desktop.
- **SC-003**: Every order that is not kept is listed under At risk, and every Todo left without time by an order names what it
  waits for.
- **SC-004**: A calendar with no orders and no "Blocked by" links is planned identically before and after this feature.
- **SC-005**: Planning a calendar of 200 open Todos with 50 orders takes no more than 1.5 times as long as without them.
- **SC-006**: Skipping one day of an earlier repeat changes nothing on any other day of the later one, other than work moving
  into freed time.

## Assumptions

- **A1.** Orders affect the calendar only. They do not delay or cancel an agent that is started on a Todo, and they do not move a
  Todo between columns.
- **A2.** Existing "Blocked by" links start to count when this ships, so some automatically scheduled Todos will move once. The
  recent-changes list shows them.
- **A3.** The later one starts after all of the earlier one's work, not after its first block.
- **A4.** The usual break and buffer between blocks still applies, and no further gap is added.
- **A5.** Repeats that start an agent take no time on the calendar, so they cannot be either end of an order.
- **A6.** No arrows or lines are drawn between blocks. The reason and the marker are enough for a first version.

## Out of Scope

- The `Blocked` column, and releasing Todos from it.
- Minimum or maximum gaps, unless Question 1 is answered with C.
- "Finish together", "start together" and other kinds of dependency.
- Planning one person's work around the time on another person's calendar.
