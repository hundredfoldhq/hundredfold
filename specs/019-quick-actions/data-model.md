# Data model: quick actions

## In the files

```yaml
# org/platform/department.yaml
quickActions:
  - name: Merge PR
    icon: pull-request
    message: |
      Merge the pull request for this Todo, then watch the build on the main branch until it passes.
    showIn: [in_review]          # backlog, executing, blocked, in_review, done
    needsPullRequest: true       # default false
    to: tomas                    # default: the Todo's agent
    askFirst: true               # default false: sent at once
    off: true                    # default false
projectQuickActions:
  prj_0123456789ab:              # Integrations (a comment by hand; Settings does not keep comments)
    actions:
      - name: Re-run the carrier sync
        icon: refresh
        message: Run the carrier sync again for {{todo.title}}.
        showIn: [in_review, done]
    turnedOff: [Write a plan first]
```

An agent's own file has `quickActions` alone. Settings writes a default as an absent key.

| Field | Rule |
|---|---|
| `name` | 1 to 40 characters on one line, trimmed. Its key is NFKC, lower case, and is unique in the place |
| `icon` | One of the fixed set in `quick-actions/icons.ts`. Unknown: the general icon, with a note in Settings |
| `message` | 1 to 4,000 characters. Placeholders: `todo.id`, `todo.title`, `todo.department`, `todo.project`, `pr`. Any other `{{…}}` is unusable |
| `showIn` | At least one status. `cancelled` is unusable |
| `to` | An agent's name. That they exist and may take the Todo is judged for each Todo, not here |
| A key that is not listed | Kept, and named in Settings. It does not make the action unusable |

The first of two with the same key is used and the second is unusable. So is everything after the 30th. An unusable action that has a
readable name still replaces its department's (spec, "Which actions a Todo offers"). A `projectQuickActions` key that is no project of
this department is ignored and named in Settings.

## Resolving a list

```
board      = department and project of the root Todo
project    = the project's actions that are on
department = the department's actions that are on, minus those turned off or replaced by the project
agent      = the assigned agent's actions that are on          (none for a person, nobody, or a system agent)
list       = project, department, agent; each filtered by the Todo's status; places the caller may not read left out
```

"Replaced" is judged on names before status and usability. A project's action that is off replaces nothing.

Each entry then gets its recipient, the pull requests, `unavailable` or null, `asks` with its reasons, and `shown` (research R6).

| `asks` reason | When |
|---|---|
| `setting` | `askFirst: true` |
| `changed` | The form is not the one this person last approved, or they have approved none, or it showed again in a project that hid it |
| `several_pull_requests` | It uses the pull request and the Todo has more than one |

| `unavailable` code | When |
|---|---|
| `needs_agent` | It goes to the Todo's agent and there is none |
| `needs_pull_request` | It is set to need one, or uses `{{pr}}`, and there is none |
| `recipient_unknown` | The named agent does not exist or is a system agent |
| `recipient_refused` | They may not hold this Todo: `holdRefusal`, then `dispatchRefusal` with the operator as starter |
| `cannot_start` | They have no chat on it, and a new one cannot start: the engine is missing, the engine and model are refused, or none of the Todo's skills is installed. The message is the gateway's own |
| `unfinished` | The same action is still waiting or working on this Todo |

## In the database

Two additive tables, registered like the project tables (`work-items/migrate.ts:518`, `:574`). An older build ignores both.

```sql
CREATE TABLE IF NOT EXISTS quick_action_runs (
  id              TEXT PRIMARY KEY CHECK (id GLOB 'qar_[0-9a-f]*' AND length(id) = 16),
  work_item_id    TEXT NOT NULL REFERENCES work_items(id),
  place_kind      TEXT NOT NULL CHECK (place_kind IN ('department', 'project', 'agent')),
  place_id        TEXT NOT NULL,        -- department slug, project id or agent name
  place_person    TEXT,                 -- a personal agent's person
  name            TEXT NOT NULL,
  name_key        TEXT NOT NULL,
  icon            TEXT NOT NULL,
  template        TEXT NOT NULL,        -- the message before placeholders
  facts           TEXT NOT NULL,        -- JSON: { title, status, department: slug|null, ownDepartment?, project: id|null, pr: url|null }
  note            TEXT,
  recipient       TEXT NOT NULL,
  used_by         TEXT NOT NULL,        -- '@operator' or 'user:<id>'
  request_key     TEXT NOT NULL,        -- the client's, one for each press
  session_id      TEXT,
  queue_item_id   TEXT,
  attempt_token   TEXT,
  follows         TEXT CHECK (follows IN ('terminal')), -- the engine runs it by itself; no attempt has it
  missed          INTEGER NOT NULL DEFAULT 0, -- sweeps in a row that found nothing to wait for
  state           TEXT NOT NULL CHECK (state IN ('waiting', 'working', 'replied', 'not_finished')),
  reason          TEXT,                 -- not_finished only
  reply_message_id TEXT,
  closed_by       TEXT,                 -- who closed the Todo during the run, when it was not the operator
  created_at      TEXT NOT NULL,
  started_at      TEXT,
  ended_at        TEXT,
  seen_at         TEXT,
  UNIQUE (work_item_id, request_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_qa_runs_open ON quick_action_runs(work_item_id, place_kind, place_id, name_key)
  WHERE state IN ('waiting', 'working');
CREATE INDEX IF NOT EXISTS idx_qa_runs_todo ON quick_action_runs(work_item_id, created_at);
CREATE INDEX IF NOT EXISTS idx_qa_runs_session ON quick_action_runs(session_id) WHERE state IN ('waiting', 'working');

CREATE TABLE IF NOT EXISTS quick_action_approvals (
  person     TEXT NOT NULL,             -- as used_by
  place_kind TEXT NOT NULL,
  place_id   TEXT NOT NULL,
  name_key   TEXT NOT NULL,             -- '' for a project's list of what it hides
  value      TEXT NOT NULL,             -- JSON: the approved form, or a list of name keys
  at         TEXT NOT NULL,
  PRIMARY KEY (person, place_kind, place_id, name_key)
);
```

Names of departments and projects are never stored: `facts` and `place_id` hold references, looked up for each reader (FR-036). The message is
put together from `template`, `facts` and `note` when somebody reads it. The reply is a reference too: its chat decides who may read it.

## A run's life

```
waiting ──turn starts──▶ working ──turn ends──▶ replied
   │                        │
   │                        ├─ failed, stopped ──▶ not_finished
   │                        └─ cut off, carried on ──▶ working again, in the next turn
   ├─ taken in by the engine after its turn ──▶ working (Claude), or not_finished (no way to follow it)
   └─ removed from the queue, refused, chat gone ──▶ not_finished
```

A `working` run whose chat is waiting for a usage limit is shown as `waiting`. That is worked out when it is read, not stored.

| `reason` | From | Written by |
|---|---|---|
| `failed` | The turn ended with an error, among them one that could not begin and a login that is signed out. The error is shown, scrubbed as it is in the chat | The settle listener |
| `stopped` | The turn or the chat was stopped, or a restart cut the turn off and nothing carried it on | The settle listener for a running turn; `checkRuns` in the stop route for a message still waiting; the sweep after a restart |
| `removed` | Its queue row was cancelled, or the chat was reset, archived or deleted before the reply | `checkRuns` in the reset, archive and delete routes; the sweep for any other |
| `not_delivered` | The outbox gave up, the recipient is not allowed on the Todo any more, or the chat's engine is gone | The request itself when the start fails; the sweep for the rest |
| `not_followed` | The message arrived as the turn ended, on an engine whose own turns the gateway cannot follow. The run says that it arrived but its answer cannot be shown | The call in `steered-deliveries.ts` |
| `lost` | Nothing is waiting or under way, and no ending was seen | The sweep |

`checkRuns(sessionId)` is the sweep for one chat, without the second look where the state is certain (research R2). Archiving a chat ends a run only when
no turn of its own is under way and it has no receipt, so a merge that closed its Todo reads as `replied`.

An end is written once: a run in `replied` or `not_finished` never changes state again, and its message is never run after that (research R2). `closed_by` is set when the Todo's move to done names an actor that
is not the operator while a
run is `working`.

## Event

`quick_action_run` joins `work-items/event-log.ts`, with detail `{ run }` and nothing else. One is written, with the run. Its state is read from the run.
It bumps the Todo's version. A later change of state sends the Todo's usual `company:changed` frame, which names the id alone.

## Read shapes

**On a Todo for the board and its page** (not for a session): the latest run, while it is unfinished or not seen.

```json
"quickAction": { "run": "qar_…", "state": "working", "name": "Merge PR", "recipient": "tomas", "at": "…" }
```

`name` and `recipient` are null for a reader FR-036 does not show the action to.

**A run**: `{ id, state, reason, createdAt, startedAt, endedAt }` for any reader of the Todo, and for a reader of its place also
`{ name, icon, place, message, note, recipient, usedBy, sessionId, reply, closedBy }`. `reply` is null when they may not read the chat.
