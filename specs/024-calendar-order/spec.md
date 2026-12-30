# Feature Specification: Order Between Todos on the Calendar

**Feature Branch**: `spec/calendar-order`

**Created**: 2026-12-30

**Status**: Clarified with the operator on 2026-12-30. Built from [plan.md](plan.md) and [tasks.md](tasks.md).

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
- **Fully planned**: a Todo has work left, and all of it has planned time that has not ended.
- **Missed**: a Todo's planned time has ended, it has work left, and it has no new planned time yet.
- **Set aside**: an order that is kept and shown, but that the calendar no longer follows.
- **Placed by hand**: a block a person dragged, pinned or gave a time to, until they unpin it, which hands it back to the calendar.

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
| `packages/hundredfold/src/work-items/relations.ts:224` | A Todo stops reading as blocked once its blocker is done **or cancelled** | Under this feature a cancelled blocker holds the later one on the calendar |
| `packages/hundredfold/src/work-items/dependency-release.ts:21` | A Todo waiting in the `Blocked` column is released only when its blockers are **done**; a cancelled one leaves it for a person | The calendar follows the same rule |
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

Answered while clarifying:

- Q: When the order clashes with something else, which one wins? → A: The order wins over preferred times and deadlines. Fixed
  times and blocks placed by hand win over the order, and the clash is shown. The earlier one is given time as if it were as
  urgent as the later one. No minimum or maximum gap.
- Q: What does the later one do when the earlier one's time passes and it was not marked done? → A: Under "Must come after" it
  waits behind the new time. Under "Comes after" between repeats it keeps its time, as the earlier one has had its turn. One-off
  Todos wait under both settings. An earlier one done late counts as done.
- Q: How are two repeats matched when they do not repeat on the same days? → A: Each later one is matched with the most recent
  earlier one since the later one's own last turn. One with no match goes ahead as if there were no order, under both settings.
- Q: On the calendar, does "Blocked by" act exactly like "Must come after"? → A: Yes. If the blocker is cancelled, the later one
  is held and the person is asked. If the blocker is open but has no planned time, the later one goes after the blocker's due
  date, or gets no time and says what it is waiting for when there is none. (FR-016 reads this strictly: once the due date has
  passed and the blocker is still open, the later one waits.) They stay separate settings, because "Blocked by"
  also marks the Todo as blocked on the board.
- Q: What happens when somebody drags a block out of order? → A: It is allowed and stays where it was put, with the usual Undo.
  The other one moves to restore the order if it can. If it cannot, both are marked "Out of order" and listed under At risk.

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
   Practice keeps its time.
5. **Given** Warm-up repeats on weekdays and Practice every day, **When** the weekend is planned, **Then** Practice is planned
   as if there were no order.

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
3. **Given** the blocker is marked done early, **When** the plan is updated, **Then** the blocked Todo moves up into the time the
   order had kept from it, as work moves into any freed time.
4. **Given** the blocker has no planned time, and no due date still to come, **When** the blocked Todo is planned, **Then** it gets no time and
   says which Todo it is waiting for.
5. **Given** the blocker's time has passed, it is not done and it has no new time, **When** the plan is updated, **Then** the
   blocked Todo gives up its own time and waits. It is not moved into the time after the missed block.
6. **Given** the blocker is cancelled, **When** the plan is updated, **Then** the blocked Todo is held and the person is asked
   what to do.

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
2. **Given** that skip, **When** the person reopens the earlier one, **Then** the later one that was dropped with it comes back as
   it was.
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
   both are marked, and the order is listed once under **At risk**, naming both.
3. **Given** a block dragged ahead of its earlier one, **When** the earlier one can still be moved in front, **Then** it is moved,
   and nothing is marked.
4. **Given** a later one that will miss its deadline because of the order, **When** the warning is shown, **Then** it says so, and
   one of its quick fixes sets the order aside.

### Edge Cases

- **A loop.** An order that would close a loop is refused, and the message names the Todos in it (FR-004).
- **Todos under one parent.** Two sub-Todos of the same Todo, or two repeats that make their Todos under it, can be ordered like
  any others. That is not a loop. This is one: X comes after P, and a sub-Todo of P comes after X.
- **A chain: A, then B, then C.** Each order is judged by its own setting, and only against the Todo it names. When B is held or
  has no time, C is placed by FR-016 like any Todo whose earlier one has none.
  When A's day is skipped, B's is dropped only if B must come after A, and C's only if C must also come after B. When B is
  skipped and C only comes after it, C does not start to follow A. A person who wants that names both.
- **Several earlier ones.** The later one is placed after all of them, and gets no time while any one of them gives it none. Under "Must come after", one of them being skipped is
  enough to drop or hold it.
- **An overdue earlier one that stays open** ("Must-do"). Under "Must come after", Monday's later one goes on waiting for Monday's
  earlier one. If the later repeat is skippable, Monday's is skipped as usual when Tuesday's is due. Under "Comes after", Monday's
  later one goes ahead (FR-021). Neither holds back Tuesday's pair.
- **The earlier repeat is paused, has ended, is deleted or can make no Todos** (its board is archived, or its calendar is off). It
  has no Todos on those days, so the later one has no match and goes ahead. Once it is deleted the order no longer counts, and the
  later repeat says so until somebody removes it.
- **One end is not scheduled automatically.** Its fixed time or hand-placed blocks still count as its planned time.
- **The earlier one's sprint has not started.** It has no planned time, so FR-016 applies.
- **The earlier one is on another person's calendar.** Its planned time is not used, as that would tell the reader when the
  other person is busy. It counts as having none, so FR-016 applies.
- **The earlier one can no longer be read** (a private board, a removed grant). Neither its times nor its due date are used, as
  the plan would give them away. Under "Must come after" and "Blocked by" the later one gets no time and says "waiting for a Todo
  you can't open". Under "Comes after" it is placed as if there were no order.
- **The later one is about to start.** Breaking an order counts as a clash does today, so a block inside the freeze window may
  still move.
- **No time left that day.** A later one from a repeat gets no time and says why. An order never moves it out of its own period
  while that period is running. Once the period is over, an open one is overdue and is planned as any overdue one is.
- **The earlier repeat will make that day's Todo, but has not yet** (too many of its Todos are open, or the day has not begun where
  its owner is). The Todo counts as open with no planned time, due at the end of its day or period, so FR-016 applies.
- **An earlier day's Todo is made early, because the later one is.** Where the earlier repeat is a must-do, it does not count towards the
  limit on its open Todos until the day it would have been made anyway. It never stands in the way of a nearer day.
- **A repeat with an order is later set to start an agent.** It no longer takes time on the calendar, so its orders are set aside,
  and both ends say so. They count again if it takes time again.
- **A one-off Todo that follows one day's Todo of a repeat.** This is an order between two Todos. If that day's Todo is skipped,
  by a person or by the calendar, FR-030 or FR-033 applies, and not FR-031.

## Requirements *(mandatory)*

### Functional Requirements

**Setting an order**

- **FR-001**: A person MUST be able to set **Comes after** and **Must come after** as two separate settings, on a Todo and on a
  repeating Todo, each naming one or more earlier ones.
- **FR-002**: The earlier one MAY be a Todo or a repeat. A repeat that follows a one-off Todo follows it on every day until that
  Todo is done; if it is cancelled, FR-030 or FR-033 applies. A one-off Todo MUST NOT be set to follow a whole repeat; it can
  follow one day's Todo from it.
- **FR-003**: Both ends MUST show the order, the earlier one as the other's "Comes before".
- **FR-004**: An order that would close a loop MUST be refused with the loop named. "Comes after", "Must come after" and "Blocked
  by" are checked together, and one day's Todo counts as its repeat. Setting B after A closes a loop only when A, or a Todo below
  A, already has to wait for B, directly or through others (FR-019). A "Blocked by" link MUST be refused only where it is refused
  today: one that closes a loop only by this wider check is kept, is set aside, and says so. Where links that exist already make
  a loop between them, the newest is set aside. One set aside for this reason counts again once the loop is gone.
- **FR-005**: One pair MUST have at most one of the two settings. Setting the other replaces it.
- **FR-006**: Setting an order MUST need the right to edit the later one and to read the earlier one. An agent held to one
  department reads only that department's Todos here, and no repeats. A repeat can be read by whoever may use the calendar it is on
  and read its board.
- **FR-007**: Agents MUST be able to read, set and remove an order where they can already edit the Todo or the repeat.
- **FR-008**: An order on a repeat MUST take effect at once for its open Todos as well as for the days to come.

**Placing time**

- **FR-010**: Automatic scheduling MUST place all of the later one's work after the end of the earlier one's last planned time,
  for "Comes after", "Must come after" and "Blocked by", in every way work is placed: a new placement, a repair, a re-plan, work
  moving up into freed time, and the coming days of a repeat. Exceptions are only those stated in FR-012, FR-015, FR-016, FR-020,
  FR-021 and FR-030, and orders that are set aside. Work that has started is never moved.
- **FR-011**: The order MUST win over preferred times and over soft and hard deadlines.
- **FR-012**: Fixed times and blocks placed by hand MUST NOT be moved by an order. Where the later one is held in place by one,
  and both are on the same calendar, the earlier one MUST be placed before it if there is room.
- **FR-013**: When work competes for time on one calendar, the earlier one MUST take its turn as if it were at least as urgent, by
  deadline and by priority, as the most urgent Todo there that waits for it. So MUST its open sub-Todos.
  They gain their turn and nothing else: they MUST NOT gain a hard deadline's right to use buffers or time outside their schedule.
- **FR-014**: A scheduler run's change that breaks an order MUST be refused like any other broken rule, with the reason.
- **FR-015**: An earlier one that is done MUST NOT hold anything back, whenever it was done.
- **FR-016**: When the earlier one is open and not fully planned, the later one MUST be placed by this table. A due date counts
  only while it is still to come: when it passes and the earlier one is still open, a later one placed after it gives up that
  time and waits.

  | The earlier one | "Must come after" and "Blocked by" | "Comes after" |
  | --- | --- | --- |
  | Has never had a planned time | After its due date; no time when there is none | As if there were no order |
  | Has no work left, but is not marked done | After its due date; no time when there is none | As if there were no order |
  | Is only partly planned | After its due date and its last planned time; no time when it has no due date | After its last planned time |
  | Is missed, in any order that is not between two repeats | After its due date; no time when there is none | The same |
  | Is missed, in an order between two repeats | No time | As if there were no order (FR-021) |

  "No time" means that the later one keeps no automatically placed time and says what it is waiting for (FR-041).
- **FR-017**: With no order set and no "Blocked by" link, the plan MUST be exactly what it is today.
- **FR-018**: The operator's calendar and the calendar of the operator's own account MUST count as one person's.
- **FR-019**: An earlier one with open sub-Todos MUST count their planned time and what they have left as its own, as it cannot be
  done before them. An order on a later one MUST apply to its own work only, not to its sub-Todos. A Todo MUST NOT be ordered
  against one above or below it, and a "Blocked by" link between two such Todos MUST NOT count on the calendar.

**Repeats**

- **FR-020**: Each Todo of a later repeat MUST be matched with the most recent one of the earlier repeat that starts on or before
  its day and after the later repeat's previous day. One with no match MUST be placed as if there were no order.
- **FR-021**: Between two repeats under "Comes after", once the earlier one's planned time has ended without being marked done,
  it MUST no longer hold back the later one of that pair. In every other case the later one waits, behind the new time or as
  FR-016 says when there is none.

**When the earlier one is skipped or cancelled**

- **FR-030**: Under "Comes after", the later one MUST go ahead as if there were no order.
- **FR-031**: Under "Must come after" between two repeats, when the earlier one of a pair is skipped or cancelled, by a person or
  by the calendar, the later one of that pair MUST be skipped with a reason that names it. Other days MUST NOT change. One that is
  being worked on, is in review or has open sub-Todos MUST stay open.
  Whatever the skip sets off MUST be what it would set off had whoever skipped the earlier one skipped this one too: a board member's
  skip starts and wakes no agent. The same goes for FR-032.
  Only a skip or cancel made since the order has counted as "Must come after" takes the later one with it: setting an order, changing
  its kind or counting it again cancels nothing by itself, and a day whose earlier one was already skipped goes ahead.
- **FR-032**: Reopening the earlier one MUST bring back a later one that was skipped only because of it, as it was before the skip:
  its status, and its planned time where that is still free. The calendar MUST still skip it as usual later on. One whose own period
  is over, and which the calendar would therefore skip again at once, stays skipped.
- **FR-033**: In every other order under "Must come after" or "Blocked by", when the earlier Todo is cancelled or skipped, the
  later one MUST stay open, give up its planned time except blocks placed by hand, and ask the person to choose:
  - **Go ahead anyway** sets the order aside.
  - **Wait for another Todo** sets the order aside and adds one of the same kind to the Todo chosen. In place of a "Blocked by" link it
    adds "Must come after", which acts the same on the calendar and adds no link.
  - **Cancel this one too** cancels the later Todo.

  Where the later one is a repeat, it is asked about once, none of its days get time until then, and the third choice is **End the
  repeat**, which works as deleting a repeat does today.
- **FR-034**: An order MUST NOT stop a person from doing the later one or marking it done.
- **FR-035**: Setting an order aside MUST be open to anyone who may edit the later one. For "Blocked by", the link itself stays, and
  who may remove it does not change. Anyone who may edit the later one MUST also be able to make an order that a person set aside
  count again.
- **FR-036**: When the cancelled or skipped Todo is reopened before a choice is made, the question MUST go away and the order count again. A
  choice already made MUST stand.
- **FR-037**: A blocker that was cancelled before this feature is released MUST NOT hold anything.
- **FR-038**: Under "Blocked by", a later one that takes no part in the calendar MUST NOT be held or asked about: one that is not
  scheduled automatically, has no planned time and has no order set by hand. One with a fixed time or a block placed by hand takes
  part.

**What people see**

- **FR-040**: A block placed because of an order MUST say so in its reason, naming the earlier one.
- **FR-041**: A Todo with no time because of an order MUST say "waiting for" and name the earlier one.
- **FR-042**: An order that cannot be kept MUST be marked on both blocks as "Out of order", in words and not by colour alone, and
  listed once under **At risk**, naming both. For a coming day whose Todos do not exist yet, this starts when they are made.
- **FR-043**: Dragging a block out of order MUST be allowed, and the notice that follows MUST offer **Undo**.
- **FR-044**: A deadline at risk because of an order MUST say so, and setting the order aside MUST be one of its quick fixes.
- **FR-045**: The name, the times and the dates of a Todo a person may not read MUST NOT be shown or be possible to work out through
  an order.

### Key Entities

- **Order**: an earlier one, a later one, which of the two settings it is, who set it and when, and whether it is set aside. Either
  end is a Todo or a repeat.
- **Pair**: worked out from two repeats and never set by hand: one day's earlier Todo and the later Todo matched with it.
- **Held Todo**: a Todo or repeat whose earlier Todo was cancelled or skipped, waiting for a person's choice.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Over 14 planned days of two ordered repeats, with meetings added and removed at random, no automatically placed
  later one starts before the end of its earlier one, other than in the cases FR-012 and FR-021 allow.
- **SC-002**: A person can set an order between two repeats in under 20 seconds, from the calendar, on a phone or a desktop.
- **SC-003**: Every order that is not kept is listed under At risk, and every Todo left without time by an order names what it
  waits for.
- **SC-004**: A calendar with no orders and no "Blocked by" links is planned identically before and after this feature.
- **SC-005**: Planning a calendar of 200 open Todos with 50 orders takes no more than 1.5 times as long as without them. When a change
  moves an earlier one past its later one, and the plan has to be made again, it takes no more than 3 times as long, with up to 20 Todos
  following one another behind it.
- **SC-006**: Skipping one day of an earlier repeat changes nothing on any other day of the later one, other than work moving
  into freed time.

## Assumptions

- **A1.** Orders affect the calendar only. They do not delay or cancel an agent that is started on a Todo, and they do not move a
  Todo between columns.
- **A2.** Existing "Blocked by" links start to count at release. An automatically scheduled Todo with an open blocker may move, and
  one whose blocker has neither a planned time nor a due date still to come loses its time and says what it is waiting for. The
  recent-changes list shows both. One with a due date that it will now miss is warned of like any other deadline, in messages that
  name up to 20 at a time. Blockers cancelled before release change nothing (FR-037).
- **A3.** The later one starts after all of the earlier one's work, not after its first block.
- **A4.** The usual break and buffer between blocks still applies, and no further gap is added.
- **A5.** Repeats that start an agent take no time on the calendar, so in this version they cannot be either end of an order.
- **A6.** No arrows or lines are drawn between blocks. The reason and the marker are enough for a first version.
- **A7.** The recent-changes list shows that an order was changed, but does not undo it. It is changed back where it was set.

## Out of Scope

- The `Blocked` column, and releasing Todos from it.
- Minimum or maximum gaps.
- "Finish together", "start together" and other kinds of dependency.
- Planning one person's work around the time on another person's calendar.
