# Todo board filters

The Todos board filters like a tracker: a row of chips on a desktop, a **Filter** sheet on a phone. Each chip is a field; open one to choose what to show.

## Fields that take a list

**Person**, **Agent**, **Label**, **Sprint** are always on the row; **Priority**, **Source**, **Updated** and **Department** (the Everything board only) are behind **More filters** (⋯) until one is set, and then show as a chip of their own.

Each opens a panel with an **is / is not** switch, a search box, a tick list that stays open while you pick, and **Clear**.

- Values in one field are alternatives (any of them); different fields all have to match.
- **is not** shows the Todos that have none of the ticked values, including those with nothing in that field.
- Each has a choice for "none": **No person**, **No agent**, **No label**, **Backlog (no sprint)**.
- A value that is no longer listed (a deleted label, a closed sprint, someone who left) stays ticked until you remove it.
- A chip reads `Label: bug`, `Label: bug +2`, or `Label is not bug`.
- **Person: Me** is both of the operator's identities on an instance with one owner account, for **is** and **is not** alike.

**Updated** is the date a Todo last changed: today, this week or this month.

## Date fields

**Start** and **Due** each take one choice, or a custom **From** and **To** day (either end may be left open):
**Start** offers **Can start now**, **Starts later** (see [Idle capacity](idle-capacity.md)), **Today**, **Next 7 days**, **Next 30 days** and **No date**. **Due** offers **Overdue**, **Today**, **Next 7 days**, **Next 30 days** and **No date**. A chip reads `Start: Next 7 days` or `Due: 20 Dec to 31 Dec`.

A whole-day date is its own day; a timed one is the day it falls on in your time zone.

## Kept between visits

Every filter is in the board URL and in the browser (`hundredfold-board-filters` in local storage), and comes back after a reload, in a new tab and when you switch boards. **Clear all** clears the stored copy too. A sub-board opened as its own tab keeps its filters to itself. A link or stored value written by an older version opens the same view: `assignee=`, a single `label=`, repeated `sprint=`, `due=week`.

| Param | Meaning |
|---|---|
| `person`, `agent`, `label`, `sprint`, `priority`, `source`, `department` | is any of; repeat the param for several values |
| `not.<name>` | is none of; a field is one or the other |
| `start`, `due` | `today`, `week`, `month`, `none`, `<from>..<to>`; `start` also `ready`, `later`; `due` also `overdue` |
| `date` | Updated: `today`, `week`, `month` |

Everything is filtered on the server, so column counts, header totals and paging follow what is shown. A department board is its own department and never sends a Department filter, even if one is stored.

## Keyboard

Chips and panels are fully operable from the keyboard: `Tab` between chips, `Enter` or `Space` to open, `Esc` to close and return to the chip. A screen reader hears the field, whether it is **is** or **is not**, and how many values are chosen.
