# Deadlines

The calendar checks whether each Todo still fits before its due date. When one does not, it says how much time is missing and offers
changes that would help.

It checks Todos that have a due date and an estimate, a block or a fixed time.

## Set a deadline

1. Open the Todo and set its due date. Without a time of day, it is due at the end of that day.
2. Under **Schedule**, choose the **Deadline type**.

| Type | What the calendar may do |
|---|---|
| **Soft** | Keep the work inside its working hours, even if it ends late |
| **Hard** | Use any free hour before the deadline, evenings, nights and buffers included |

Neither type goes over meetings, blocked time, days off or pinned blocks.

## Read the state

| State | Meaning |
|---|---|
| **On track** | The work fits, with time to spare |
| **At risk** | It fits, but ends within one working day of a soft deadline, or two of a hard one |
| **Will miss** | Some of the work does not fit before the deadline |
| **Missed** | The deadline has passed and the Todo is still open |

You see the state on the Todo, on its blocks and in the **At risk** list. To be warned earlier or later, change **Warn on soft
deadlines** and **Warn on hard deadlines** in the [settings](calendar-settings.md).

## Fix a deadline at risk

Select the Todo in the **At risk** list, or select one of its blocks. You see how much time it needs, how much is free, and the
**Quick fixes** that would help:

- move the deadline
- make the deadline hard
- shorten the estimate
- set aside an [order](calendar-planning.md#put-one-todo-after-another) that makes it late
- free blocked time that is in the way, or unpin another block
- raise the priority

![A deadline that will be missed, with the time it needs and five quick fixes](../assets/docs/calendar-deadlines-quick-fixes.png)

Each one says where it would leave the deadline: **Fits it all**, or how much is still short. Selecting a fix applies it at once and
plans the calendar again.

Freeing blocked time deletes it. Blocks that repeat, days off and fixed events are never offered.

## Other things in the At risk list

| It says | What to do |
|---|---|
| **Needs an estimate** | Set one on the Todo |
| **Out of order** | Two Todos are the wrong way round for their [order](calendar-planning.md#when-the-order-cant-be-kept). Move one, or set the order aside |
| **Waiting for your choice** | What this one must come after was cancelled. [Choose what happens](calendar-planning.md#when-the-earlier-one-is-skipped-or-cancelled) |
| **Not placed** | Read the reason beside it. A single long piece may need a smaller **Min chunk** |
| **Conflict** | A block overlaps a meeting, blocked time or another block. Move one of them |
| **Stack full** | A [repeating Todo](calendar-repeating.md#when-you-miss-one) has too many open. Finish or skip some |

## Get a message

When a Todo on the operator's calendar becomes at risk, the operator gets one message in the channel set up for
[alerts](alerts.md). A [skippable repeating Todo](calendar-repeating.md#when-you-miss-one) sends no message, since a missed one is
skipped. It still shows as at risk in the calendar. If you delete the repeat, a Todo it left open warns like any other. To stop these and keep your other alerts:

```yaml
notifications:
  events:
    calendar: false
```

This also stops [calendar notifications](calendar-notifications.md) in that channel. Board members see the warnings in the app only.

## Related

- [Plan your week](calendar-planning.md)
- [The scheduler](calendar-scheduler.md)
- [Alerts](alerts.md)
