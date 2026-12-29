/** The tables shared data is kept in (data-model, `app_shared*`), one row per value, list item or map entry. */

export const SHARED_DDL = `
CREATE TABLE IF NOT EXISTS app_shared (
  app_id TEXT NOT NULL,
  key TEXT NOT NULL,
  kind TEXT NOT NULL,
  value TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (app_id, key)
);
CREATE TABLE IF NOT EXISTS app_shared_items (
  app_id TEXT NOT NULL,
  key TEXT NOT NULL,
  item_id TEXT NOT NULL,
  pos INTEGER,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (app_id, key, item_id)
);
CREATE INDEX IF NOT EXISTS app_shared_items_pos ON app_shared_items (app_id, key, pos);
CREATE TABLE IF NOT EXISTS app_shared_version (
  app_id TEXT PRIMARY KEY,
  version INTEGER NOT NULL,
  bytes INTEGER NOT NULL
);
`;

export const SHARED_TABLES = ["app_shared", "app_shared_items", "app_shared_version"] as const;
