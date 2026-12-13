# Research and decisions: Calendar and Auto-Scheduling for Todos

Each entry: decision, rationale, alternatives. Entries marked **call** were taken without the
operator, on their instruction to act on recommendations; each is reversible and is listed in
plan.md. Desk research on Motion, comparable products and calendar sync was done before the
spec; its conclusions are in the spec's Prior art section.

## R1. Placement algorithm (call C1)

**Decision**: a greedy placer. Todos are ordered by FR-027 (at-risk hard deadlines, then
deadline, then priority, then age); each takes the earliest free slots in its schedule, on a
5-minute grid, in chunks no shorter than its minimum, after its start date, honouring buffers
and the freeze window. Repair mode keeps valid blocks where they are.

**Rationale**: every placement can be explained in one line of the run record ("earliest slot
after Tue 10:30 inside Work hours"), it runs in milliseconds, and the session exists to apply
judgement on top. Comparable products' complaints are about surprise reshuffles, not
sub-optimal packing.

**Alternatives**: a constraint solver (OR-Tools or similar), rejected: a native dependency on
three platforms, opaque results, and the session already adjusts. A model placing everything
(Q4 option B), rejected by the operator's answer.

## R2. No calendar library (call C2)

**Decision**: build the day and week grid in-house on CSS grid with the shared tokens.

**Rationale**: the web app has no calendar, date or drag library (`W/` package.json), the
theme forbids raw `backdrop-filter` outside the shared classes, and a calendar library
brings its own styling that would fight FR-007. The views needed are two (day, week).

**Alternatives**: FullCalendar or react-big-calendar, rejected for styling and bundle size;
HeroUI's date components, possible for the picker only, checked in phase 4.

## R3. Time zones in the browser (call C2)

**Decision**: `@internationalized/date`, already a dependency and unused, for zone arithmetic
(start of day, adding days across daylight-saving changes); `Intl.DateTimeFormat` through
`tzFormatter` for display.

**Alternatives**: date-fns-tz or Luxon, rejected as new dependencies doing the same.

## R4. Agent tools and the manifest budget (call C3)

**Decision**: one config-gated tool, `calendar`, built only when `calendar.enabled` is true,
plus a `calendar-run` toolset served only to scheduler runs.

**Arithmetic** (read from `G/mcp/__tests__/tool-manifest-budget.test.ts`): ceiling
`MAX_MANIFEST_TOKENS = 4760` (:11); recorded totals rpc 4356, pi 4760, openai 4502 (:366);
53 tools (:435). Pi is at the ceiling, so any default-on tool needs the ceiling raised. With
the calendar off the manifest is unchanged: +0 tokens, 53 tools. With it on, the `calendar`
tool is budgeted at **at most 300 tokens on the pi projection**, from precedent: `end_voice_call`
cost 45 (:330) and `move_work_item_department` 98 (:345); a tool with an `op` enum and about
a dozen optional fields lands at roughly 200 to 300. A second budget assertion measures the
belt with the calendar on against `4760 + 300`. The run toolset is not on any belt.

**Alternatives**: extending `edit_work_item` (rung 1), rejected because it taxes every session
on every instance whether or not the calendar is used, and `edit_work_item` would grow by
about 120 tokens with nine fields; a CLI command (rung 2), rejected because sessions of
non-Claude engines and members' requests through employees need a tool; several separate
tools, rejected for cost (each tool pays name and description).

## R5. How the scheduler session is driven (call C4)

**Decision**: the gateway composes the run prompt from the shipped skill
`calendar-scheduler/SKILL.md`, the owner's config file, and the run id. The session runs on
the `calendar-run` toolset only, like the board walk's locked-down session.

**Rationale**: the requirement is "an ordinary session that follows a skill shaped by a
user-editable config file". Reading both files into the prompt keeps that, while the
session needs no file or shell tools and cannot reach anything but the calendar of one owner.
Shipped skills are overwritten on boot, so the user's part lives in the config file, never in
the skill.

**Alternatives**: a session with the skill installed and full tools, rejected: it could read
and write anything, which matters more now that calendars hold private content.

## R6. OAuth without a public address (call C5)

**Decision**: OAuth 2 authorisation-code flow with PKCE, a "Desktop app" client, and the
loopback redirect `http://127.0.0.1` with a fixed path. The browser is sent to Google; after
consent it lands on a page that will not load (or, when the user is on the gateway host
itself, on the gateway's own loopback listener). The user pastes the address from the
address bar into Hundredfold, which exchanges the code. Tokens are stored per owner under
`secrets/calendar/<owner>.json` with mode 0600 and never passed to sessions.

**Rationale**: device flow does not allow Calendar scopes; a web redirect needs a public
https address; paste-back works from a phone on a LAN.

**Alternatives**: a hosted relay, rejected: it is a public service (operator decision, money).

## R7. Google client mode and scopes (call C5)

**Decision**: each instance uses its own OAuth client, set to **production** (unverified).
Users see a one-time "unverified app" screen. Up to 100 users per client. Testing mode is not
supported: its grants expire after 7 days. Scopes: `calendar.app.created` (the dedicated
calendar), `calendar.calendarlist.readonly` (choosing calendars), `calendar.events.readonly`
(reading chosen calendars) and `calendar.events.owned` (editing linked events on calendars
the user owns). The first sync task confirms the set on a test account and falls back to
`calendar.events` only if a linked-event edit is refused. All are sensitive; none is on
Google's restricted list, so no security assessment applies.

**Rationale**: verification of a shared Hundredfold client needs a public site, a privacy
policy and a demo video, and would be a public, legal action for the operator.

## R8. Triggers and board hooks (call C6)

**Decision**: the scheduler's own triggers (time off, busy blocks, overrides, sync changes,
scheduling edits) are built into the calendar and debounced. Board hooks gain events so
users can automate other things: `todo.scheduling_changed` (Todo-bound, logged in
`board_hook_runs`) and `calendar.time_off_changed`, `calendar.busy_changed`,
`calendar.synced`, `calendar.at_risk_changed` (logged in a sibling table, since
`board_hook_runs.todo_id` is NOT NULL and the table's shape is frozen).

**Rationale**: the operator's example ("marking a day as not working calls the scheduler
straight away") must work with no configuration; hooks stay the user's tool.

## R9. Date-only values (call C7)

**Decision**: a `todo_time_precision` side table flags a deadline or start as date-only. A
one-time backfill flags every deadline at exactly 12:00:00 UTC and every start at
00:00:00 UTC, which is what the picker wrote. No `work_items` value is changed.

**Rationale**: rewriting stored instants is irreversible and would move Todos for users in
other zones; a flag keeps each Todo on its calendar day and can be removed.

## R10. Skipped occurrences (call C8)

**Decision**: a skipped occurrence is closed with status `cancelled` by the calendar (a
system actor), and `calendar_occurrences.outcome = skipped` records why. It is shown faded
and never counts as done.

**Rationale**: no new Todo status (statuses are shared across the product and its tools);
`done` would count as done.

## R11. Who may set scheduling fields (call C9)

**Decision**: scheduling fields are content fields: any session may set them (as for dates
today), and board members with the collaborator role may set them on boards they
collaborate on. Start and due dates stay operator-only for members, unchanged.

## R12. Personal boards and the operator (calls C10, C11)

**Decision**: a personal board is a department row with its own prefix, created on the
user's first use, displayed as "Personal" to its owner and "<name>'s board" nowhere else.
Other users' personal boards are filtered out of the operator's lists, search and feeds like
anyone else's. The documentation states that the instance owner can still read the database
on disk: the app enforces privacy between users, not against the person running the host.

## R13. Where warnings go (call C12)

**Decision**: deadline warnings appear in the in-app attention list (new kind `deadline`) for
the Todo's calendar owner; for the operator they also go through `notifyOperatorChannel`
(event `calendar`, mutable like other alert events). Other users get in-app warnings only,
because connectors are configured per instance, not per user.

## R14. What users love and request (call C13)

**Decision**: fold in the scheduling-side items users most love, request or complain about:
re-planning visibly when a plan slips (what moved, re-plan from now), day load against
capacity, why a block is here and why a Todo is at risk, phone actions, block-start and daily
plan notifications (off by default), a daily cap per Todo, pausing and ending a series,
ignoring an event, and sync status on the calendar.

**Rationale**: the highest-voted requests on the public boards read were re-planning after
slips and phone notifications for time blocks; the most repeated complaints were unexplained
moves, silent missed deadlines and stray calendar events.

**Left out**: actual-time tracking against plan (A10) and habit windows (repeating series
cover the need).
