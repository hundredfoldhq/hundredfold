# Data Model: Custom Apps

All tables live in the company SQLite database, created by `G/apps/migrate.ts` beside the existing schema setup
(`G/shared/db.ts:279`). Every table is keyed by `app_id`, the app's folder name. Deleting an app's data (Settings ›
Apps › Delete data, or `hundredfold app <id> purge`) deletes its rows in all of them. No row references another table by
foreign key.

## Config (`config.yaml`)

```yaml
apps:
  enabled: [meal-prep]          # absence is off; disabled wins over enabled
  disabled: []
  settings:
    meal-prep:
      printerUrl: http://printer.local/status
  sessions:
    quickModel: haiku           # the quick side-session preset's model (research R11)
navigation:
  sidebar: [chat, todos, app:meal-prep, calendar]
  bottomBar: [chat, app:meal-prep, todos, calendar]
  more: [settings, org]
```

`plugins:` is removed from config on the first boot after phase 9 (spec FR-026).

## `app_kv`: per-app key/value storage

| Column | Type | Notes |
|---|---|---|
| app_id | TEXT | |
| key | TEXT | |
| value | TEXT | JSON |
| | | PRIMARY KEY (app_id, key) |

## `app_shared`: shared data keys

| Column | Type | Notes |
|---|---|---|
| app_id | TEXT | |
| key | TEXT | 1–64 of `A-Za-z0-9_-` |
| kind | TEXT | `value` \| `list` \| `map`; a key keeps its first kind, and a different declaration is a load error |
| value | TEXT | JSON, for `kind = value` only (at most 256 KB); null for lists and maps |
| updated_at | INTEGER | epoch ms |
| | | PRIMARY KEY (app_id, key) |

## `app_shared_items`: list items and map entries

| Column | Type | Notes |
|---|---|---|
| app_id, key | TEXT | the list or map |
| item_id | TEXT | a list item's 8-character id, or the map key |
| pos | INTEGER | list order, sparse (steps of 1024); null for maps |
| value | TEXT | JSON: the item's fields (without `id`/`updatedAt`) or the map value |
| updated_at | INTEGER | epoch ms |
| | | PRIMARY KEY (app_id, key, item_id); index on (app_id, key, pos) |

`app_shared_version (app_id PRIMARY KEY, version INTEGER, bytes INTEGER)`: `version` bumped by one per op and `bytes`
adjusted by the op's size delta, in the op's transaction.

Rules: `bytes` per app is at most 5 MB after an op, else the op is refused. Keys no longer declared by the app keep their
rows (spec Edge Cases, renamed key) and are listed by `hundredfold app <id> state`.

## `app_timers`

| Column | Type | Notes |
|---|---|---|
| id | TEXT | PRIMARY KEY |
| app_id | TEXT | |
| key | TEXT | UNIQUE (app_id, key) among `armed` rows; a new timer with the same key replaces the armed one, and `cancel` cancels it. Both also take a `firing` row that was interrupted and waits to run again. A `firing` row whose function is running is left to finish, so a function may arm its successor under its own key |
| fn | TEXT | a server function name, checked at arm time |
| payload | TEXT | JSON |
| due_at | INTEGER | epoch ms |
| origin | TEXT | JSON `{ kind, sessionId? }`, nullable |
| status | TEXT | `armed` → `firing` → `fired`; `armed` → `cancelled` |
| fire_id | TEXT | set on entering `firing`; kept on re-fire after a crash |
| error | TEXT | the last error, nullable |
| fired_at | INTEGER | nullable |
| session_id | TEXT | nullable. Set when the row is a side session's result waiting to be handed to its callback `fn`, not a timer: `payload` is the `SideSessionResult`. It moves through the same statuses, and is cancelled if the app is turned off. `list`, `cancel`, the key's uniqueness and the cap leave such rows out |

Indexes on `(status, due_at)`, and on `(app_id, fn, fired_at)` for `fired` rows. Cap: 100 `armed` rows per app. `fired` and `cancelled` rows older than 7 days are pruned, at start and then hourly while the gateway runs.

## `app_webhook_secrets`

| Column | Type | Notes |
|---|---|---|
| app_id | TEXT | |
| name | TEXT | the webhook's export name |
| secret | TEXT | 32 random bytes, base64url |
| created_at | INTEGER | |
| | | PRIMARY KEY (app_id, name) |

Made on first load of an app that declares the webhook; replaced on rotate.

## `app_webhook_calls`

| Column | Type | Notes |
|---|---|---|
| id | TEXT | PRIMARY KEY |
| app_id, name | TEXT | |
| at | INTEGER | epoch ms |
| method | TEXT | |
| headers | TEXT | JSON; credential headers masked (contracts §7b lists them) |
| query | TEXT | JSON |
| body | TEXT | first 64 KB; `body_truncated` flag |
| status | INTEGER | the reply's status |
| duration_ms | INTEGER | |
| error | TEXT | nullable |

Kept: the last 100 per (app_id, name), and nothing older than 14 days.

## Side sessions

No new table: a side session is a normal session whose provenance is `{ source: "app", sourceRef: "<app id>" }` and whose
metadata holds `{ appCallback, appPayload, origin }`. The completion branch in `G/sessions/callbacks.ts:120` reads it.

## In memory

- **App inventory row**: what `GET /api/apps` serves (`AppRow`, contracts §9), plus `exports[]`, `shared[]`, the
  settings schema, the build stamps of every input file and the description read by acorn (research R1a); rebuilt on
  scan. `status: error` carries `error: unstable` after 5 timeouts or crashes in 10 minutes; rebuilds, disables and shutdown do
  not count (research R3).
- **Worker state** per app: `idle | starting | ready | stopping`, in-flight calls with deadlines, unacknowledged `ctx`
  requests (at most 256), recent stop times; during an edit, an old worker draining beside the new one.
