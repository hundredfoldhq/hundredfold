Contributor notes. For how to use this, see [Board hooks](../board-hooks.md).

# Board hooks

Board hooks are configurable, asynchronous reactions to Todo board events. When a
Todo is created, changes status, is assigned, delegated, dispatched or commented on,
every enabled hook whose matcher fits runs its actions: spawn a session for a named
agent, run a command, and/or post a connector message. Each firing is recorded in
a run log that the dashboard's **Hooks** page shows.

Not to be confused with `gateway/hook-registry.ts` / `hook-endpoint.ts`, which relay
Claude Code's own tool hooks (SessionStart, Stop, ...). Board hook code lives in
`packages/hundredfold/src/board-hooks/` and its tables are prefixed `board_hook_`.

## Guarantees

- **Fire-and-forget.** A board write never waits on a hook. Events are taken off the
  write path on `setImmediate`, after the write has returned. There is no hook
  timeout: a command that hangs stays `running` in the log until it exits or the
  gateway stops. Commands run in their own process group, which a graceful gateway
  stop terminates; after a hard kill they keep running, and their rows are marked
  `interrupted` at the next start.
- **Failures never touch the move.** Any error inside matching, payload building or an
  action is caught and recorded on the run row. Nothing is retried.
- **Committed writes only.** An event is dispatched only if its `work_item_events` row
  still exists when the queue drains, so a write rolled back by an enclosing
  transaction fires nothing.
- **Loop guard.** A board event caused by a session that a hook spawned (or by any
  descendant of one) does not fire any hook already in that session's hook chain,
  unless the hook sets `allowReentry: true`. Chains are capped at `MAX_HOOK_CHAIN`
  (5) hooks even with re-entry allowed.
- **Hot reload.** Hooks are read from the live config on every event, so an edit to
  `config.yaml` applies to the next event with no restart.

## Configuration

```yaml
hooks:
  - name: review-merge            # unique, [a-z0-9-]+, max 64 chars
    enabled: true                 # default true
    event: todo.status_changed    # one event or a list
    match:                        # every field optional; fields AND together,
      from: executing             #   a list inside one field is any-of
      to: in_review
      department: platform
      label: auto-merge           # the Todo carries (any of) these labels
      assignee: senior-developer  # current assignee; "operator" matches the operator
      actor: [operator, employee] # operator | system | employee | <employee slug>
      reviewAddressee: operator   # operator | employee: who the Todo's review is addressed to
      level: top                  # top | sub: a Todo of its own, or a sub-task
    allowReentry: false           # default false; see "Loop guard"
    action:                       # at least one of spawn / command / notify
      spawn:
        employee: merger
        prompt: "{{todo.id}} moved {{from}} -> {{to}}. Merge {{prUrl}} if green."
        effortLevel: medium       # optional; also engine, model
      command:
        run: ./scripts/on-review.sh   # run with /bin/sh -c
        cwd: /srv/work                # optional; default the instance home
      notify:
        connector: telegram
        channel: "123456"
        thread: null                  # optional
        text: "{{todo.id}} is waiting on you: {{todo.title}}"
```

A malformed hook never stops `config.yaml` from loading and never takes the other
hooks down: it is skipped, logged once as a warning, and listed in the `problems` of
`GET /api/hooks`. `PUT /api/config` does not reject it either.

### Events

| Event | Fires when | Source row (`work_item_events.kind`) |
|---|---|---|
| `todo.created` | a Todo is created | `created` |
| `todo.status_changed` | its status changes | `status_change`, `escalated` (when it carries a `to_status`) |
| `todo.assigned` | its assignee changes after creation | `note` with `detail.assignee`, or `metadata_edited` whose `detail.updatedFields` includes `assignee` |
| `todo.delegated` | a session is delegated onto it | `session_linked` with `detail.via: "delegation"` |
| `todo.dispatched` | the dispatcher or board walk starts it | `session_linked` with `detail.via: "dispatch"` |
| `todo.commented` | a comment is added | `comment_added` |
| `todo.session_detached` | the operator detaches a session from it | `session_detached` |
| `todo.session_reattached` | the operator re-attaches it | `session_reattached` |
| `todo.scheduling_changed` | its scheduling is edited: an estimate, a fixed time, auto-scheduling, a daily cap, its start or due date, or whether a date is a whole day; a dispatch scheduled for later writes the start date, so it counts when it changes that date | `metadata_edited` whose `detail.updatedFields` includes one of those fields; `dispatch_scheduled` when it changed the start date; `dispatch_schedule_cancelled` when an early start cleared it |

An edit that changes the assignee and the scheduling together fires both `todo.assigned` and `todo.scheduling_changed`.
`todo.scheduling_changed` is a Todo event like the rest: the payload and the private-board rules are the ones below.
The calendar's own events are in "Calendar events".

`session_linked` rows without `detail.via` (older rows, other link paths) fire nothing, and so do `delegation_landed` rows (a brief that landed in a session already linked to the Todo, where no link changed).

Closing a Todo together with its open sub-tasks writes one status change for each of them, so a hook on `to: done` fires once
per Todo closed. `level: top` keeps it to the one that was closed. The level is the Todo's place when the event was written, so
moving it under or out from under a parent afterwards changes nothing. With `department` as well, a sub-task closed with a parent
in another department matches no `level: top` hook: the parent is in the wrong department and the sub-task is not at the top.

### Templates

`{{path}}` is replaced by the payload value at that dotted path (`{{todo.title}}`,
`{{to}}`, `{{actor.employee}}`). Objects and arrays render as JSON; a missing path
renders as an empty string. There is no logic. `{{payload}}` renders the whole payload
as JSON. A spawn prompt always ends with the full payload in a fenced `json` block,
whatever the template says. A spawn with no `prompt` uses a default that names the
hook and the event. The prompt reaches the agent as plain
text, apart from a slash command the template itself starts with.

## Example: review, merge and close

A hook on `to: in_review` with a label can start a reviewer that checks the Todo's
pull request, merges and deploys it, and closes the Todo. The reviewer is an agent
whose YAML says `closeTodos: true` (see "Closing Todos" in the org docs); without that
grant its `update_work_item { status: "done" }` is refused like any other agent's, unless
it owns an `executing` or `blocked` Todo above the one it closes (the ancestor-owner close, which
needs no grant; see "Closing Todos"). Even with the grant, a close is accepted only from
`in_review`: a Todo in any other open status is refused until it has been moved there.

```yaml
# employee: org/ops/release-reviewer.yaml
name: release-reviewer
displayName: Release Reviewer
department: ops
rank: senior
persona: >
  You review a finished Todo's pull request. If the checks are green and the
  change does what the Todo asks, merge it and deploy it. Then close the Todo.
  If anything is wrong, say what in a comment and leave the Todo where it is.
closeTodos: true
```

```yaml
# config.yaml
hooks:
  - name: review-merge-close
    event: todo.status_changed
    match:
      to: in_review
      label: auto-close
    action:
      spawn:
        employee: release-reviewer
        prompt: >
          {{todo.id}} moved {{from}} -> {{to}}. Check {{prUrl}}: CI green and the
          change matches the Todo. If so, merge it, deploy it, and close the Todo
          with update_work_item { id: "{{todo.id}}", status: "done", note: "<what
          you merged and deployed>" }. Otherwise comment with what is wrong.
```

The reason in `note` is required and is posted on the Todo as `Closed as done by
release-reviewer. Reason: …`.

## Payload

```jsonc
{
  "version": 1,
  "fireId": "bhf_…",               // one per (event, hook)
  "hook": "review-merge",
  "event": "todo.status_changed",
  "eventId": "wie_…",              // the work_item_events row
  "at": "2026-01-01T12:00:00.000Z",// the event row's created_at
  "todo": {
    "id": "ACM-12", "title": "…", "status": "in_review", "department": "platform",
    "project": { "ref": "platform:website", "name": "Website" }, // the top-level Todo's, else null
    "labels": ["auto-merge"], "assignee": "senior-developer",
    "parentId": null, "rootId": "ACM-12", "childIds": ["ACM-13"],
    "reviewAddressee": { "kind": "operator" },  // or { "kind": "employee", "employee": "…" }
    "url": "/todos/ACM-12"
  },
  "from": "executing",             // status events only, else null
  "to": "in_review",
  "actor": {
    "raw": "session:…",            // as recorded on the event row
    "kind": "employee",            // operator | employee | system
    "employee": "senior-developer",// when known
    "sessionId": "…"               // when the actor was a session
  },
  "text": "…",                     // the comment body, or the note on the event; else null
  "prUrl": "https://github.com/o/r/pull/1", // first PR link found, else null
  "sessionId": "…",                // delegated/dispatched: the linked session
  "chain": ["review-merge"]        // hooks upstream of this event, oldest first, then this hook
}
```

`todo.reviewAddressee` says who the Todo's `in_review` is addressed to: the parent's owner
(`{ "kind": "employee", "employee": … }`) when the Todo has a parent owned by an agent
in the org and that parent is `executing` or `blocked`, otherwise the operator. It is computed when the
event fires. A hook meant for the operator's desk can add `match: { reviewAddressee: operator }`
to skip reviews that belong to a parent's owner; a hook without the field fires as before.

`prUrl` is the first GitHub pull-request URL found in, in order: the event's text,
the Todo's latest 20 comments (newest first), the Todo body.

`actor` is who made the write. For a comment it is the comment's author and
authoring session. For `todo.created` the event row records only the source kind
(`human`, `session`, `delegation`, …), so the creator comes from the Todo itself:
`operator` for an operator's Todo, otherwise the creating session named in its
`sourceRef` (`session:<id>:…`, `delegate:<id>:…`) and that session's agent. A
`todo.dispatched` actor is whoever asked for the start (`operator`, the session, or
`board-walk`). A session with no agent, and every other source, is `system`.

A Todo an agent closed with `asOperator`, on the operator's word in a chat the
operator opened with it, is the operator's close: `kind` is `operator`, and `employee`
names the agent that carried it out. `match: { actor: operator }` matches it, and so
does `match: { actor: <that agent> }`.

## Loop guard

A hook's `spawn` action starts its session with provenance `source: "hook"`,
`sourceRef: "hook:<fireId>"`. The run row for that fire records the chain:
the event's upstream chain plus this hook (the same value as `payload.chain` and
`HUNDREDFOLD_HOOK_CHAIN`).

When an event's actor resolves to a session (see `actor` above), the dispatcher walks that session and its
`parentSessionId` ancestors (at most 10 levels). Every ancestor with `source: "hook"`
contributes the chain stored on its run row; the union is the event's upstream chain.
`from`/`to` are null on non-status events, and a `from`/`to` matcher never matches them.

A hook whose name is in the chain is skipped unless `allowReentry` is set, and every
hook is skipped once the chain holds `MAX_HOOK_CHAIN` names. Skips are logged as
`suppressed` runs so a hook that "did not fire" can be explained.

A close made by a `closeTodos` agent fires `todo.status_changed` with `from:
in_review`, `to: done`, which a hook matching `to: in_review` does not match, so the
example above does not trigger itself. A hook that matches `to: done` does fire on it,
with the closing agent as the actor.

Limits: a `command` action's own API calls carry no session, so they are not
chain-tracked; its environment carries `HUNDREDFOLD_HOOK_CHAIN` for scripts that want to
guard themselves. Moves the gateway derives on its own (the reconciler, park expiry)
carry no session either, even when a hook session's work caused them. `notify`
cannot write to the board. Nothing caps how many hooks fire at once: a cascade that
closes many Todos fires a hook for each.

## Private boards

A hook gives a Todo to whatever it runs, so on a [private board](../private-boards.md) it may only give
it to someone on that board:

- A `spawn` whose agent is a member of the board runs. Its prompt starts with the private-board
  notice.
- A `command` or `notify` action never runs: it would carry the Todo outside the board. A `spawn`
  with no agent, or one who is not on the board, does not run either.
- On a personal board no hook does anything.

What is held back leaves no run row, since the log would name the Todo. A hook that seems not to
fire on a private board is this rule, not a fault.

## Calendar events

A calendar has no Todo to name, so its events have their own payload and their own run log. They fire unless
`calendar.enabled` is `false`, and are heard once where a change set commits (or, for the last two, where the placer finds
the at-risk list changed or a Google sync brings changes in), on the next turn of the loop like every hook.

| Event | Fires when | Carries |
|---|---|---|
| `calendar.time_off_changed` | Days off (an all-day busy block), a Block time or a day override is added, changed or removed | `busy` and `override` entries |
| `calendar.busy_changed` | an Unavailable or a Fixed event (a timed busy block that is not a Block time) is added, changed or removed | `busy` entries, each with its `kind` (`unavailable`, `block` or `event`) and never its note |
| `calendar.block_changed` | a work block is pinned, unpinned or moved by anyone but the placer | `block` entries, each with `ops` (`pinned`, `unpinned`, `moved`) and, for a move, `from` |
| `calendar.synced` | a Google sync brought changes in | none |
| `calendar.at_risk_changed` | a Todo entered or left the at-risk list (`at_risk`, `will_miss`) when the calendar was placed | `deadline` entries with `from` and `to` |

The placer's own writes fire nothing (they follow every change), and neither does anything a board member does, nor
what the placer or a scheduler run then does for a member's change alone. What a member does in their own Google
Calendar is the member's doing too, though its `actor` is `google`. An instance owner is the operator, not a member.

```jsonc
{
  "version": 1, "fireId": "chf_…", "hook": "tell-me", "event": "calendar.block_changed",
  "eventId": "chg_…", "at": "2027-01-04T09:00:00.000Z",
  "owner": "@operator",              // whose calendar: @operator or user:<id>
  "actor": { "raw": "session:…", "kind": "employee", "employee": "…", "sessionId": "…" },
  "summary": "1 work block change",  // counts only, never a title
  "changes": [{ "entity": "block", "blockId": "blk_…", "ops": ["moved"], "todoId": "ACM-12", "title": "…",
                "start": "…", "end": "…", "from": { "start": "…", "end": "…" }, "pinned": false,
                "reason": "…", "private": false }],
  "chain": ["tell-me"]
}
```

`match` has one field that fits: `actor`. Any other match field describes a Todo, so a hook that sets one never
matches a calendar event (and the config check says so for a hook that only subscribes to calendar events). Templates
work as for a Todo's events: `{{owner}}`, `{{summary}}`, `{{changes}}`. A `command`'s `HUNDREDFOLD_HOOK_TODO_ID` is empty.

**Private boards.** A calendar holds every Todo of its owner, and a hook is the instance's, so each hook is told what it
could be given on a Todo's own event. A Todo on a private board is named (`todoId`, `title`, `reason`) only to a hook
whose one action is a `spawn` of an agent who may be given that Todo, and its prompt starts with the private-board
notice; to every other hook that block is busy time (`"private": true`, with its times and nothing else). A
`deadline` entry for a Todo the hook may not be given is left out, and an `at_risk_changed` left with no entry fires
nothing. A scheduler run's own words (a block's `reason`) go through the same check as on the calendar's reads and are
left out when the run's session was shown anything private. On a personal board nothing is ever named. A session that is
given a private Todo is marked with its board from the start, as one that reads it is ([private boards](../private-boards.md)).

**Members' calendars.** Only its owner may open a calendar, and a hook is the operator's. So of a calendar that belongs
to a member a hook is told whose it is, which event it was and how many changes there were (`summary`), whoever or
whatever made them, and `changes` is always empty: no block times, Todo titles, busy times, days off or reasons,
whatever board the Todo is on. The operator's own calendar is told in full, as above, and so is the calendar of an
instance owner's account, who is the operator.

**Loop guard.** The same chain as for a Todo's events. The payload's `actor` names the session that made the write, so
the hook that started it, and every hook upstream of it, is `suppressed` for that event, and a loop of several hooks
ends the same way. What follows from such a write by itself is guarded too, though its `actor` is the placer or a run:
a Todo entering or leaving the at-risk list, and what a scheduler run does to blocks and estimates, count as made by
everyone whose changes they settle. The Todos a repeating Todo makes, and those the calendar skips, count as made and
closed by whoever last set it to repeat, or, on a member's calendar, by the member. That is kept (`calendar_causes`) until a repair or a run has settled them, so it
outlives a restart, a repair that fails and a run that comes to nothing.

**Run log.** The Hooks page and `GET /api/hooks/runs` list these runs with the Todo hooks' own. Table `calendar_hook_runs` (there is no `todo_id` to put in `board_hook_runs`): `id` (also the fire id, `chf_…`),
`hook_id`, `event`, `owner`, `action`, `status`, `chain`, `started_at`, `ended_at`, `error`, and `payload_digest`, a
fingerprint of what the hook was sent, so the log holds no title. Rows older than 30 days are pruned at write time,
and rows still `running` from a previous process are marked `interrupted` at start.

### Notifications

Block-start notifications and the daily plan (FR-037) are not hooks. They are off for every calendar until its owner
turns them on in its config file (`notify: { blockStart, leadMin, dailyPlan }`), and with them off, or the calendar
off, nothing is scheduled and nothing is sent. A notice goes to its calendar's owner only: to their open web app and,
for the operator's calendar alone, through the operator's connector. The web app shows it as a browser notification
where that is allowed, else as a notice in the app; the mobile shell also sets each one on the phone ahead of time, so it
arrives with the app in the background (see [On the phone](../calendar-notifications.md)). The daily
plan goes out when the owner's working day starts, in the owner's time zone; a block start goes out `leadMin` minutes
before it. What was told is kept, so a restart, or a block placed again at a time it was told for, does not tell twice.
Someone who has only the app is told when it is open: a notice that fell due while it was shut is shown when they open
it, if a block has not started or the working day began less than an hour ago. A message the operator's connector did
not take is sent again after 15 seconds, then at longer intervals, for as long; the notice in an open app does not wait
for it. With no operator channel set up, or `notifications.events.calendar: false`, the operator has the app alone too.

## Actions

- **spawn**: `spawnSession` in-process with the rendered prompt, the configured
  employee/engine/model/effortLevel, no parent session (a hook session's callback
  must not wake the actor's session), hook provenance and the title `Hook <name>: <Todo id>`. Run outcome:
  `ok` with the session id, or `error`. The session is linked to the Todo that fired the hook as a
  consultation (`session_linked`, `role: "consult"`, `via: "hook"`, `hook: "<name>"`, actor `hook:<name>`), so
  the Todo's session list and the session's inspector name each other. A consultation is never the Todo's
  executor: it does not derive `executing`, take Dispatch's place or make its agent the Todo's owner. A
  link the gateway refuses (a department-scoped agent on another department's Todo) is logged and
  leaves the session running unlinked. A `via: "hook"` link fires no hook. While it only consults, a hook's session is
  not its agent's session on the Todo: a later delegation or mention starts the agent a session of their
  own. If the session starts the Todo itself (its agent is the assignee and it moves the Todo to `executing`),
  it is relinked as `execute` and counts as that agent's session and as the Todo's executor. The hook's link
  does not hold the session: if it starts a different Todo of its agent's, the link moves there. The first
  Todo then keeps the `session_linked` event but no longer lists the session.
- **command**: `/bin/sh -c <run>`, payload JSON on stdin; environment is the
  scrubbed child env plus `HUNDREDFOLD_HOOK_NAME`, `HUNDREDFOLD_HOOK_EVENT`, `HUNDREDFOLD_HOOK_FIRE_ID`,
  `HUNDREDFOLD_HOOK_TODO_ID`, `HUNDREDFOLD_HOOK_FROM`, `HUNDREDFOLD_HOOK_TO`, `HUNDREDFOLD_HOOK_ACTOR`,
  `HUNDREDFOLD_HOOK_CHAIN` (comma-separated) and `HUNDREDFOLD_HOOK_PAYLOAD` (the JSON, omitted when
  it is over 64 KB; stdin always carries it). `HUNDREDFOLD_HOOK_ACTOR` is the actor's
  agent when there is one, else its kind, so an operator's close an agent
  carried out reads as that agent: a script that tells the operator apart reads
  `actor.kind` from the payload instead. The command
  passes the gateway's command policy first; a refused command is an `error` run.
  Outcome: `ok` on exit 0, `error` otherwise, with the exit code and the redacted
  last 4 KB of stdout+stderr.
- **notify**: the configured connector's `sendMessage`, text rendered and redacted.

Each action of a firing is its own run row, so a hook with `spawn` and `notify`
writes two rows sharing one `fireId`. A hook whose payload could not be built is
logged as an `error` run with action `none`.

## Run log

Table `board_hook_runs` in the gateway database:

| column | |
|---|---|
| `id` | `bhr_…` |
| `fire_id` | shared by the actions of one firing |
| `hook`, `event`, `event_id`, `todo_id` | what fired, on what |
| `action` | `spawn` / `command` / `notify` / `none` (suppressed) |
| `status` | `running` / `ok` / `error` / `suppressed` / `interrupted` |
| `session_id`, `exit_code`, `error`, `output` | outcome |
| `payload`, `chain` | JSON |
| `started_at`, `finished_at`, `started_ms` | |

Retention: rows older than 30 days, and rows beyond the newest 10,000, are pruned at
most once an hour, at write time; `running` rows are never pruned. A hook session
whose run row has been pruned is no longer loop-guarded (a warning is logged). At gateway start, rows still `running` from a
previous process are marked `interrupted`.

## API (operator only)

- `GET /api/hooks` → `{ hooks: [{ name, enabled, events, match, actions, allowReentry, lastFiredAt, lastStatus }], problems: string[] }`.
  `actions` summarises each action (`{ kind: "spawn", employee }`, `{ kind: "command", run }`, `{ kind: "notify", connector, channel }`).
  `lastFiredAt` and `lastStatus` are the hook's newest run, on a Todo or a calendar event.
- `GET /api/hooks/runs?hook=&status=&todo=&limit=&before=` → `{ runs: HookRun[], nextBefore: string | null }`,
  newest first, `limit` default 50, max 200, `before` a run id cursor. List rows omit `payload` and `output`.
  Runs on Todo events and on calendar events are one list, in start order (a Todo's run first when two started in the
  same millisecond, then in the order written), and `before` pages across both. Each row says which it is (`kind`:
  `todo` or `calendar`); a calendar run has `owner` (whose calendar), an empty `todoId` and no session. `todo=` lists
  only a Todo's runs. Of a member's calendar a row says whose it is, which event and which hook, and no more than the hook
  was told (C41): a failed action's message is not shown for it.
- `GET /api/hooks/runs/:id` → `{ run: HookRun }` with `payload` and `output` (both null for a calendar run, which keeps
  only a fingerprint of what was sent).
- `POST /api/hooks/:name/enabled` `{ enabled: boolean }` → `{ ok: true }`. Edits that hook's
  `enabled` key in `config.yaml` in place (comments preserved) and reloads config.

The gateway broadcasts `hooks:run` `{ id, hook, status }` whenever a run row is
written or finished; the web client refetches on it.

## Out of scope for the first cut

- Creating or editing hooks from the dashboard: `config.yaml` is the source; the page
  can only toggle `enabled`.
- Time-based events (a Todo sitting in a status for N hours). Hooks fire on changes, not on the clock; the calendar's
  block starts and daily plan are its own notifications (see "Notifications"), not events a hook can subscribe to.
- Retries.
