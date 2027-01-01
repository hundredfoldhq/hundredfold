# Research: Order Between Todos on the Calendar

## R1. Where an order is kept

**Decision**: a table `calendar_orders` for the two settings, and `calendar_links_set_aside` for "Blocked by" links the calendar is
told to ignore. "Blocked by" itself stays in `work_item_relations`.

**Why**: `work_item_relations.kind` is held by a CHECK and both its ends are Todos. A repeat is not a Todo, so a new kind would need
the table rebuilt and still not cover the first user story. Setting a link aside must not remove it (FR-035), and an exact-shape
check at boot forbids adding a column to a shipped table (`migrate.ts`), so that fact has a table too.

**Rejected**: kinds `after` and `must_after` on `link_work_items`. It also costs manifest tokens, and there are none to spend.

## R2. Whose turn it is

**Decision**: a job's turn is what `byUrgency` compares: at-risk hard deadline, due date, priority. With orders, each job takes the best
whole turn among its own and those of the jobs that wait for it. Taking the best of each part would rank it above every Todo that
waits. Jobs are sorted by that, then walked so that a job is taken only after everything it waits for.
An earlier parent's open sub-Todos take the same turn. The borrowed due date is for sorting only: `Job.dueAt`, `hard` and the tiers a
hard deadline may use are the job's own (FR-013).

With no orders `byUrgency` answers as it does today, by the same code.

## R3. Keeping the order in a repair

A repair keeps every block that is still valid, and places the rest. Where an earlier one ends is known only once it has been placed,
which is after the later one's blocks were kept.

**Decision**: first let go what is broken as it stands: blocks the placer may move that start before their earlier one's standing blocks
end. Every later one is judged against the blocks as they stood, and then all of them are let go together. Taken one at a time, letting
go of the second in a chain would hide that the third is broken, and a chain of 10 would take 4 passes, not 2 (both counting the dry
run). This settles the common case, an order added to a finished plan, with no pass more than without orders. Then run the pass, and
compare each later one's blocks with where its earlier ones ended up. If any starts too soon, or it must now have no time, run the pass
again with those blocks let go before anything is filled. Repeat until nothing is broken.

**A pass finds a whole chain.** A later one's blocks are compared at its own turn as well as at the end of the pass, as by then its earlier
ones are settled. If they start too soon they are let go there and it is placed again at once, so what comes after it is compared with
where it now goes. Those behind it are let go with it when they start before it could end at the soonest: its floor and the work it has left,
passed on from one to the next. Otherwise, in a full calendar, the ones behind hold the very time it needs, it finds none, and they
do not read as broken. One with enough of a gap in front of it stays.

Compared only at the end, each pass finds one more link: a meeting on the first of 10 Todos planned back to back took 9 passes and 6.5
times as long, and of 20, 19 passes and 14 times. What was let go at a turn counts as found, so the pass is run again with
all of it let go from the start, and the time it leaves is offered to everything. A pass that let any go at a turn is run again whatever
its end shows, so its own last steps (sliding, and what the next repair compares with) are left out.

The set found only grows, and it cannot be larger than the blocks the later ones have, so this ends. A calendar that is in order is placed in
one pass, exactly as it would be without this.

On a calendar with orders, `releaseLate` counts the time of other jobs' let-go blocks as taken when they will ask for it again: every one
let go before anything is filled, for an order or for any other rule, but not one let go for being late. Counting only those let go for an
order was not enough: a link that a new meeting's buffer had let go left time that a late block of an unrelated Todo was let go for, and that
block went 8 days further out and broke its own order. Where the time does stay free, the next repair moves the late block. With no orders
nothing changes.

Within a pass, a job's order gives it an earliest start, or says it gets no time. `keepPreviewTime`, `reconsiderAway` and `fillJob` ask at
the job's own turn, when all of its earlier ones are settled, and `slideOne` asks when it moves a block. `releaseLate` runs for every
job before any is filled, so it asks of the blocks that stand at that moment. If that was wrong, the comparison after the pass finds
it. A block in the freeze window is let go too: an order that is broken counts as a clash (spec, edge cases).

A later one that stays where it is (a fixed time, a hand-placed block, one no longer scheduled automatically) gives its earlier ones a
latest end. An earlier one is tried in front of that first, and only if all of its work fits there does it go there. The latest end is
passed up a chain less the work of each one between.

**What it promises**: after one repair no order is broken, other than where FR-012 allows, and repeated repairs settle. It does not promise
that a second repair changes nothing. A later one with a preferred time may see a nearer place only once an earlier one has slid up,
which happens at the end of a pass; on a calendar with work aimed at a time of day the same repair goes over it again and moves it
(`settle` in `placer/place.ts`). A prototype placed
833 calendars with 3,653 orders added: no order was left broken, and there were at most 4 passes. With the floors below, 1,339 calendars
with 5,841 orders and 3,198 cases of an earlier one done early settled in at most 7 repairs, but for one whose
plan came back to an earlier one on the way. It does the same without orders.

**Time an order kept empty counts as freed.** The placer slides work only into time that was not open at the last placement
(`freed.ts`), and time in front of a waiting Todo was open all along. So `OpenTime` also carries each later one's floor. When that floor
falls, because the earlier one was done early, moved up or was set aside, the open time between the new floor and the old one counts as
freed for that later one alone. Like the rest of `OpenTime` it is kept in memory, and is lost on a restart.

**Previews and Todos in one placement.** Previews are planned before the calendar itself and their time is reserved. A re-plan gives
them only what a person placed, so a real earlier Todo is missing there, as is one with no block yet in a repair. When an order runs
from such a Todo to a preview:

1. the calendar is placed once without the previews that wait for it;
2. the blocks this gives the earlier Todo are handed to the preview placement as standing;
3. the previews are planned and reserved, and the calendar is placed with those same blocks of the earlier Todo standing.

Placed afresh in step 3, the earlier Todo could lose its place to work that the new reserved time pushes out: a simulation moved it in 6 of
347 re-plans, and in none with its blocks standing. What a person is shown is always planned from the blocks as they are, and no
preview was shown before its earlier Todo either way. A repair after a re-plan still changed 2 of those plans, against 4 with no orders
at all, so "nothing changes" is tested on worked cases, and P4's promise on random ones.

**Rejected**: placing later ones in a second sweep over the finished calendar. The time they leave would stay empty until the next
repair, and an earlier one could not use it.

**Rejected**: letting go every later one's blocks on every repair. Plans would shift whenever anything changed.

## R4. Matching days

**Decision**: `pairs.ts` answers, for a later repeat's day `d`, the latest day of the earlier repeat that is on or before `d` and
after the later repeat's day before `d`. The days of each are those it has rows for in `calendar_occurrences` and those its rule still
gives, from the same functions the sweep and the previews use. For the later repeat's first day, which has none before it, the gap to
its next day is used in place of the gap before.

A repeat that makes no Todos now gives no days beyond the rows it has: one that is paused, ended or starts an agent, has a problem
(`seriesProblem`), or whose owner or calendar is off (`sweepOne`'s own tests). Nor does a skippable day that is over and was never made.

**A real Todo does not wait for a preview**: before the sweep makes a later repeat's Todo, it makes the matched earlier day's, up the
chain, and only that day. Saving an order does the same for the later repeat's open Todos. It uses the earlier repeat's own
`createOccurrence`, after its own owed days, while its stack has room, and only when both are on one person's calendar.

**A day made early does not count towards a must-do's stack** until its own time to be made has come: its period's start less the repeat's
own lead. `materialise` stops at the stack limit whichever days are open, so without this one day made for the 14th would stop a stack
of 1 from making tomorrow's. The count is one function, used by `materialise`, by `unmade` in the previews, where such a day takes its
place in the line when its turn comes, and by the "stack is full" notice. What leaves a day out is that it was made early,
written down when it is made (`calendar_made_early`), and not whether an order exists now. Once the order is removed or the later repeat
deleted, an early day that is still open would otherwise count at once, and stop the nearer ones. With no orders there is no such row, so
the count is today's. When its turn comes with the stack already full, there is one more open than the limit, and none
are made until there is room.

**One rule for a matched day that still has no Todo** (its stack is full, it is on another person's calendar, or its day has not begun in
its owner's time zone): it counts as open with no planned time, due at the end of its period.

**Rejected**: treating the earlier repeat's lead time as the longest in the chain. A weekly follower with a lead of 14 days would make 14
daily Todos early, and fill a must-do's stack with days to come.

**A later repeat with a fixed time** has no Todo and no preview for the placer on its coming days, only reserved time. The order then
carries that start (`laterStart`), so that the earlier one is tried in front of it (FR-012).

## R5. "Had its turn", and "missed"

FR-021 asks whether the earlier one's planned time has ended. The placer lets a block go once it ended unworked and its work has a new
place, so ten minutes later nothing shows it was ever there.

**Decision**: `calendar_turns (todo_id, ended_at)`. As a change set of the calendar opens, a placement's before its snapshot is
built, a row is added for each open occurrence that is an earlier one in an order, is itself on that calendar, has
blocks there (its open sub-Todos' among them), and whose blocks there have all ended. A day on another calendar has no turn that this
one is told of, so what waits for it goes after its due date (FR-016). The row is never
updated. A read between the block's end and the next sweep looks at the blocks as well as the row, so it does not wait for one.

"Missed" for every other order needs no row: with no new time the ended block is still there.

**Rejected**: reading it back from `calendar_changes`. It is a log of what was shown to people, a move and a placement look different
in it, and an undo writes to it.

## R6. Skipping a pair's later one, and bringing it back

**What exists**: `undoClose` takes back a move into `done` only (`undo-close.ts`). A move into `cancelled` keeps no record of the status
it came from or of what it cleared, and only a person may leave it, for `backlog` or `in_review`. Nothing undoes a skip today: the way
back is to open the Todo again.

**Decision**: `transition()` gains two options that only the calendar passes. No route's body sets either.

- `skippedFor: <earlier Todo>`, with a move into `cancelled`. The event keeps it, and keeps `detail.closed` as a move into `done` does:
  the block record, the stop's cause, the decision that was withdrawn and the dispatch that was dropped.
- `undoSkip: <earlier Todo>`. It is legal only when the Todo's latest move is a skip for that same Todo, and only to the status that skip
  took it from. It needs no `human`: the authority is that of whoever opened the earlier one, which did. It runs `restoreClosed`, so the
  occurrence is open again in the same transaction, with no `reopened_at`. Its event names the close in `undoneClose`, so the calendar puts
  the blocks back as it does for an undone close. Unlike an undo, which follows the close at once, this can come hours later: a
  scheduled start that has passed by then is not armed again, and the Todo says so, so that opening the earlier one starts nobody.

A person's own way back does not change: they open a skipped Todo again. No "undo the skip" is added.

**Whose move it is**: that of whoever moved the earlier one, as a cascade's is. A skip is that of whoever cancelled it. A return is
that of whoever released the day, by what asked for the look that finds it free:

- one of its earlier Todos opened again: whoever opened that one, which need not be the one it was skipped for.
- a change to an order or a repeat, where another earlier one still held the day after that: whoever made the change
  (`changedBy`). Named after the earlier reopening, a member who removes an order or deletes a repeat would start what only
  the operator may. A save, a delete and the quick fix each settle the pairs before they answer, so they know who asked. They
  also bring back first what was free already, so that a day somebody else released is not taken for theirs.
- a later sweep, after a calendar was off or the gateway stopped: it cannot tell what released the day. On a board member's
  calendar the move is theirs, as the calendar acts for them there (`causeOfSeries`), and it starts nobody. On any other it is that of
  the last to open an earlier one again.

`settlePairs` reads the move of a cancel or a reopening and passes on its actor, and in the detail its `actorSessionId`, `actorEmployee`, `asOperatorEmployee` and `onBehalfOf`. Every rule about
members reads these: `transition()` starts no automation and queues no parent wake for one (`transitions.ts:312`, `:332`), and a board
hook counts a member's employee as the member (`board-hooks/actor.ts:48`, `:65`). A chain inherits them step by step. Moved as the
calendar, a member's skip would start agents that a member may not start. A skip by the calendar itself is the calendar's, as today.
`skippedFor` says why the Todo moved.

The change log's row is written in the mover's name too, with their session, as `skipByHand` writes its own: one change set for each
pair. The repair that follows takes its cause from that row (`repair-service.ts:102`, `causeOfSet`), and an at-risk hook is held back only
when every cause is a member's. Written as the calendar, the row would stand for whoever set the later repeat. An event and a change row
name people differently, so one function turns the first into the second: `operator` is `@operator`; `user:<id>` and `session:<id>` stay as
they are; an employee's name with a session behind it is `employee:<name>`; one recorded for a person with no session behind it (`onBehalfOf`) is that person;
the calendar is `SERIES_AUTHOR`. Passed on as it stands, `operator` would read as the system.

**When it runs**: `settlePairs`, in `orders/skips.ts`, compares what is stored with what should be. It runs at the end of `sweepSeries`, and
of `sweepOneSeries` for that repeat and those that wait for it, and once a repeat is deleted or the quick fix sets its orders aside. A close by a person reaches it through `occurrenceChanged`. A skip by the
calendar itself does not raise that, and needs no event, as the same sweep goes on to it. For each pair:

- the order is "Must come after" and counts, the earlier Todo was cancelled since it has (`must_since`, below), and the later one is open and not live (`liveWorkOn`,
  `hasOpenBelow`) and has no `reopened_at`: skip it. A chain is followed in the same call. A later repeat that is paused is not
  skipped, as its open days stay as they are (specs/013-todo-calendar, FR-048), and nor is one that was deleted, whose Todos were
  left to be done. Work that was being worked on or in review when the earlier one was cancelled, or has been since, is not
  skipped either, though it has paused: that is read from its history.
- the later one's latest move is a skip for a Todo that is no longer cancelled: bring it back, whatever has become of the order since,
  unless its repeat was deleted, it is skippable and its period is over, or another earlier one of the day would still skip it.
  Occurrences closed in the last 14 days are looked at (`RECENT_CLOSED_DAYS`), and, whatever their age, those matched with or
  skipped for the Todo that raised the look.

**Only what is skipped from then on** (FR-037's rule, applied to one order; FR-008 still holds, as the order counts at once).
`calendar_orders.must_since` is written when the order is made as "Must come after", when its kind changes to that, and when it is
counted again, with the moment of that write; setting the same kind again on one that counts leaves it. Between repeats an order
can also stop counting and start again with nobody touching it, as when one of the two starts an agent for a while. So
`settlePairs` first clears it on an order that does not count now, and dates one that counts and has none. A later day is skipped only
when the earlier Todo's close is later than it. At or before it the pair is as if there were no order, so a repeat ordered after
today's was already skipped goes ahead today. `created_at` cannot serve, as it covers neither a change of kind nor counting again,
and it decides which order is newer in a loop. The sweep and the coming days that are not shown (`resolve.ts`) ask it through one
function, so that no day is hidden and then made. Bringing back does not look at it.

A person who reopens the later one by hand, with its earlier one still skipped, means it: `reopened_at` is set as today, and it is not
skipped again.

**Run as a prototype** against the real modules, from `backlog` and from `blocked`: status, block times, block record and sprint came back,
`reopened_at` stayed empty, and the next day's sweep skipped it as usual. `undoClose`, an agent's reopen, another earlier Todo's id, and a
later cancel by a person were each refused.

## R7. How orders are read and written

**Decision**: a field `orders` on `PATCH /api/work-items/:id/schedule` and on `POST` and `PATCH /api/calendar/series`, holding
operations, and a field `orders` on what those answer. See [contracts/http.md](contracts/http.md).

**Why**: who may edit the later one is exactly who may use those routes. New routes would each need placing in six registries. The agent
tool passes `args` through to both, so agents get it with no change to the manifest (its size is pinned at
`tool-manifest-budget.test.ts:406`).

**The earlier end needs a check of its own.** Those routes judge the Todo in the path. The department gate does too: it checks a link's
other end (`relateInDepartment`), but `/schedule` is a plain `todo` row, and `canReadTodo` knows nothing of departments. One function,
`readsEnd` in `orders/readers.ts`, answers it for writing, for reading and for a loop's words:

- a Todo: `canReadTodo` of the caller's own visibility (a member's reads by their boards), and for a department-scoped session also that the
  Todo's root is in its department;
- a repeat: the caller may use the calendar it is on (`resolveCalendarOwner`) and read its board and parent. A scoped session reads none,
  as it cannot today.

It is a required field of `ScheduleWriteContext`, so no caller can leave it out. There are five: `routes.ts:303`, `plan-routes.ts:126`,
`undo-change.ts:440`, `google/context.ts:61` (which writes no orders, so its answer is always no) and `accounts/member-calendar.ts:86`. The
series routes use the same function.

**Why in the handler and not the gate**: the gate rewrites one id in a request. It cannot tell a handler which ends to leave out of an
answer, and its redactor hides ids but leaves titles as they are.

**No links are written.** "Wait for another Todo" on a "Blocked by" adds "Must come after". Adding a link would give members a power they
do not have.

**Why operations and not a list**: a list sent whole would remove an order its sender was not shown.

## R8. A held Todo

**Decision**: worked out, not stored. A Todo or repeat is held when an earlier Todo it must come after, or is blocked by, is cancelled,
that order is not set aside, and the Todo was cancelled after orders began (`meta.calendar_orders_since`). Reopening the earlier one
ends it. For a link, only a later one that takes part in the calendar can be held (FR-038): most links are between Todos no calendar
plans.

It is asked in three places: under **At risk**, on the Todo's or repeat's page, and in the operator's attention queue. Being held sends
nothing to a connector: a cancelled Todo is no emergency.

**Deadline warnings are not changed.** A Todo that an order leaves without time, held or waiting, and that will miss its deadline for it, is
warned of as any other, and the warning says it comes after another Todo. That includes the first repair after the upgrade. The
calendar already gathers new ones into one message that names up to 20, and sends the rest after later repairs (`warnings.ts:26`).

## R9. Speed

A snapshot reads all orders and the open links once, and keeps those reachable from the calendar's own Todos and repeats. A second pass
runs only when an order is broken by the placement itself, as what is broken from the start is let go first (R3).

An untuned prototype took 1.3 times as long with 50 orders kept. With one broken it took 1.7 times, and 1.1 once what was broken was let go
first. The host was busy and the spread is as large as some of these differences.

Unit B timed the real one: 1.1 to 1.2 times with every order kept, with one broken at the start and with a chain planned back to front, and
1.9 when only the placement breaks one, as the calendar is then placed twice. Placing is more than half of a repair, so that case cannot come
under 1.5 while R3 holds. It is 17 ms more.

**Decision**: the limit is 1.5 where one placement is enough, and 3 where the plan has to be made again, with a chain of up to 20 (SC-005).
A long chain that moves can push another order's Todo out of place, which takes a third placement: about 30 ms more than with no orders.

**Rejected**: letting go at the later one's turn with no second placement (1.25 times). The time it leaves is then offered to work that had
its turn before it only by sliding, so work with no time could stay without it until the next repair.

## R10. The change log, and undo

**Decision**: an order's change is a row of its own in the change set, on its later one: `todo_schedule` or `series`, holding the
order's id, kind and operation. It never holds the earlier one's id or name.

**Why its own row**: an undo compares a `todo_schedule` image with the stored fields (`undo-change.ts`, `isStill`). An image that also held
orders would match nothing, and the other fields saved with it would lose their Undo.

The row itself is not undone from the list, as a change to a repeat is not today, and the refusal says to change the order where it was
set (A7).