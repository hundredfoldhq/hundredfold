# Quickstart: live check

1. Sandbox (`scripts/hundredfold-sandbox.sh create <inst> --port <p> --build`), fake Claude
   provider on PATH. Two employees, `dev-a` and `dev-b`.
2. Create a Todo assigned to `dev-a`; delegate it as the operator (`POST /api/delegations`) so
   `dev-a`'s session S is linked. From S, spawn two sessions and a grandchild (or seed them with
   `parent_session_id = S`).
3. Before the change: Dispatch answers 409 with S idle, and the rail still offers it.
4. Detach S (`POST /api/work-items/:id/sessions/S/detach`). The tree shows S, C1, C2 and C3
   under `detached`; `dispatch.allowed` is true.
5. Dispatch: 201. Delegate to `dev-a` again: a new session S2. @mention `dev-a` in a comment:
   it reaches S2. Reply to an old comment of S's: nothing reaches S. S's queue is unchanged.
6. Spend: the Todo's spend is unchanged by step 4.
7. Re-attach S while S2 is live: 409 `REATTACH_CONFLICT`. Detach S2, re-attach S: S is the
   employee's session again.
8. Running S: detach without `stop`: 409 `STOP_CHOICE_REQUIRED`; with `stop: true`, S is
   stopped and the Todo stays `executing`, not `blocked`.
9. Web: screenshots of the rail before and after, the Detach dialog, the Detached group, the
   comment marker, and the chat notice.
