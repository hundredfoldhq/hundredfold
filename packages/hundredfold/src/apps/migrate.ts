import type Database from "better-sqlite3";
import { SHARED_DDL, SHARED_TABLES } from "./shared-schema.js";
import { WEBHOOK_DDL, WEBHOOK_TABLES } from "./webhook-schema.js";

// App tables live in the registry database rather than under APPS_DIR: that folder is watched, so an app writing a key
// would trip a rebuild of itself.
const APP_KV_DDL = `
CREATE TABLE IF NOT EXISTS app_kv (
  app_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (app_id, key)
);
`;

// One armed timer per key; a firing one may sit beside its successor, as a function that re-arms itself needs. A row with a
// `session_id` is no timer: it is that side session's result, waiting to be handed to its callback.
const APP_TIMERS_DDL = `
CREATE TABLE IF NOT EXISTS app_timers (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL,
  key TEXT NOT NULL,
  fn TEXT NOT NULL,
  payload TEXT,
  due_at INTEGER NOT NULL,
  origin TEXT,
  status TEXT NOT NULL,
  fire_id TEXT,
  error TEXT,
  fired_at INTEGER,
  session_id TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS app_timers_armed_key ON app_timers (app_id, key) WHERE status = 'armed' AND session_id IS NULL;
CREATE INDEX IF NOT EXISTS app_timers_fired ON app_timers (app_id, fn, fired_at) WHERE status = 'fired';
CREATE INDEX IF NOT EXISTS app_timers_due ON app_timers (status, due_at);
`;

/** Every table that holds an app's data, each keyed by `app_id`: deleting an app's data empties them all. */
export const APP_TABLES = ["app_kv", ...SHARED_TABLES, ...WEBHOOK_TABLES, "app_timers"] as const;

export function migrateAppsSchema(db: Database.Database): void {
  db.exec(APP_KV_DDL);
  db.exec(SHARED_DDL);
  db.exec(WEBHOOK_DDL);
  db.exec(APP_TIMERS_DDL);
}
