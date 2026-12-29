import type { Database as DatabaseType } from "better-sqlite3";
import { CHAT_DELTA_TYPES, type ChatChangeAction, type ChatChangedEvent, type ChatDeltaEvent, type ChatDeltaType } from "../shared/gateway-events.js";
import { chatPersonOf } from "../sessions/held/member-chats.js";
import { memberIdentity } from "../work-items/member-identity.js";
import { ownChatOf } from "./member-chat-access.js";
import { chatState, withoutPaths } from "./member-chat-view.js";

/**
 * What a member's socket is told of the gateway's session events, for their own chats and nobody else's (call C95).
 *
 * Two kinds of frame, rebuilt from the event field by field: `chat:changed`, which says what happened and how the chat stands now, and
 * `chat:delta`, the words the employee is writing as it writes them. Every other thing a session event carries (a tool call, the model's
 * thinking, a block, a cost, the engine's own session, a working directory) is dropped, and so is every event about a session that is not
 * the member's own chat: a chat of another member, a company employee's, an owner's, a scheduler run's, one that was never held.
 */

type ChatEvent =
  | { kind: "changed"; sessionId: string; action: ChatChangeAction }
  | { kind: "delta"; sessionId: string; type: ChatDeltaType; content: string; streamBlock?: number; offset?: number };

/** A frame a member's socket is sent, built as the shared registry types it: the browser's guard accepts these fields and no others. */
export type ChatFrame = { event: "chat:changed"; payload: ChatChangedEvent } | { event: "chat:delta"; payload: ChatDeltaEvent };

/** The session events that say something happened to a chat, and what the frame calls it. */
const CHANGES: Readonly<Record<string, ChatChangeAction>> = {
  "session:created": "created", "session:started": "started", "session:updated": "updated", "session:completed": "completed",
  "session:interrupted": "interrupted", "session:stopped": "stopped", "session:archived": "archived", "session:deleted": "deleted",
  "queue:updated": "queued", "session:notification": "message",
};

/** The words an employee writes, and what went wrong: the only deltas a member is sent. */
const DELTAS: ReadonlySet<string> = new Set(CHAT_DELTA_TYPES);

/** The fields of a delta that place it in its block, when it has them. */
function placement(record: Record<string, unknown>): { streamBlock?: number; offset?: number } {
  const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
  return { ...(finite(record.streamBlock) ? { streamBlock: record.streamBlock } : {}), ...(finite(record.offset) ? { offset: record.offset } : {}) };
}

/** The chat event a gateway event is, or undefined for every event a member never hears of. */
export function readChatEvent(event: string, payload: unknown): ChatEvent | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const record = payload as Record<string, unknown>;
  if (typeof record.sessionId !== "string") return undefined;
  if (event === "session:delta") {
    if (typeof record.type !== "string" || !DELTAS.has(record.type) || typeof record.content !== "string") return undefined;
    return { kind: "delta", sessionId: record.sessionId, type: record.type as ChatDeltaType, content: record.content, ...placement(record) };
  }
  const action = CHANGES[event];
  return action ? { kind: "changed", sessionId: record.sessionId, action } : undefined;
}

/**
 * The frame this member is sent for a chat event, or undefined when it is not about their own chat. A deleted chat has no row left to read, so
 * it is theirs by its hold alone, and the frame says only that it is gone.
 */
export function chatFrameFor(db: DatabaseType, userId: string, chat: ChatEvent): ChatFrame | undefined {
  if (chatPersonOf(db, chat.sessionId) !== memberIdentity(userId)) return undefined;
  if (chat.kind === "changed" && chat.action === "deleted") return { event: "chat:changed", payload: { id: chat.sessionId, action: "deleted" } };
  const session = ownChatOf(db, userId, chat.sessionId);
  if (!session) return undefined;
  if (chat.kind === "delta") {
    const content = chat.type === "error" ? withoutPaths(chat.content).slice(0, 500) : chat.content;
    const { streamBlock, offset } = chat;
    return { event: "chat:delta", payload: { id: session.id, type: chat.type, content, ...(streamBlock === undefined ? {} : { streamBlock }), ...(offset === undefined ? {} : { offset }) } };
  }
  return { event: "chat:changed", payload: { id: session.id, action: chat.action, ...chatState(db, session) } };
}
