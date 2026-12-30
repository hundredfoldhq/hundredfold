/**
 * Which employee sent each chat message, so that a reply made with a connector's reply feature can go back to them after a
 * restart. Each bot numbers its own messages, so the bot is part of the key: another one put under the same connector finds
 * nothing of its predecessor's. `boards` is a JSON list of the private boards the message carries content of, as its sender
 * handed them on when it was sent; NULL when they could not be read. A leaf module, so the Todo schema can apply it without importing a connector.
 */
export const CONNECTOR_SENT_MESSAGES_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS connector_sent_messages (
  connector  TEXT NOT NULL,
  bot        TEXT NOT NULL,
  channel    TEXT NOT NULL,
  message_id TEXT NOT NULL,
  employee   TEXT NOT NULL,
  labelled   INTEGER NOT NULL CHECK (labelled IN (0, 1)),
  boards     TEXT,
  sent_at    TEXT NOT NULL,
  PRIMARY KEY (connector, bot, channel, message_id)
)`;
