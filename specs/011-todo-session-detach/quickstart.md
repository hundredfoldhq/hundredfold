# Quickstart: live check

1. Sandbox (`scripts/hundredfold-sandbox.sh create <inst> --port <p> --build`), fake Claude
   provider on PATH. Two employees, `dev-a` and `dev-b`.
2. Create a Todo assigned to `dev-a` and press Dispatch, so the Dispatcher D1 delegates it and
   `dev-a`'s session S is linked **under D1** (the real shape). From S, spawn two sessions and a
   grandchild (or seed them with `parent_session_id = S`). Seed an earlier, separate session E
   of `dev-a` on the same Todo that failed (an older failed attempt) for step 6.
3. Before the change: Dispatch answers 409 with S idle, and the rail still offers it.
4. Detach S (`POST /api/work-items/:id/sessions/S/detach`). The tree shows S, C1, C2 and C3
   under `detached`; `dispatch.allowed` is true.
5. Dispatch: 201. Delegate to `dev-a` again: a new session S2. @mention `dev-a` in a comment:
   it reaches S2. Reply to an old comment of S's: nothing reaches S. S's queue is unchanged.
6. Spend: the Todo's and the department's spend are unchanged by step 4. Run the reconcile and
   recovery sweeps: the Todo stays `executing`, and no recovery incident is opened.
6a. Detach-only on a running S, then S replies: D1 is not woken, and D1's `delegate_task` is
   refused.
7. Re-attach S while S2 is live: 409 `REATTACH_CONFLICT`. Detach S2, re-attach S: S is the
   employee's session again.
8. Running S: detach without `stop`: 409 `STOP_CHOICE_REQUIRED`; with `stop: true`, S is
   stopped and the Todo stays `executing`, not `blocked`.
9. Web: screenshots of the rail before and after, the Detach dialog, the Detached group, the
   comment marker, and the chat notice.
