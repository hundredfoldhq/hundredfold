# Usage analytics

Statistics (`/statistics`, in the sidebar) charts what agents used: tokens, sessions, time and messages, filtered by
date, engine, account, model, employee, department and source. The types are in
`packages/hundredfold/src/shared/usage-analytics-wire.ts`.

## What already exists

| Where | What it is |
|---|---|
| `sessions/registry.ts` `recordTurnAccounting` | The one place a turn's cost is recorded. The usage ledger is written in the same transaction. |
| `sessions/turn/accounting.ts` `accountingOf` | Turns an `EngineResult` into what is recorded. Token usage passes through here. |
| `sessions/engine-spend.ts` | Per-turn cost for the allowance meters. No tokens, free turns dropped, pruned at 35 days. Not enough for this. |
| `GET /api/cost/report` | Lifetime cost per employee or per session start day. Not per turn, no tokens. Stays as it is. |
| `engines/claude-turn-cost.ts`, `codex-usage.ts`, `musecode-turn-text.ts`, `opencode-turn.ts` | Each reads its turn's token counts, prices them and drops them. |
| `shared/fallback-chain-wire.ts` | The pattern for a type module the gateway and the web share. |

Tokens were never stored, so token history starts when a gateway first runs this version. The last 35 days of cost are
copied in from `engine_spend`. Sessions and messages have their full history.

## Recording

`turn_usage` (`sessions/usage-ledger.ts`) has one row per turn and model.

- `EngineResult.usage?: TurnTokenUsage[]`, one entry per model that answered, each
  `{ model?, inputTokens, outputTokens, cacheReadTokens?, cacheWriteTokens?, cost? }`. Absent: the engine reported no
  token count. An engine never estimates one.
- The four kinds never overlap. Engines that count cached tokens inside their input subtract them.
- `EngineResult.usage` covers exactly the requests `cost` covers. If a cost is refused because its requests were counted
  meanwhile, so are its tokens. A request whose cost is unknown (a model with no known price) is covered with its tokens
  and no cost: its cost is NULL, which is not free, and the tokens are still counted.
- An entry's `cost` goes on its own row. When no entry has one, the turn's cost goes on the first row.
- A turn with no usage is still one row, with NULL tokens, so the screen can say how many turns are missing.
- `turns` counts gateway turns, because the screen shows it to a person as "turns". The receipt `settleTurn` writes
  records `turns = 1` on its first row, whatever the engine's own turn count (Claude's model requests, say) is.
  Everything else that records writes `turns = 0`: what a turn spent before a usage limit cut it off, a compaction
  run ahead of a turn, and what a Claude session spent between turns. Their tokens, cost and any engine time still
  count. A record with `turns = 0` and no tokens, cost or duration writes no row, and a turn a usage limit refused
  outright spent nothing and records nothing, so its time is not kept either. A turn a usage limit cut off and
  another engine finished, or the same engine finished once the limit lifted, is one turn in all, with each engine's tokens on its own rows. A turn a usage limit stopped that then ends
  with no answer (the wait timed out, or the account has no balance) has no receipt with accounting, so what it spent
  is in the ledger and the turn is not counted. `sessions.total_turns` and `unpriced_turns` keep their own counts and
  do not follow this one.
- `duration_ms` is the time the engine's `run()` took, measured by the gateway where it calls the engine
  (`EngineResult.runMs`; an engine's own `durationMs` is not used). Waiting in a queue or for a usage limit to lift is
  not in it, and a turn that ran on a fallback engine has its time on that engine's row. Work recorded between turns
  (what a Claude session spends while no turn runs) has no duration.
- `at_ms` is when the turn was recorded, which is when it ended.
- What a usage limit cuts off is recorded wherever in the turn it happens: the first attempt, a fallback that is limited
  too, a retry that finds the limit still up.
- Codex reports its thread's running counters, so a turn is their growth. Both engines count on from the thread's
  rollout, which both write, as it stood before the turn: neither keeps counters of its own in memory, so a thread used
  from the chat view and the CLI view, or across a release or a restart, has each turn counted once. A new thread starts
  from zero. When a resumed thread's rollout cannot be read, or holds no counters, the turn has no token count and no
  cost.
- A receipt whose cost is refused (its requests were counted meanwhile by another record, which holds their tokens and
  cost) still counts its turn and its engine time, in a row with NULL tokens and cost. Such a turn shows among those
  with no token count although its tokens are in the other record.
- A turn that failed, or was interrupted, after spending tokens is recorded with them, as far as its engine reports
  them. A Codex turn cut off before its terminal event reports the growth of the counters so far: the interactive engine
  from the `token_count` lines it has seen, the headless one from the rollout when its stream ended before usage came.
- The rows copied from `engine_spend` when the table is created have `turns = 1` each, so history from before then
  counts one turn per recorded cost, not one per turn.

### Accounts

`turn_usage.account` is the login a turn ran on, so several logins of one engine can be told apart and added up. It is the
key Limits lists the login under (`shared/engine-account.ts`, `shared/engine-logins.ts`):

| Engine | Key |
|---|---|
| Claude | `claude` for the gateway's own login, `claude:<profile key>` for a named one, `claude@<user>@<host>[:<profile key>]` on another machine |
| opencode | `opencode/<provider>`, the provider being the model id's first segment; `@<destination>` is added on another machine |
| Any other | The engine's name; `@<destination>` is added on another machine |

- It is what the process was **started on**, taken from the run's own options where the gateway calls the engine, never
  from the session afterwards: a usage limit moves a session to another login between the run and its record. A turn
  one login was cut off on and another finished has each one's tokens on its own rows.
- What a Claude session spends between turns goes to the login its process was started on.
- NULL is not known: every row copied from `engine_spend`, and an opencode turn whose model names no provider. It is
  shown as such and never guessed from what the session runs on today.
- The key outlives the account: removing an account from config leaves its history, under the key's own suffix.
- A database that already has `turn_usage` without the column gets it added.

### What each engine reports

| Engine | Entries | Notes |
|---|---|---|
| Claude | One per model, from the transcripts | Sub-agents and compactions included. A request counted while still being answered adds only the output tokens it has gained since (`CostMark.counted` already holds what each was counted with, so the mark is unchanged). A request counted as unknown never adds tokens. |
| Codex | One, the model the turn ran | The growth of the thread's counters over the turn, less its cached tokens, which Codex counts inside its input. Both `codex.ts` and `codex-interactive.ts`. A turn interrupted or failed before its terminal event reports what the counters had grown by. |
| opencode | One, the model the turn ran | The steps' `tokens`, or the 2.x recorded messages' when they replace the stream's cost. `reasoning` is added to the output. A compaction is its summary message's. |
| Muse Code | One | `cachedTokens`, the figure the cost bills, is inside `inputTokens` and is taken out of it. `cacheWriteTokens` is outside it. `cacheReadTokens` is not used (see `engines-musecode.md`). Not verified against a real cached turn. |
| Mock | One, fixed | `MOCK_USAGE`, so e2e has data. |
| Grok, Hermes, Antigravity, Pi | None | They report only a context size, or nothing. |

## What each figure means

| Figure | From | Counted as |
|---|---|---|
| Tokens, cost, turns | `turn_usage` | By when the turn ended |
| Active time | `turn_usage.duration_ms` | By when the turn ended |
| Sessions | `sessions` | Once, on the day it started. Terminals and remote connectors' anchors are rows there and are left out: no engine runs in them. |
| Messages to agents | `messages`, role `user` | Everything sent to a session, people and agents alike. System notifications and block cards (rows with `blocks`) are not counted. |
| Messages from agents | `messages`, role `assistant` | The turn's reply. Progress text (`seq` set), partial rows, tool calls and block cards are not counted. |
| Messages by kind | `message_events` | One row per message as it was sent, by who sent it and to whom (below). The screen shows these, not the two role counts above, which stay in the answer as `messages`. |
| Problems | `message_events` | Counts of `notDelivered`, `turnError` and `limitStop`, never text (below). |
| Todo comments | `work_item_comments` | By `created_at`, by an operator or an employee. System and deleted comments are not counted. Only the employee and department filters apply: a comment has no engine, model, login or source. |

### Message kinds and problems

The role counts cannot say who sent a message: a `user` row is what the operator typed, but also the prompt that starts a
Todo's session or a scheduled run, a delegation brief and a connector's message, and an `assistant` row is a reply
whether or not anyone reads it. So the gateway writes down a kind as each message is sent, in `message_events`
(`at_ms`, `session_id`, `kind`: no text, no title, no error wording).

| Kind | Written when |
|---|---|
| `operatorToAgent` | The operator's message is accepted (typed, spoken, or the first message of a chat they start), or one they typed into the terminal view is read back from the transcript. |
| `agentToOperator` | A turn's reply is stored in a session no other session is waiting on, or an agent pushes a file with a caption there. An answer given outside a gateway turn (in the terminal view, or once a background subagent finishes) counts when it is read back from the transcript. A failed turn whose error is stored as the reply is a reply and a `turnError`, as the role counts always had it. |
| `agentToAgent` | A session's `send_to_session` is accepted, a session spawns or delegates to another (the brief), or a reply is stored in a session that reports to another. The report that carries that reply to the parent is the same message and is not counted again, so a brief and its answer are two. |
| `systemToAgent` | The gateway starts or feeds an agent: a Todo's start prompt, a scheduled or hook run, a connector's inbound message, or a notice it relays. |
| `notDelivered` | A queued message is cancelled before it ran (a trigger on `queue_items`, so every path counts: withdrawn, replaced, cleared), a scheduled message fails (a trigger on `scheduled_messages`), or `send_to_session` is refused by a guard or because the session was stopped. Rows folded into another (a send-now merging what was parked, a coalesced batch) are cancelled but delivered by the row they joined: those writers stamp `completed_at`, which the trigger skips. A scheduled message the route refuses is counted by its own failure, and the replay carries a header so the route does not count it again. |
| `turnError` | A turn settles as failed (`settleTurn`, once per turn). |
| `limitStop` | A turn hits a rate or usage limit (`runRateLimitTurn`), whether it then waits, falls back or recovers. |

Nothing is written for messages sent before this was added. The answer's `messageKindsSince` is when recording began: a
row of no session, written when the ledger is made, so the first message of a new install is not also counted as one
from before. The `unrecorded` count is the role-counted messages before it (the same rows as `messages`, cut at that instant), shown as
"Kind not recorded". Each event is counted against the session it happened in, so the session filters apply to it, and
an event of a deleted session is dropped with it. A write that fails is logged and skipped; it never fails the message.
A chat with no messages that is filled in from its old transcript writes no events: that copies a conversation in for
display, the transcript does not say who sent what, and nothing is sent then. Only the role counts have those rows.

Duplicating a chat copies its messages with their dates. A message older than its session is such a copy, and is counted
only in the chat it was sent in.

Deleting a session removes its messages and its session count, and leaves its tokens.

## Endpoint

`GET /api/usage/analytics`

| Parameter | |
|---|---|
| `from`, `to` | Local days, `YYYY-MM-DD`, both inclusive. Required. |
| `tz` | IANA time zone. Required. Day boundaries are this zone's, so a day can be 23 or 25 hours. |
| `bucket` | `day`, `week` (from Monday) or `month`. Default `day`. |
| `engine`, `account`, `model`, `employee`, `department`, `source` | Repeatable. Values of one are OR-ed, filters are AND-ed. `__none__` selects sessions with no employee or department. |

It answers `UsageAnalytics`, or 400 `{ error }` for a bad parameter, `from` after `to`, or more than 400 buckets.

- **Parameters.** `from`, `to`, `tz` and `bucket` are given once; a repeat, an empty value or an unknown `bucket` is a
  400. `from` and `to` are real days from 1970 to 9999. `tz` is a zone name `Intl` knows, not an offset such as
  `+01:00`. A filter value is trimmed, is not empty, holds no control character and is at most 200 characters, and a
  filter takes at most 50 values. A parameter nobody knows is ignored.
- **`__none__`** selects no employee, no department, or, for `model` and `account`, turns whose model was never named or
  whose login is not known. A department
  is none when there is no employee or the current org puts the employee in none, which covers one who has left.
- **Sources** are one per session, first match wins: `cron` (whatever starts by itself: cron jobs, calendar runs, board
  hooks), `connector`, `todo`, `agent` (started by another session), `web`.
- **Options** are sorted, `__none__` last. They are what the ledger has in the range, plus what sessions that started in
  it say, so a range before the ledger began still offers its engines and employees. A session that names no model
  adds none: `__none__` among the models comes from turns only.
- **Sessions and messages by engine or model** count a session as set to it, or as having a ledger row on it at or after
  the first instant of the range.
- **Sessions and messages by account** count a session that has a ledger row on it at or after the first instant of the
  range. A session's own row is not asked: it says where it runs now.
- **Accounts.** `byAccount` has one entry per engine and login, with its models. `accounts` names each key from the
  current config and roster, as Limits does. `host` is the ssh destination of a login on another machine, whatever its
  engine; `name` is what config calls the account, else an opencode login's provider, else a Claude login's profile
  directory name, else null. No two accounts of an engine have the same name and host; where two would, the key's suffix
  is the name. A login that is gone is read from its key alone.
- **Series.** `byEngine`, `byModel` and `byAccount` carry `perBucket` for their first `USAGE_MAX_SERIES` entries.
- **Totals reconcile by construction.** The ledger is read once, per bucket for each engine, account and model that has
  turns. `totals`, `buckets`, `byEngine`, `byModel` and `byAccount` are all summed from those rows.
- **Engine and model filters on sessions and messages** match a session set to that engine or model, or one the ledger
  shows ran on it. A session often names no model of its own. The ledger is read from the range's start in pages of a
  couple of thousand turns in time order, so the work is the turns since the range began, not the days.
- **Every message probes its session**, which the request collects first, so that copies and filtered sessions are left out
  in one pass over the index.
- **Departments** are resolved to employees through the current org when the query runs.
- **Bounded cost.** Every query is limited to the date range by an index, and reads no message content. The gateway's
  database calls block it, so a request never holds the gateway for long at a stretch: the range is cut into slices of
  at most a day, each statement reads a few of them, and between statements, once about 10 ms have passed, the request
  waits one turn of the event loop. Requests run one at a time (they share temp tables), and one whose client has gone
  is dropped, queued or running. On a database of 500,000 messages and 100,000 turns, a 90-day request, unfiltered or
  filtered, holds the event loop no more than 50 ms at a stretch and answers within a second.
- **Access.** Operator only, like `/api/cost/report`: refused to board members, department-scoped sessions and the
  remote MCP connector. The answer holds counts, durations, costs and the names in `options`. Never message text,
  titles or session ids.

### Indexes

Made once at boot (`ensureUsageAnalyticsIndexes`, called from `initDb`), and what the query plans rely on:

| Index | Holds | Answers |
|---|---|---|
| `idx_messages_counted` on `messages (timestamp, role, session_id, seq, tool_call, blocks)` | Only the rows counted: role `user` or `assistant`, `seq`, `tool_call` and `blocks` all NULL. | Both message counts, from the index alone. `seq` is set on every streamed row, partial or settled, so it also excludes partial rows. The last three columns are always NULL there and are in the key only so the index covers the query. |
| `idx_sessions_created_at` on `sessions (created_at)` | Every session. | Sessions started, per bucket. |
| `idx_turn_usage_engine_account_model_at` on `turn_usage`, led by `engine, account, model, at_ms` and holding every column read | Every turn. | The ledger figures, one seek per bucket for each engine, account and model, in order, with nothing to sort. |
| `idx_turn_usage_employee_at`, `idx_turn_usage_source_at` | Every turn. | The employees and sources of the range, found by hopping from one value to the next. |
| `idx_turn_usage_with_tokens` on `turn_usage (at_ms)` where a token count is set | Turns with tokens. | `tokensSince`. |
| `idx_message_events_at` on `message_events (at_ms, kind, session_id)` | Every event. | Kinds and problems per slice, and `messageKindsSince`, from the index alone. Made with the table in `initDb`. |
| `idx_wi_comments_created` on `work_item_comments (created_at, author_kind, author, deleted_at)` | Every comment. | Todo comments per slice. Made with the table in `initDb`. |

## Screen

- A page of its own, `/statistics`, "Statistics" in the sidebar after Limits, and under More on a phone. It is an app page
  like Limits: one tab, its filters kept as the tab's, loaded as its own chunk.
- The address holds every filter: `range=7d|30d|90d` or `from=`/`to=`, `bucket=`, repeated filter parameters,
  `split=engine|account|model`, and `hide=` for token kinds switched off. An unknown value is ignored. Defaults (`30d`, `day`) are left out of it.
- One request feeds the whole screen, so a filter change updates every chart together and they cannot disagree.
- Token charts are stacked by kind with one colour per kind throughout. The legend switches a kind off in all three at
  once, because cache reads usually dwarf the rest.
- **Tokens over time** is split by kind, or by engine, account or model: the series the answer carries, largest first, and
  "Other" for the rest of the bucket. Kinds switched off are left out of every split, and the bars' totals do not change
  with the split.
- **Accounts** are listed under their engine: a row for all of the engine's accounts together, then one for each login. A
  login opens to its models. An engine with one login is one row.
- The account filter groups logins under their engine, with one choice that picks every login of the engine.
- Engines and models are ranked horizontal bars, not donuts: many models with close shares cannot be compared by angle.
- Charts are our own SVG and CSS. A bar chart needs a scale and some rectangles; a library would add about 100 kB for that.
- Every chart has a table with the same figures, its own empty, loading and error state, and works by keyboard.
- When the range starts before `tokensSince`, or some turns reported no tokens, the screen says so.
- **Messages over time** is stacked by kind, with "Kind not recorded" at the bottom in the neutral. Under it, each kind is
  explained in a line and the date recording began is stated. **Todo comments** and **Problems** are charts of their own,
  with their meanings under them. The Messages tile is the sum of the kinds and `unrecorded`.

### Commands

`open-statistics` ("Statistics"), and `statistics-7d`, `-30d` and `-90d` ("Statistics: Last 7 Days"), in the Navigation
category. They are found by "token", "usage", "spend" and "cost" too.
