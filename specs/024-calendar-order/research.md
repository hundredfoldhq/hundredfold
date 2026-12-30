# Research: Order Between Todos on the Calendar

## R1. Where an order is kept

**Decision**: a table `calendar_orders` for the two settings, and `calendar_links_set_aside` for "Blocked by" links the calendar is
told to ignore. "Blocked by" itself stays in `work_item_relations`.

**Why**: `work_item_relations.kind` is held by a CHECK and both its ends are Todos. A repeat is not a Todo, so a new kind would need
the table rebuilt and still not cover the first user story. Setting a link aside must not remove it (FR-035), and an exact-shape
check at boot forbids adding a column to a shipped table (`migrate.ts`), so that fact has a table too.

**Rejected**: kinds `after` and `must_after` on `link_work_items`. It also costs manifest tokens, and there are none to spend.

## R2. Whose turn it is

**Decision**: with orders, each job's turn is the better of its own and that of every job that waits for it, part by part: at-risk
hard deadline, due date, priority. Jobs are sorted by that, then walked so that a job is taken only after everything it waits for.
An earlier parent's open sub-Todos take the same turn. The borrowed due date is for sorting only: `Job.dueAt`, `hard` and the tiers a
hard deadline may use are the job's own (FR-013).

With no orders `byUrgency` answers as it does today, by the same code.

## R3. Keeping the order in a repair

A repair keeps every block that is still valid, and places the rest. Where an earlier one ends is known only once it has been placed,
which is after the later one's blocks were kept.

**Decision**: run the pass. For each later one the placer may move, compare its blocks with where its earlier ones ended up. If
any starts too soon, or it must now have no time, run the pass again with those blocks let go before anything is filled. Repeat until
nothing is broken. The set only grows, and it cannot be larger than the later ones there are, so it ends. A calendar that is in order
is placed in one pass, exactly as it would be without this.

Within a pass, a job's order gives it an earliest start, or says it gets no time. That is asked at the job's own turn, when all of its
earlier ones are settled, and used by every step that finds it time: `keepPreviewTime`, `reconsiderAway`, `fillJob`, `releaseLate`
and `slideOne`. A block in the freeze window is let go too: an order that is broken counts as a clash (spec, edge cases).

A later one that stays where it is (a fixed time, a hand-placed block, one no longer scheduled automatically) gives its earlier ones a
latest end. An earlier one is tried in front of that first, and only if all of its work fits there does it go there. The latest end is
passed up a chain less the work of each one between.

**Rejected**: placing later ones in a second sweep over the finished calendar. The time they leave would stay empty until the next
repair, and an earlier one could not use it.

**Rejected**: letting go every later one's blocks on every repair. Plans would shift whenever anything changed.

## R4. Matching days

**Decision**: `pairs.ts` answers, for a later repeat's day `d`, the latest day of the earlier repeat that is on or before `d` and
after the later repeat's day before `d`. The days of each are those it has rows for in `calendar_occurrences` and those its rule still
gives, from the same functions the sweep and the previews use. For the later repeat's first day, which has none before it, the gap to
its next day is used in place of the gap before.

A paused or ended repeat, and one that starts an agent, gives no days beyond the rows it has.

**A real Todo never waits for a preview**: in the sweep, a repeat's `leadMin` counts as the longest of its own and that of every
repeat that waits for it, along the chain. A later one's day is never before its earlier one's, so the earlier Todo then exists
whenever the later one does. The exception is an earlier must-do repeat whose stack is full. Its day counts as open with no planned
time, due at the end of its period.

## R5. "Had its turn", and "missed"

FR-021 asks whether the earlier one's planned time has ended. The placer lets a block go once it ended unworked and its work has a new
place, so ten minutes later nothing shows it was ever there.

**Decision**: `calendar_turns (todo_id, ended_at)`. In the change set of every placement, before the snapshot is built, a row is added
for each open occurrence that is an earlier one in an order, has blocks on that calendar, and whose blocks have all ended. It is never
updated. A read between the block's end and the next sweep looks at the blocks as well as the row, so it does not wait for one.

"Missed" for every other order needs no row: with no new time the ended block is still there.

**Rejected**: reading it back from `calendar_changes`. It is a log of what was shown to people, a move and a placement look different
in it, and an undo writes to it.

## R6. Skipping a pair's later one, and bringing it back

**Decision**: at the end of each sweep, and when an occurrence closes, `skips.ts` looks at each pair under "Must come after" whose
earlier Todo is cancelled and whose later Todo is open and not live (`liveWorkOn`, `hasOpenBelow`). It cancels the later one through
`cancelOccurrence`, whose event gains `skippedFor: <earlier Todo>`. A chain is followed in the same sweep.

When a Todo leaves `cancelled`, each later one whose last move is a skip with that `skippedFor` is opened through the close's own undo
and `restoreOccurrence`, which does not set `reopened_at`. `reopenRows` (`series.ts:398`) sets that mark for any Todo it finds open
again, so the row is restored in the same transaction as the Todo's move, before a reconcile can see it.

A person who reopens the later one by hand, with its earlier one still skipped, means it: `reopened_at` is set as today, and it is not
skipped again.

## R7. How orders are read and written

**Decision**: a field `orders` on `PATCH /api/work-items/:id/schedule` and on `POST` and `PATCH /api/calendar/series`, holding
operations, and a field `orders` on what those answer. See [contracts/http.md](contracts/http.md).

**Why**: who may edit the later one is exactly who may use those routes, for a person, a member, a member's agent, a session and the
remote connector. New routes would each need placing in six registries. The agent tool passes `args` through to both, so agents get it
with no change to the manifest (its size is pinned at `tool-manifest-budget.test.ts:406`).

**Why operations and not a list**: a list sent whole would remove an order its sender was not shown.

## R8. A held Todo

**Decision**: worked out, not stored. A Todo or repeat is held when an earlier Todo it must come after, or is blocked by, is cancelled,
that order is not set aside, and the Todo was cancelled after orders began (`meta.calendar_orders_since`). Reopening the earlier one
ends it. For a link, only a later one that is scheduled automatically can be held (FR-038): most links are between Todos no calendar
plans.

It is asked in three places: under **At risk**, on the Todo's or repeat's page, and in the operator's attention queue. Nothing is sent
to a connector: a cancelled Todo is no emergency.

## R9. Speed

A snapshot reads all orders and the open links once, and keeps those reachable from the calendar's own Todos and repeats. A second pass
runs only when an order is broken. SC-005's test times both.
