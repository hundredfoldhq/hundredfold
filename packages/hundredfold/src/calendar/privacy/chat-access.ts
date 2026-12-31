/**
 * Whether a session is closed to private memory and to a person's own agents, because of a chat behind it that is not the
 * operator's own (specs/017-memory-stores, "chat apps"). The operator's own chat on a connector is the one-to-one chat
 * with the account its `operatorId` names, and on WhatsApp the note-to-self chat too. Asked against the config as it is
 * now, so that setting or removing `operatorId` counts on the next request. A config that cannot be read opens nothing.
 */
import fs from "node:fs";
import type { Database as DatabaseType } from "better-sqlite3";
import { parseConfig } from "../../shared/config.js";
import { connectorSettings, operatorIdOf } from "../../shared/connector-config.js";
import { logger } from "../../shared/logger.js";
import { CONFIG_PATH } from "../../shared/paths.js";
import { chatsOf, directChatOf } from "./session-chats.js";

/** Read from the file each time, and parsed without loading it: nothing else in the process changes. */
function liveConnectors(): unknown {
  try {
    return parseConfig(fs.readFileSync(CONFIG_PATH, "utf-8")).connectors;
  } catch (error) {
    logger.warn(`No chat counts as the operator's, since the config could not be read: ${error instanceof Error ? error.message : error}`);
    return undefined;
  }
}

function own(connectors: unknown, token: string): boolean {
  const chat = directChatOf(token);
  const found = chat && connectorSettings(connectors, chat.connector);
  if (!chat || !found) return false;
  if (chat.sender === "self") return found.type === "whatsapp";
  return operatorIdOf(found.type, found.settings.operatorId) === chat.sender;
}

/** Whether this `chat:` token is the operator's own chat. */
export const isOperatorsOwnChat = (token: string): boolean => own(liveConnectors(), token);

/** Whether any chat behind these is not the operator's own. */
export function anyOtherChat(chats: readonly string[]): boolean {
  if (chats.length === 0) return false;
  const connectors = liveConnectors();
  return !chats.every((chat) => own(connectors, chat));
}

/** Whether the session has a chat behind it that is not the operator's own. */
export const chatClosed = (db: DatabaseType, sessionId: string): boolean => anyOtherChat(chatsOf(db, sessionId));
