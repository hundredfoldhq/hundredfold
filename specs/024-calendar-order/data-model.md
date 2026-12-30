# Data Model: Order Between Todos on the Calendar

Four tables, all additive, registered at the very end of `V2_ADDITIVE_TABLES`. Like the calendar's others they have no foreign
keys, and a reader tolerates a missing Todo or repeat.

## `calendar_orders`

| Column | Type | Meaning |
| --- | --- | --- |
| `id` | TEXT, primary key, `ord_…` | Names the order in a request, so one whose earlier end a person cannot see can still be removed |
| `later_id` | TEXT, not null | A Todo id, or a repeat's `ser_…` |
| `earlier_id` | TEXT, not null | The same |
| `kind` | TEXT, `after` or `must_after` | "Comes after", "Must come after" |
| `must_since` | TEXT, null for `after` and while it does not count | When it last began to count as "Must come after": written when it is made so, when its kind changes to that, when it is counted again, and between repeats when it starts to count again by itself; null while it does not count. A pair's later day is skipped only for an earlier Todo closed after it (research R6) |
| `set_aside_by`, `set_aside_at` | TEXT, both null or both set | A person's choice (FR-035) |
| `created_by`, `created_at` | TEXT, not null | Which of two is newer decides a loop (FR-004) |

Unique on `(later_id, earlier_id)` (FR-005). Index on `earlier_id`. CHECK `later_id <> earlier_id`.

## `calendar_links_set_aside`

`earlier_id`, `later_id`, `set_aside_by`, `set_aside_at`; primary key on the first two. For a "Blocked by" link. It counts only while
the link exists and is older than the row, so a link removed and added again starts afresh.

## `calendar_turns`

`todo_id` primary key, `ended_at`. Research R5.

## `calendar_made_early`

`todo_id` primary key, `made_for`: the later Todo it was made early for. Written with the occurrence and never changed. An open day with a
row here does not count towards its repeat's stack until its period's start less the repeat's lead (research R4).

## `meta.calendar_orders_since`

Written once, when the tables are first made. Todos cancelled before it hold nothing (FR-037).

## Whether an order counts

Worked out each time, in this sequence. The first that holds is the order's `state`.

| `state` | When | Effect |
| --- | --- | --- |
| `gone` | An end no longer exists, or the earlier repeat was deleted | None; the later one says so |
| `set_aside` | A person set it aside | None |
| `takes_no_time` | Either end is a repeat that starts an agent | None |
| `above_or_below` | Two Todos, one above the other: a link, or an order whose Todo was moved under the other later | None; it says so |
| `done` | The earlier Todo is done | None |
| `before_orders` | A link whose earlier Todo was cancelled before `calendar_orders_since` | None |
| `not_planned` | A link whose later Todo is not scheduled automatically, has no planned time and has no row in `calendar_orders` (FR-038) | None |
| `held` | The earlier Todo is cancelled, and it is a link or "Must come after" | The later one gets no time and the person is asked (FR-033) |
| `cancelled` | The earlier Todo is cancelled, "Comes after" | None (FR-030) |
| `loop` | Taking orders oldest first, this one closes a loop | None; it says so |
| `counts` | Otherwise | Given to the placer |

For an order between two repeats, `done`, `held` and `cancelled` do not apply to the order itself but to each pair, where a cancelled
earlier Todo drops the later one (FR-031) or does nothing (FR-030).

## Who has to wait for whom (loops)

Nodes are Todos and repeats; a repeat's Todo is its repeat. An edge from the later one to each earlier one, and from every Todo to each
open sub-Todo. Setting L after E is refused when E already reaches L. It is refused separately when one is above the other.

## What the placer is given

```ts
interface PlacerOrder {
  later: string
  /** Told back in results; never in words. */
  earlier: string
  /** The Todos on this calendar whose time and remaining work are the earlier one's: itself, unless only its sub-Todos have work, and its open sub-Todos. */
  members: readonly string[]
  must: boolean
  /** Some of its work is not on this calendar, or its time may not be used: never fully planned. */
  partial?: true
  /** The earlier one's due date; absent when it may not be used. */
  due?: PlacerDate
  /** Between two repeats. A missed one then gives no time (FR-016). */
  pair?: true
  /** The later one gets no time: a held Todo, or an earlier one that may not be read. */
  hold?: true
  /** The earlier one is a fixed-time repeat's day with no Todo yet: the end of the time reserved for it. */
  plannedUntil?: Instant
  /** The later one is such a day: where it starts. The earlier one is tried in front of it (FR-012). */
  laterStart?: Instant
}
```

`PlacerSnapshot.orders` is absent when there are none. `OpenTime` gains `floors`, each later one's floor at the last placement (research R3).
`PlacerSnapshot.standing` holds the blocks a placement adds as they are: where an earlier Todo with no block went, found before the
days to come that wait for it were reserved (research R3).

- There is one entry for each later one and earlier one, whatever stands between them. A "Blocked by" link and a setting between the same two
  Todos make one, with `must` and `hold` true when either has it. Only orders whose `state` is `counts` or `held` go into it.
- A pair whose earlier one had its turn, under "Comes after", is left out (FR-021).
- A matched day with no Todo yet, which its repeat will make, has no members, is `partial`, and is `due` at the end of its period (research R4).
- An earlier Todo on another calendar has no members and is `partial` (spec, edge cases).
- One whose reader may not open it: `hold` under `must`, left out otherwise (FR-045). The reader is the calendar's owner.
- `@operator` and the operator's own account are one calendar: `elsewhere` blocks count as the member's (FR-018).

## The floor of a later one

From its orders, by the state of `members`. "Work left" is a job's `need`; a fixed time is all of its Todo's work; a Todo that is not
scheduled automatically and has no estimate is fully planned by any block it has.

| The earlier one | `must` | not `must` |
| --- | --- | --- |
| Fully planned | Its last end | Its last end |
| No work left, not done | Due date, or none | No floor |
| Never planned | Due date, or none | No floor |
| Partly planned | The later of the two; none without a due date | Its last end |
| Missed, `pair` | None | Not given to the placer |
| Missed, otherwise | Due date, or none | Due date, or none |

"Due date" is only one still to come. "None" means no time. With several orders the latest floor holds, and one "none" is enough.
A later one from a repeat, while its period is running, is placed no later than its period's end. That is `PlacerTodo.periodEnd`, from
`calendar_occurrences.due_at`, and never the Todo's due date, which a person may change.

## New values elsewhere

| Where | Value |
| --- | --- |
| `UnplacedWhy` | `waiting_for_order`, with `waitsFor`: the earlier ids that keep it without time, which are those of its latest floor. Said when it would get more time without its orders |
| `AtRiskItem` | `{ kind: "out_of_order", todoId, blockId, earlier }`, once for each entry of `orders`, on the later one |
| `AtRiskItem` | `{ kind: "held", todoId, earlier }`. A held repeat is not one: the calendar's view adds `{ kind: "held", seriesId, earlier }` for it, with no `todoId`, and tells it on the repeat too. `todoId` stays required on the placer's `AtRiskItem` and on `runAtRisk` |
| `RiskReason` | `order: true` when the start came from an order, and its text says "it comes after another Todo" |
| `FixKind` | `set_aside_order`, with the ids of every order between the two |
| Event of a move into `cancelled` | `skippedFor`, the earlier Todo's id, with `closed`, as a move into `done` has it (research R6). A Todo's history gives `skippedFor: null` for a reader who may not open that Todo, and where it has no reader to judge, by the rule for a project it names |
| Event of the move back | `undoneClose`, as an undo of a close has |
| Both events | The actor, `actorSessionId`, `actorEmployee`, `asOperatorEmployee` and `onBehalfOf` of the earlier Todo's move. The skip's row in the change log has the same author |
| Change log | A row of its own for each order changed, with no earlier id (research R10) |
