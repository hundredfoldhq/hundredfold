/**
 * Which employee sent each chat message, so that a reply made with a connector's reply feature can go back to them after a
 * restart. A leaf module, so the Todo schema can apply it without importing a connector.
 */
export const CONNECTOR_SENT_MESSAGES_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS connector_sent_messages (
  connector  TEXT NOT NULL,
  channel    TEXT NOT NULL,
  message_id TEXT NOT NULL,
  employee   TEXT NOT NULL,
  sent_at    TEXT NOT NULL,
  PRIMARY KEY (connector, channel, message_id)
)`;
