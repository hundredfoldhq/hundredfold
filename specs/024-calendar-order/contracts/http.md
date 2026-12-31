# Contract: orders over HTTP

No new route. All of it answers 404 `calendar_disabled` while the calendar is off, as today.

## Writing

`orders` on three bodies that exist:

- `PATCH /api/work-items/:id/schedule` (needs `expectedVersion`, as today). The Todo is the later one.
- `PATCH /api/calendar/series/:id`. The repeat is the later one.
- `POST /api/calendar/series`: `set` only.

It is a list of 1 to 20 operations, done in turn, all or none, with the rest of the body.

| Operation | Does |
| --- | --- |
| `{ "do": "set", "earlier": "ACM-12", "kind": "after" \| "must_after" }` | Adds the order, or changes its kind |
| `{ "do": "remove", "order": <ref> }` | Removes one of the two settings. A "Blocked by" link is removed where it is today |
| `{ "do": "set_aside", "order": <ref> }` | "Go ahead anyway" |
| `{ "do": "count", "order": <ref> }` | Makes one a person set aside count again |
| `{ "do": "replace", "order": <ref>, "earlier": "ACM-30" }` | "Wait for another Todo": sets it aside and adds one of the same kind, or `must_after` when it is a "Blocked by" link |

`<ref>` is the order's `id` as the reply gave it, or the id of its earlier one if the caller may read that. A link's `id` is `link:` and its
earlier Todo's id. When the reader may not open that Todo, it is `link:at:` and the moment the link was made. If two such links were made at that same moment, naming one is refused as not
clear (400), and nothing changes. Doing again what is already so changes nothing and succeeds.

| Refused with | When |
| --- | --- |
| 400 `calendar_invalid` / `todo_invalid_patch` | Not a known operation, more than 20, the same end twice, an order that is not this one's, `kind` missing |
| 404 `calendar_not_found` | The earlier one does not exist, or the caller may not read it: the same answer |
| 409 `calendar_order_loop` | It would close a loop. `error` names the Todos and repeats in it that the caller may read, and "a Todo you can't open" for each other |
| 409 `calendar_order_above_or_below` | One is above the other |
| 409 `calendar_order_needs_day` | A Todo after a whole repeat (FR-002) |
| 409 `calendar_order_takes_no_time` | Either is a repeat that starts an agent (A5) |
| 409 `calendar_order_ended` | The earlier one is a repeat that was deleted, or a Todo that is cancelled |

Who may write is what those routes ask today, of the later one. The earlier one must be readable by the caller and by the calendar's owner
(research R7, `readsEnd`). For a session held to one department, a Todo outside it and every repeat answer 404, as an unknown one does.

## Reading

`orders` on `GET` and `PATCH /api/work-items/:id/schedule`, and on each repeat in `GET /api/calendar/series` and its writes:

```json
{
  "orders": {
    "after": [
      { "id": "ord_1", "kind": "after", "state": "counts", "earlier": { "type": "series", "id": "ser_1", "title": "Warm-up" } },
      { "id": "link:ACM-12", "kind": "blocked_by", "state": "held", "earlier": { "type": "todo", "id": "ACM-12", "title": "Write", "status": "cancelled" } },
      { "id": "ord_9", "kind": "must_after", "state": "counts", "earlier": null }
    ],
    "before": [ { "id": "ord_4", "kind": "after", "state": "counts", "later": { "type": "todo", "id": "ACM-40", "title": "Send", "status": "backlog" } } ],
    "held": true
  }
}
```

- `earlier: null` is one the reader may not open, by the same rule as for writing. Its kind and state are told, and nothing else. In `before` such an order is left out, as a link to a hidden Todo is.
- A day's Todo from a repeat also lists its repeat's orders, with `"from": "series"` and, in `earlier`, the matched day's Todo. They are
  changed on the repeat.
- `state` is data-model.md's. `orders` is `{ "after": [], "before": [], "held": false }` when there are none.

`occurrences[].skippedFor`, on each repeat in the same replies (T065):

- it is there only where the day's Todo is cancelled now and its latest move is a skip for its pair (research R6): absent on
  every other one, so gone again once it is brought back, and after any later move;
- its value is the earlier Todo as `earlier` is told above, `{ "type": "todo", "id", "title", "status" }`, or `null` for a
  reader who may not open it, or may not read the repeat it is a day of, as for `earlier`. `null` is a day dropped for a
  Todo that is not theirs to be told of, so the field is not left out there;
- it is on the days that are listed anyway, the open ones and those closed in the last 14 days, and is read for all of a
  repeat's at once. A repeat whose owner lost its board lists none.

A Todo's history says the same of the move itself, in `events[].detail.skippedFor` of a pair's skip (FR-045): the earlier
Todo's id for a reader who may open it, and `null` for one who may not, or where no reader is judged. No other move has the
field, so a client tells a pair's skip by it and not by the words of its `reason`.

`GET /api/calendar`:

- a block has `after`: the earlier ones that set where it is, as `earlier` above, only when there are any;
- a block has `outOfOrder: true` when its order with another block is not kept: both blocks do (FR-042);
- `unscheduled[].reason` may be `waiting_for_order`, with `waitsFor` as `earlier` above;
- `atRisk[]` may be `out_of_order` or `held`, with `earlier` as above: one entry for each two Todos out of order, on the later one, naming both.
  A held Todo with a block placed by hand is `held` alone, not also `out_of_order`;
- a `held` entry has exactly one of two ids, which is how a reader tells them apart, as with previews:
  - a Todo: `{ "kind": "held", "todoId": "ACM-13", "title": "Send", "earlier": … }`;
  - a repeat: `{ "kind": "held", "seriesId": "ser_…", "title": "Practice", "earlier": … }`, with no `todoId`. There is one for
    the repeat, and its days get none for the repeat's own order; a day held by an order or link of its own still has its row.
    It is told only to a reader of that repeat, so never to a session held to one department, and its `board` and `project`
    are the repeat's;
- a block the reader may not open has none of these.

`attentionLane` on a Todo, which clients filter on, has one new value, `held`: a Todo held for a choice, in the operator's
attention queue. Where more than one would do:

| The held Todo is also | `attentionLane` |
| --- | --- |
| at risk of its deadline | `held`, never `deadline` |
| `blocked` | `operator`, as without the hold |
| parked | `recovering`, as without the hold |
| `recovering`, `manager` or `operator` by its recovery or review | that lane, as without the hold |

A held repeat puts its earliest open day's Todo there, one at a time; while it has no open day it is told only under At risk and
on the repeat.

A scheduler run's context has `proposal.orders`, `[{ "todoId", "comesAfter", "must"? }]`, for the Todos whose names it is given,
and one more rule in `rules`; both are absent where there are none. `comesAfter`, and the `waitsFor` of its proposal's `unplaced`,
name only Todos the calendar's owner may read: a repeat, or a day of one still to come, has no Todo and is left out. A run's
at-risk list, as it is answered and kept, has `earlier: null` for one.

`planned` for a Todo: `not_scheduled` with `why: "waiting_for_order"` and `text: "waiting for ACM-12 Write"`, or
`"waiting for a Todo you can't open"`. It is one of the reasons told only to a reader of the calendar.

`GET` and `POST /api/work-items/:id/deadline-fixes`: a fix may be `{ "kind": "set_aside_order", "orderIds": ["ord_1"] }`. It
holds every order between the two, a "Blocked by" link with a setting included: setting one of them aside would change nothing.
Where no one earlier one's orders free the Todo alone, one fix holds the orders with several. `POST` takes all the orders between
the Todo and one or more of its earlier ones, and refuses any other set.

`PATCH /api/calendar/blocks/:id` answers `changeId` for a move, as it does for marking done, so that the notice can offer **Undo**.

`GET /api/calendar/changes`: a change to an order is an entry that says so, with no earlier id and `undoable: false`.

## Frames

A change to an order is told as a change to both its ends, by id alone, as a change to a Todo's schedule is.

## Agents

`calendar` with `op: "set_todo"` or `op: "repeat"` and `args: { "orders": [ … ] }`. The tool's schema does not change. The replies say
each order in words. The calendar skill explains the operations.
