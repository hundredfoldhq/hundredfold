/** The tables webhooks are kept in (data-model, `app_webhook_*`): each address's secret, and the calls made to it. */

export const WEBHOOK_DDL = `
CREATE TABLE IF NOT EXISTS app_webhook_secrets (
  app_id TEXT NOT NULL,
  name TEXT NOT NULL,
  secret TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (app_id, name)
);
CREATE TABLE IF NOT EXISTS app_webhook_calls (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL,
  name TEXT NOT NULL,
  at INTEGER NOT NULL,
  method TEXT NOT NULL,
  headers TEXT NOT NULL,
  query TEXT NOT NULL,
  body TEXT NOT NULL,
  body_truncated INTEGER NOT NULL,
  status INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  error TEXT
);
CREATE INDEX IF NOT EXISTS app_webhook_calls_recent ON app_webhook_calls (app_id, name, at);
CREATE INDEX IF NOT EXISTS app_webhook_calls_at ON app_webhook_calls (at);
`;

export const WEBHOOK_TABLES = ["app_webhook_secrets", "app_webhook_calls"] as const;
