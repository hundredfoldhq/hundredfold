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

/** Every table that holds an app's data, each keyed by `app_id`: deleting an app's data empties them all. */
export const APP_TABLES = ["app_kv", ...SHARED_TABLES, ...WEBHOOK_TABLES] as const;

export function migrateAppsSchema(db: Database.Database): void {
  db.exec(APP_KV_DDL);
  db.exec(SHARED_DDL);
  db.exec(WEBHOOK_DDL);
}
