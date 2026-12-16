# Quickstart: trying the calendar on a sandbox

Every check runs on an isolated instance: its own port, its own temporary home and data
directory, test credentials. Never a live gateway or a real instance home.

## 1. A sandbox with the calendar on

```bash
pnpm install && pnpm build
export HUNDREDFOLD_HOME="$(mktemp -d)"
node packages/hundredfold/dist/bin/hundredfold.js setup --non-interactive
# config.yaml: gateway.port: <free port> (the calendar is on unless calendar.enabled is false)
node packages/hundredfold/dist/bin/hundredfold.js start
```

Turn the calendar on for the operator: `PATCH /api/calendar/settings {"enabled": true,
"timeZone": "Europe/London"}`. Check that `calendar/operator.md` was seeded and the
`calendar` cron job exists and is enabled.

## 2. Placement (phases 1 and 3)

1. Create five Todos with estimates (30, 60, 90, 120, 45 minutes), deadlines over the next
   three days, `autoSchedule: true`, one of them `noChunks`.
2. Add a busy block tomorrow 10:00–12:00 and a fixed-time Todo at 14:00 for 45 minutes.
3. `GET /api/calendar?from=<today>&to=<+7d>`: every block is inside Work hours, off the busy
   block with 10 minutes after it, at least 30 minutes long, on 5-minute steps.
4. `POST /api/calendar/time-off` for tomorrow: within a minute no block remains on it
   (SC-002); the fixed-time Todo is reported as a conflict, not moved.
5. Shrink the free time until one Todo cannot fit: its deadline state is `will_miss` and an
   attention item appears once.

## 3. Scheduler runs (phase 5)

Use the repository's fake engine for sandboxes. `POST /api/calendar/runs`, then
`GET /api/calendar/runs/:id`: the run used the `calendar-run` toolset, recorded its changes
and rejections, and a second `POST` with nothing changed returns `skipped: unchanged`. Undo
the run and check every moved block is back.

## 4. Privacy (phase 2)

Create a member user and a second employee. Mark a board private, put a Todo on it, and
check as the member and as the non-member employee: no list, search, feed frame, hook,
relation or comment shows it (SC-010). Have a member employee's session read the Todo, then
try `create_note` and `delegate_task` to the non-member: both refused with a reason, and the
refusals are recorded.

## 5. Google (phase 7)

Needs a test Google account and a test OAuth client in production mode. Set the client in
config, `POST /api/calendar/google/start`, open the URL, consent, paste the final address
into `/finish`. Check that the dedicated calendar appears, that a placed block appears in
Google within the sync interval, that moving it in Google pins it here, and that turning a
Google event into a Todo links both ways. Disconnect with `deleteCalendar: true` and check
the calendar is gone.

## 6. Web (phase 4)

Playwright at 390×844 and 1440×900: the day view fits without horizontal scroll (SC-006),
deadlines sit in the strip, a block can be marked done in under 3 taps from home, and the
desktop week view drags a block to a new time and pins it.
