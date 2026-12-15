# Usage analytics

Settings > Token analytics (`/settings/usage`) charts what agents used: tokens, sessions, time and messages, filtered by
date, engine, model, employee, department and source. The types are in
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
  meanwhile, so are its tokens.
- An entry's `cost` goes on its own row. When no entry has one, the turn's cost goes on the first row.
- A turn with no usage is still one row, with NULL tokens, so the screen can say how many turns are missing.
- `duration_ms` is the time the engine's `run()` took. Waiting in a queue or for a usage limit to lift is not in it.
- `at_ms` is when the turn was recorded, which is when it ended.

## What each figure means

| Figure | From | Counted as |
|---|---|---|
| Tokens, cost, turns | `turn_usage` | By when the turn ended |
| Active time | `turn_usage.duration_ms` | By when the turn ended |
| Sessions | `sessions` | Once, on the day it started |
| Messages to agents | `messages`, role `user` | Everything sent to a session, people and agents alike. System notifications and block cards (rows with `blocks`) are not counted. |
| Messages from agents | `messages`, role `assistant` | The turn's reply. Progress text (`seq` set), partial rows, tool calls and block cards are not counted. |

Deleting a session removes its messages and its session count, and leaves its tokens.

## Endpoint

`GET /api/usage/analytics`

| Parameter | |
|---|---|
| `from`, `to` | Local days, `YYYY-MM-DD`, both inclusive. Required. |
| `tz` | IANA time zone. Required. Day boundaries are this zone's, so a day can be 23 or 25 hours. |
| `bucket` | `day`, `week` (from Monday) or `month`. Default `day`. |
| `engine`, `model`, `employee`, `department`, `source` | Repeatable. Values of one are OR-ed, filters are AND-ed. `__none__` selects sessions with no employee or department. |

It answers `UsageAnalytics`, or 400 `{ error }` for a bad parameter, `from` after `to`, or more than 400 buckets.

- **Parameters.** `from`, `to`, `tz` and `bucket` are given once; a repeat, an empty value or an unknown `bucket` is a
  400. `from` and `to` are real days from 1970 to 9999. `tz` is a zone name `Intl` knows, not an offset such as
  `+01:00`. A filter value is trimmed, is not empty, holds no control character and is at most 200 characters, and a
  filter takes at most 50 values. A parameter nobody knows is ignored.
- **`__none__`** selects no employee, no department, or, for `model`, turns whose model was never named. A department
  is none when there is no employee or the current org puts the employee in none, which covers one who has left.
- **Options** are sorted, `__none__` last. They are what the ledger has in the range, plus what sessions that started in
  it say, so a range before the ledger began still offers its engines and employees. A session that names no model
  adds none: `__none__` among the models comes from turns only.
- **Sessions and messages by engine or model** count a session as set to it, or as having a ledger row on it at or after
  the first instant of the range.
- **Totals reconcile by construction.** The ledger is read once, per bucket for each engine and model that has turns.
  `totals`, `buckets`, `byEngine` and `byModel` are all summed from those rows.
- **Engine and model filters on sessions and messages** match a session set to that engine or model, or one the ledger
  shows ran on it. A session often names no model of its own. The ledger is read from the range's start in pages of a
  couple of thousand turns in time order, so the work is the turns since the range began, not the days.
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
| `idx_turn_usage_engine_model_at` on `turn_usage`, led by `engine, model, at_ms` and holding every column read | Every turn. | The ledger figures, one seek per bucket for each engine and model, in order, with nothing to sort. |
| `idx_turn_usage_employee_at`, `idx_turn_usage_source_at` | Every turn. | The employees and sources of the range, found by hopping from one value to the next. |
| `idx_turn_usage_with_tokens` on `turn_usage (at_ms)` where a token count is set | Turns with tokens. | `tokensSince`. |

## Screen

- Settings section `usage`, titled "Token analytics", loaded as its own chunk. It uses the pane's full width, not the
  640px form column.
- The address holds every filter: `range=7d|30d|90d` or `from=`/`to=`, `bucket=`, repeated filter parameters, and
  `hide=` for token kinds switched off. An unknown value is ignored. Defaults (`30d`, `day`) are left out of it.
- One request feeds the whole screen, so a filter change updates every chart together and they cannot disagree.
- Token charts are stacked by kind with one colour per kind throughout. The legend switches a kind off in all three at
  once, because cache reads usually dwarf the rest.
- Engines and models are ranked horizontal bars, not donuts: many models with close shares cannot be compared by angle.
- Charts are our own SVG and CSS. A bar chart needs a scale and some rectangles; a library would add about 100 kB for that.
- Every chart has a table with the same figures, its own empty, loading and error state, and works by keyboard.
- When the range starts before `tokensSince`, or some turns reported no tokens, the screen says so.

### Commands

`open-token-analytics` ("Token Analytics"), and `token-analytics-7d`, `-30d` and `-90d` ("Token Analytics: Last 7 Days"),
in the Navigation category.
