# Quickstart: checking orders

In a sandbox instance (`scripts/hundredfold-sandbox.sh`) with the calendar on, working hours 08:00 to 18:00, one owner, one board member,
and a private board the member is not on.

**One repeat follows another** (US1)

1. Make daily "Warm-up" (30m, around 09:00) and daily "Practice" (30m, around 12:00). In Practice, Order, **Comes after**: Warm-up.
2. Block 08:00 to 12:00 tomorrow. Tomorrow's Warm-up is at 12:00 or later, Practice after it. Every other day is as it was.
3. Skip Warm-up for tomorrow. Practice goes back to 12:00. Reopen it: Practice moves behind it again.
4. Let today's Warm-up pass unticked. It is planned again later. Practice stays at 12:00.
5. Make Warm-up repeat on weekdays only. The weekend's Practice is at 12:00.

**Blocked work** (US2)

6. "Send" is blocked by "Write", both 1h, both on auto-schedule, "Send" added first and due sooner. "Write" is planned first.
7. Mark "Write" done early. "Send" moves up. Undo. Both are back.
8. Turn off auto-schedule on "Write" and remove it from the calendar. "Send" has no time and says "waiting for … Write". Give "Write" a
   due date: "Send" is planned after it.
9. Cancel "Write". "Send" is under At risk and in Attention, and asks. Try each of the three choices.

**Must come after** (US3)

10. Change step 1's order to **Must come after**. Skip Wednesday's Warm-up: Wednesday's Practice is skipped and says why; Thursday is as
    it was. Undo the skip: both are back, and an unticked Practice is still skipped at the end of its day.
11. Let today's Warm-up pass unticked. Practice moves behind its new time.

**When it cannot be kept** (US4)

12. Give "Write" a fixed time after a fixed time of "Send". Neither moves; both say "Out of order"; At risk lists it once.
13. Drag "Send" to before "Write", with room in front: "Write" moves in front, and the notice offers **Undo**. Again with no room: both
    stay and are marked.
14. A deadline that the order makes late says so, and its quick fixes offer to set the order aside.
15. Try to set Warm-up after Practice: refused, and the loop is named.

**Privacy**

16. The owner loses the board an earlier Todo is on. The later one says "a Todo you can't open". Move that Todo's block and its due date,
    as somebody who can: nothing on the owner's calendar changes.

**Phone and keyboard**: steps 1, 9 and 13 at 390×844 (moving with the sheet), and step 1 with the keyboard alone.

**Nothing else moved**: on a copy of a calendar with no orders and no links, re-plan before and after the change: the blocks are the same.
