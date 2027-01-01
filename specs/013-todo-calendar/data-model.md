# Data model: Calendar and Auto-Scheduling for Todos

Every table below is a new side table: a DDL constant in `G/calendar/schema.ts` (or
`G/accounts/` for the board tables), registered in `REQUIRED_TABLE_SQL` and appended to
`V2_ADDITIVE_TABLES` in `G/work-items/migrate.ts`, with a frozen-shape test and a boot
row-soundness check. No existing table changes shape. No foreign keys to `work_items`
(the `todo_people` precedent): a Todo id is plain text, and readers tolerate a missing Todo.

Conventions:
- **owner**: a person slot, `@operator` (the operator's calendar, signed in or not) or `user:<id>`.
  *(Proposed, call C78: `@operator` is the account chosen as the operator's, and the gateway's own
  token. Another owner account holds only its `user:<id>`.)*
- **instants**: ISO-8601 UTC text, minute precision, multiples of 5 minutes for placed blocks.
- **zones**: IANA names. **dates**: `YYYY-MM-DD` in the owner's zone.
- **json** columns hold small validated documents; their shapes are below.

## Per-user settings

### `calendar_owners`
| column | type | notes |
|---|---|---|
| owner | text PK | person slot |
| enabled | int 0/1 | the user turned their calendar on |
| time_zone | text null | null = the instance default (`calendar.timeZone`, else the host's) |
| default_schedule_id | text null | |
| changes_seen_at | text null | when the owner last viewed "what moved" (FR-034) |
| run_requested_at | text null | a trigger arrived during a run; one follow-up run is owed (durable across restarts) |
| created_at, updated_at | text | |

Soundness: `time_zone` is a known IANA zone; `default_schedule_id` names a schedule of the
same owner.

## Todos

### `todo_schedule` (one row per Todo with any scheduling field)
| column | type | notes |
|---|---|---|
| todo_id | text PK | |
| owner | text | whose calendar the Todo is placed on; default: its human assignee, else the board's owner for a personal board, else the operator |
| estimate_min | int null | > 0 |
| estimate_kind | text null | `confirmed` \| `suggested` \| `default` (FR-013) |
| progress_min | int | ≥ 0, default 0 (FR-014) |
| auto_schedule | int 0/1 | default 0 (FR-020) |
| min_chunk_min | int null | null = the config default; ≥ 5 |
| no_chunks | int 0/1 | |
| schedule_id | text null | null = the owner's default schedule |
| deadline_kind | text | `soft` \| `hard`, default `soft` (FR-016) |
| fixed_start | text null | instant (FR-012) |
| fixed_duration_min | int null | required with `fixed_start` |
| series_id | text null | set on occurrences |
| daily_cap_min | int null | at most this much per day (FR-038) |
| updated_at | text | |

Remaining minutes = `max(0, estimate_min − progress_min)`.

### `todo_time_precision`
| column | type | notes |
|---|---|---|
| todo_id | text | |
| field | text | `due` \| `start` |
| date_only | int 1 | row present = the stored instant is a whole day |
| PK (todo_id, field) | | |

Every Todo payload carries the flags as `dueDateOnly` and `startDateOnly`, whatever
`calendar.enabled` says (call C28); each is false when the Todo does not have that date.

Backfill (once, at boot, marker in state): deadlines at `T12:00:00.000Z` or
`T00:00:00.000Z` and starts at `T00:00:00.000Z` written before the feature are flagged
(research R9).

## The calendar

### `calendar_schedules`
| column | type | notes |
|---|---|---|
| id | text PK | |
| owner | text | |
| name | text | unique per owner |
| time_zone | text null | null = the owner's zone |
| weekly | json | `{ "mon": [["09:00","17:30"]], … }`, ranges sorted, non-overlapping |
| created_at, updated_at | text | |

Seeded per owner on enable: "Work hours" (Mon–Fri 09:00–17:30, the default) and "Any time"
(every day 07:00–22:00).

### `calendar_day_overrides` (FR-029a)
| column | type | notes |
|---|---|---|
| owner, date | text | PK |
| kind | text | `start_later` \| `stop_early` \| `block` \| `off` |
| ranges | json | a mask: the parts of the day that stay open, in every schedule; it never adds hours. `start_later` at 11:00 is `[["11:00","24:00"]]`, `stop_early` at 15:00 is `[["00:00","15:00"]]`, `off` is `[]` |
| reason, created_by, created_at | text | |

### `calendar_busy_blocks`
| column | type | notes |
|---|---|---|
| id | text PK | |
| owner | text | |
| title | text null | null = none given: it reads as "Busy" (call C44) |
| start, end | text | instants; all-day blocks cover whole days in the owner's zone |
| all_day | int 0/1 | an all-day busy block is Days off |
| repeat | json null | `{ "freq": "daily"\|"weekly"\|"monthly", "interval": n, "days": [...], "until": date? }` |
| buffer_before_min, buffer_after_min | int null | null = the config's buffers (FR-025) |
| created_by, reason, created_at, updated_at | text | `reason` is the block's note (call C69) when `calendar_busy_kinds` has a row for it, and an earlier release's reason, never shown, when it has none |

### `calendar_busy_kinds` (calls C68, C69)
| column | type | notes |
|---|---|---|
| busy_id | text PK | The busy block. No foreign key: a row without a block is ignored |
| kind | text | `unavailable`, `block` (a Block time) or `event` (a Fixed event). A row says the block's `reason` column is its note. No row: an Unavailable from before kinds, whose `reason` is not a note |

### `calendar_work_blocks`
| column | type | notes |
|---|---|---|
| id | text PK | |
| todo_id | text | |
| owner | text | |
| start, end | text | 5-minute grid |
| source | text | `placer` \| `run` \| `person` \| `fixed` \| `google` |
| pinned | int 0/1 | person, fixed and google-moved blocks are pinned |
| done_min | int | minutes of this block marked done |
| run_id | text null | the run whose words `reason` is; cleared when the calendar, a person or a Google sync writes another over it |
| reason | text | why it is here, one line (FR-039) |
| google_event_id | text null | unused: what has been written to Google is kept in `calendar_google_events` |
| version | int | bumped on every change; written to Google's marker |
| created_at, updated_at | text | |

Invariants: blocks of one owner never overlap each other unless both are pinned (the
conflict is reported); a fixed-time Todo has exactly one `fixed` block.

### `calendar_deadline_states` (FR-032)
| column | type | notes |
|---|---|---|
| todo_id | text PK | |
| owner | text | |
| state | text | `on_track` \| `at_risk` \| `will_miss` \| `missed` |
| shortfall_min | int | for `will_miss`: minutes not placed before the deadline |
| why | text null | the placer's line on the free time before the deadline against the work left (FR-033), so the Todo can show it without placing again |
| since | text | |
| told_state, told_at | text null | the last state the owner was told about (FR-033: once per change) |

State machine: computed, not driven by events. `told_state` advances only after a delivery
succeeds (the "told once" marker is released on failure).

## Repeating Todos

### `calendar_series`
| column | type | notes |
|---|---|---|
| id | text PK | |
| owner | text | |
| board | text | the department occurrences are created on |
| template | json | title, body, priority, assignee, estimate, scheduling fields |
| rule | json | `{ "freq", "interval", "days"?, "monthDay"? }` (FR-040, A8) |
| fixed_time | text null | `HH:MM` in the owner's zone |
| kind | text | `must_do` \| `skippable` |
| stack_limit | int | default 5 (FR-044) |
| lead_min | int | create occurrences this long before their period starts |
| starts_on | text | date |
| ends_on | text null | last date a period may start (FR-048) |
| owed_from | text | date: the earliest period start still owed. The period running when the series is made or resumed; also when a past end date is moved on, or a change clears the problem that stopped it; the day of the change when its rule, first day or kind changes (FR-047, FR-048) |
| paused | int 0/1 | a paused series creates no occurrences (FR-048) |
| ended_at | text null | a deleted series ends; open occurrences stay (edge case) |
| created_by, created_at, updated_at | text | |

### `calendar_series_parents`
The Todo a series makes its occurrences under (G10.2); no row means none. A side table, so `calendar_series` keeps its shape: a home released without it gains the empty table at boot and every repeat reads as before. With a row, the series' board is the parent's board as it is now (its root's department), computed on read, so a parent moved to another board takes the repeat with it; the `board` column keeps what was last saved and is what the series falls back to when the parent is gone.

| column | type | notes |
|---|---|---|
| series_id | text PK | |
| parent_id | text | the Todo each occurrence is made as a sub-Todo of. Closed, gone or unreadable to the owner: the series has a problem (`parent_closed`, `parent_unreadable`) and makes none |

### `calendar_occurrences`
| column | type | notes |
|---|---|---|
| series_id, period_start | text | PK |
| todo_id | text | the occurrence Todo |
| due_at | text | the instant its period ends, which skips, stacks and overdue counts go by; its Todo's due date is the period's last day as a whole day (`todo_time_precision`), the same moment to the placer |
| kind | text | the series' kind when it was made; changing the series does not change it (FR-047) |
| outcome | text null | `done` \| `skipped` \| `skipped_by_person` |
| closed_at | text null | |
| reopened_at | text null | somebody opened its Todo again; the calendar then never skips it by itself |

Rules: must-do occurrences stay open past their period and stack; above `stack_limit` open
ones, no new occurrence is placed and the series is at risk. Skippable: when the next period
starts, an open predecessor is closed `cancelled` with outcome `skipped` (research R10).

## Runs and changes

### `calendar_runs`
| column | type | notes |
|---|---|---|
| id | text PK | |
| owner | text | |
| trigger | text | `hourly` \| `time_off` \| `busy` \| `override` \| `sync` \| `edit` \| `manual` \| `hook` |
| status | text | `skipped` \| `refused` \| `running` \| `applied` \| `failed` \| `interrupted` \| `undone` |
| skip_reason | text null | `unchanged` \| `daily_cap` \| `monthly_cost_cap` \| `concurrency` \| `engine_unavailable` \| `disabled` \| `config_problem` \| `unpriced_model` |
| fail_reason | text null | `deadline` \| `no_submit` \| `session_error` |
| deadline_at | text null | set when `running`; past it the run fails and its session is stopped |
| fingerprint | text | of the inputs FR-053 lists |
| session_id, employee, engine, model, effort | text null | `session_id` is written in the transaction that creates the session, and with `owner` decides who may read it (C38) |
| cost_usd | real null | |
| started_at, ended_at | text | |
| summary | text null | the session's one-paragraph explanation |
| changes | json | applied: `[{op, blockId, todoId, before?, after?, why}]` |
| rejected | json | `[{change, rule, reason}]` |
| at_risk | json | the list left after the run (FR-030) |

Single flight: a partial unique index on `(owner) WHERE status = 'running'`. A submit is
accepted only from the row's session while the row is `running`. At boot, `running` rows
become `interrupted`. The monthly cost cap sums what the owner's runs this calendar month
cost: `cost_usd`, or what the turn ledger (`engine_spend`) has for the run's session when
that is more, because a stopped turn is counted after its run has closed.

### `calendar_run_todos` (FR-078)

| Column | Type | Rules |
|---|---|---|
| run_id | text | A `calendar_runs` id; primary key with `todo_id` |
| todo_id | text | A Todo `calendar_run_context` named to the run |

A run with no row is one from before this was recorded, or that never read its context: what it was shown is not known. Rows are only ever added.

### `calendar_run_words` (FR-078)

| Column | Type | Rules |
|---|---|---|
| run_id | text | A `calendar_runs` id; primary key with `from_run_id` |
| from_run_id | text | An earlier run whose words this one was given |

A run's words can name any Todo it was shown, and any that the runs it was given words of could name, followed back when they are
read. An earlier run's words go to a later run only where the calendar's owner may read every one. Rows are only ever added.

### `calendar_changes` (FR-072)
| column | type | notes |
|---|---|---|
| id | text PK | |
| owner | text | |
| at | text | |
| actor | text | `user:<id>`, `@operator`, `employee:<slug>`, `session:<id>`, `placer`, `run:<id>`, `google` |
| source | text | `web` \| `tool` \| `api` \| `sync` \| `placer` \| `run` |
| entity, entity_id | text | `block`, `busy`, `override`, `todo_schedule`, `schedule`, `series`, `config` (a config file write: the id is the owner, `after` its version), `event` (an external event ignored or unlinked: `calendarId, eventId` with `ignored` or `todoId`, never its title) |
| before, after | json null | |
| reason | text null | |
| undone_by | text null | the change that undid it |

Changes whose actor is not the owner appear in the owner's "recent changes" with undo.

## Google

### `calendar_connections`
| column | type | notes |
|---|---|---|
| owner | text PK | |
| provider | text | `google` |
| account | text | the Google account's address, shown only to its owner |
| dedicated_calendar_id | text null | |
| read_calendars | json | `[{id, name, ignore?}]`; an ignored calendar is read but never blocks time (FR-069) |
| sync_tokens | json | per calendar |
| hide_titles | int 0/1 | FR-062 |
| todo_rules | json | `{calendars, titleTag, board}`: calendars or a title tag whose events become Todos (FR-064); no `board` means the owner's personal board |
| status | text | `ok` \| `auth_expired` \| `error` |
| last_sync_at, last_error, told_error_at | text null | |

Credentials (refresh and access tokens) are in `secrets/calendar/<owner-hash>.json`, never in
the database (FR-067). The instance's client id is in config; its secret is a sensitive
config key, redacted on read and withheld from child processes.

### `calendar_external_events`
| column | type | notes |
|---|---|---|
| owner, calendar_id, event_id | text | PK |
| title | text | readable only by the owner and granted agents |
| start, end | text | |
| all_day, busy | int 0/1 | |
| organizer_self | int 0/1 | the user organises the event |
| attendee_count | int | others invited |
| editable | int 0/1 | derived: `organizer_self`, no other attendees, and a calendar the user owns (from the calendar list, not the event's access role) |
| linked_todo_id | text null | an event turned into a Todo |
| ignored | int 0/1 | "ignore for scheduling" (FR-069) |
| etag, updated | text | Google's, for the later-wins rule |
| buffer_before_min, buffer_after_min | int null | per-event override |

### `calendar_google_events`
What sync has written to Google, and the events linked to Todos.

| column | type | notes |
|---|---|---|
| owner | text | PK with `kind`, `ref` |
| kind | text | `block` \| `fixed` \| `deadline` (Hundredfold's own events) \| `link` (an event turned into a Todo) |
| ref | text | the block id, the Todo id, or for a link `["<calendarId>","<eventId>"]` |
| calendar_id, event_id | text | |
| todo_id | text null | |
| wanted | json | `{title, start, end, allDay}`: what Hundredfold last wanted there. It writes again only when this changes, so an edit made in Google is never written over unless Hundredfold's side changed |
| seen | json | the same shape as last read from Google; an incoming event that differs was changed there |
| dismissed | int 0/1 | a block deleted in Google (its slot is avoided until it is past), or an event unlinked (a rule does not link it again) |

## Privacy

### `board_privacy`
| column | type | notes |
|---|---|---|
| department | text PK | the board's slug |
| private | int 0/1 | |
| personal_owner | text null | set for a personal board; unique |
| changed_by, changed_at | text | |
| created_by | text null | who made it as a board of their own; null for a department made private, never rewritten (C33) |

A personal board is always private (soundness check). A board with no row is not private.

### `board_employee_grants`
| column | type | notes |
|---|---|---|
| department, agent | text | PK |
| granted_by, granted_at | text | |

Members of a private board: users with a `board_members` row on it, agents whose
department is the board, agents granted here, and the scheduler acting for a member.

*(Proposed, calls C81 and C82.)* A personal board's own department counts too: an agent in it is a
personal agent of `personal_owner`, and is on exactly the private boards that person is on. That is
worked out from the roster and `board_privacy` on each request and stored nowhere. No new row here may
name a personal board; those that do keep working until removed.

### `session_requesters`
| column | type | notes |
|---|---|---|
| session_id | text PK | |
| person | text | person slot the session acts for |
| source | text | `started` (a person started it in the app), `connector` (a connector message or voice call: `@operator`), `inherited` (spawn or delegation from a session with a requester), `dispatch` (a Todo's human assignee), `calendar_run` |
| scope_board | text null | null = the requester's full access; set for `dispatch` (the Todo's board) and inherited with the requester |
| created_at | text | |

No row = no requester (cron, hooks, board walk). A session is a member of a private board
if its agent is a member, or its requester is and `scope_board` is null or that board.
Department scope limits a scoped agent's session whatever its requester. *(Proposed, calls C82 and
C84: a personal agent's session acts for its person whatever its row says, and one it starts for an
agent outside the department gets no row.)*

### `session_private_marks` (FR-078)
| column | type | notes |
|---|---|---|
| session_id, department | text | PK |
| first_at | text | |
| last_at | text | The last read of that board; a connector anchor's write window runs from it (C34) |

Written when the gateway returns private-board content to an identified session: a Todo,
comment, attachment, calendar title or brief, or the words on a member's calendar (call C44). Never removed during the session's life.

*(Proposed, call C84.)* A personal agent's session gets its own personal board's mark in the
transaction that inserts the session. No column changes: whether a mark holds a write back or travels
is decided from the agent when asked, not stored.

### `calendar_private_words` (calls C56, C57)
| column | type | notes |
|---|---|---|
| id | text | PK |
| owner | text | The calendar |
| entity, entity_id, field | text | What the words are on: `busy` or `override`, its id (an override's is `owner/date`), and `title` or `note` of a busy block, or the `reason` of an override. Open on purpose: a new field is one entry in `PRIVATE_FIELDS`, not a new column |
| side | text | `live` (what the thing says now), `before` or `after` (what a change's two images left out), `reason` (the change's own reason) |
| change_id | text | Null for `live`, the change for every other side |
| words | text | |
| boards | text | JSON list of the private boards the words came from: the writing session's marks. Only a reader of every one is shown them |
| created_at | text | |

A session carrying private content that gives a title or reason on a calendar others read has them kept here, and the row and
the change log hold null. At most one live row per thing and field, and one held row per change, side and field. Deleting the
thing removes its live rows and leaves the change's `before` rows, which are removed when the change is undone. No existing table
changes shape.

## Hooks

### `calendar_hook_runs`
The sibling of `board_hook_runs` for calendar events with no Todo: `id, hook_id, event,
owner, payload_digest, action, status, chain, started_at, ended_at, error`. `id` is also the
fire id a hook's session carries in its `sourceRef`; `chain` (JSON, the hooks upstream of the
run, oldest first) is what the loop guard reads back from that session, so a hook that
writes to the calendar cannot fire itself again. The digest is of what the hook was sent;
the payload is not kept, so the log holds no title.

### `calendar_notices`
What block-start notifications and daily plans have been told, so a restart or a block
placed again at the same time does not tell twice: `owner, kind` (`block_start`,
`daily_plan`), `key` (`<todoId>|<start>` or the local date), `sent_at`; primary key
`(owner, kind, key)`. Rows older than three days are pruned. One that reached nobody has no row.

### `calendar_causes`
Who is behind what the placer and a scheduler run do, which hooks judge their writes by: `scope` (`repair` or `owed`,
the calendar still owes one for them; `run:<id>`, that run was started for them; `series:<id>`, who last set that
repeating Todo), `owner`, `cause` (JSON, a hook's actor:
ids only), `noted_at`; primary key `(scope, owner, cause)`. A repair's are deleted once it has gone through. A run's move
from `owed` to the run as it starts, go back if it fails, is refused or is cut off, and are pruned after a day. A
series has one, which also holds the hooks above it (`chain`), since it outlives their run log.

## Configuration

Instance (`config.yaml`): `calendar.enabled` (default true, call C51), `calendar.timeZone`,
`calendar.google.clientId`, `calendar.google.clientSecret` (sensitive),
`calendar.maxRunsPerUserPerDay` (default 30), `calendar.runs.monthlyUsdPerUser` (default 10),
`calendar.runs.allowUnpricedModels` (default false, call C37),
`calendar.runs.concurrency` (default 2), `calendar.runs.deadlineMin` (default 15),
`calendar.runs.allowed` (`{engines, models, employees}`; default: only the instance defaults).

Per user: the config file (contracts/config-file.md).

## One operator, personal departments and recurring work (proposed)

Three new tables and no changed one. What each part stores:

| Part | Where |
|---|---|
| The operator's account, who chose it and when, and when that was confirmed (C79) | The setting's own small table, which the calendar's alias brings. Its row stays when the account stops being an active owner, so "never chosen", "unset on purpose" and "no longer valid" can be told apart. `confirmed_at` is null until somebody has been shown what closes, and again whenever the account changes without that |
| Personal agents (C81) | Their files, `org/<personal board>/<name>.yaml`, like any agent's, and new `personal_employees`: `employee` (key), `department`, `person`, `fingerprint` of what the person last saved, `created_at`. Only the person's route writes it |
| Who is behind a session (C85) | New `session_people`: `session_id`, `person`, `added_at`, keyed on the first two. `person` is `user:<id>` whenever the account is known, `@operator` for the gateway's own token and messaging connectors only, `unknown`, or `nobody`. Rows are only added, and who stands for the operator is resolved when read |
| Each choice, confirmation, hand-over, unset and use of `recover` (C79) | New `calendar_operator_events`: `id`, `at`, `kind`, `by`, `account_id`, `detail`. Rows are only added; the setting shows the latest beside who chose and when. Account ids only, no emails. It is not a `calendar_changes` row: every agent reads those for the calendar, they fire hooks and they offer undo, and none of that belongs to who the operator is |
| What Bring over moved (C80) | One `calendar_changes` row: entity `config`, id `bring-over`, `after` the ids by table and what was left, no words. The rule for each table is in personal-department.md, section 2 |
| A repeating Todo that starts its agent (C89) | `autoStart: true` in `calendar_series.template`, beside `assignee`. An older build ignores it, and starts nobody |
| A cron job that keeps no Todo (C90) | `todo: false` on the job in `cron/jobs.json`. Absent means it keeps one. An older build ignores it, and makes one |
