/**
 * The two frames a board member's socket is sent for their own employees' chats. The gateway builds each one from these types and
 * the browser's guard accepts exactly these fields, so what a member is told cannot grow on one side without the other noticing.
 * Of how a chat runs (a tool call, thinking, a cost, the engine's session, a path) the frames say nothing.
 */

/** What happened to the chat. `deleted` names the chat and nothing else: it has no row left to read. */
export const CHAT_CHANGE_ACTIONS = [
  "created", "started", "updated", "completed", "interrupted", "stopped", "archived", "deleted", "queued", "message",
] as const
export type ChatChangeAction = (typeof CHAT_CHANGE_ACTIONS)[number]

/** The words an employee writes, and what went wrong: the only deltas a member is sent. */
export const CHAT_DELTA_TYPES = ["text", "text_snapshot", "error"] as const
export type ChatDeltaType = (typeof CHAT_DELTA_TYPES)[number]

export const CHAT_STATUSES = ["idle", "running", "waiting", "error", "interrupted"] as const
export type ChatStatus = (typeof CHAT_STATUSES)[number]

export const CHAT_STOP_REASONS = ["stopped", "turned-off", "disabled", "removed", "role-changed"] as const
export type ChatStopReason = (typeof CHAT_STOP_REASONS)[number]

/** Who ended a chat, as the member is told: "you", or "owner" (never which owner). */
export interface ChatStopWire {
  by: "owner" | "you"
  reason: ChatStopReason
  at: string
}

/** How a chat stands now. */
export interface ChatStateWire {
  title: string | null
  status: ChatStatus
  lastActivity: string
  archived: boolean
  stopped: ChatStopWire | null
  /** The hold on it failed and it is closed for good. */
  closed: boolean
  error?: string
}

export type ChatChangedEvent =
  | { id: string; action: "deleted" }
  | ({ id: string; action: Exclude<ChatChangeAction, "deleted"> } & ChatStateWire)

export interface ChatDeltaEvent {
  id: string
  type: ChatDeltaType
  content: string
  /** The text block the words belong to, and how much of the block came before them. */
  streamBlock?: number
  offset?: number
}
