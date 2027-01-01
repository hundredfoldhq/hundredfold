/** The gateway → browser event protocol: the event map, its names, and the runtime that
 *  decodes a frame. The JSON-only shapes those events carry live in ./payloads.js,
 *  and the per-event payload guards in ./payload-guards.js. */
import type { ChatChangedEvent, ChatDeltaEvent } from "./chat-frames.js"
import type { CompanyChangedEvent, JsonObject, JsonValue, MessageMediaWire } from "./payloads.js"
export type * from "./payloads.js"
export * from "./voice-protocol.js"
export * from "./comment-tokens.js"
export * from "./chat-frames.js"
export * from "./note-apps.js"

export interface GatewayEventMap {
  /** A turn started. `userTurn` is false when it answers a notification (a child's report, a message from
   *  another session, a wake) rather than a person's message; a listener that gets none assumes a person's. */
  /** `messageIds`: the user messages this turn reads, now stored after everything before it. */
  "session:started": { sessionId: string; userTurn?: boolean; messageIds?: string[] }
  "session:created": { sessionId: string }
  "session:updated": { sessionId: string; title?: string }
  "session:deleted": { sessionId: string }
  /** The gateway archived a session on its own (not an operator's archive click): a browser closes its tab for it
   *  as it would for a manual archive. `reason` names why: `todo-done` is the session tree of a finished top-level Todo. */
  "session:archived": { sessionId: string; reason: "todo-done" }
  "session:stopped": { sessionId: string }
  "session:external-turn": { sessionId: string }
  /** A gateway turn started (true) or stopped (false) waiting for a turn the
   *  operator typed into the claude terminal to finish. */
  "session:terminal-wait": { sessionId: string; waiting: boolean }
  /** A compaction was confirmed. `postTokens` is the context size after it, when the engine
   *  reported one: a browser replaces its streamed (pre-compaction) figure with it, or drops
   *  the figure when there is none. `preTokens` is the size before. */
  "session:compacted": { sessionId: string; preTokens?: number; postTokens?: number }
  "session:interrupted": { sessionId: string; reason: string }
  "session:completed": {
    sessionId: string
    result: string | null
    error: string | null
    employee?: string
    title?: string | null
    cost?: number
    durationMs?: number
  }
  "session:delta": {
    sessionId: string
    type: "text" | "text_snapshot" | "thinking" | "tool_use" | "tool_update" | "tool_result" | "status" | "error" | "context" | "block" | "tone"
    /** For `tone`, how the sentence that follows is to be spoken (shared/tone-tags.ts). A view has nothing to show for it. */
    content: string
    toolName?: string
    toolId?: string
    activityReceiptId?: string
    /** The background sub-agent an `Agent`/`Task` result launched, for its card to open. */
    agentId?: string
    input?: string
    /** What the call's card shows: `{ input?, output?, isError?, inputTruncated?, outputChars?, full? }`, redacted and bounded.
     *  `full: true` says the call's whole input and output are kept and can be loaded. */
    toolDetail?: JsonObject
    /** A tool call made inside a sub-agent rather than by the main agent. */
    sidechain?: boolean
    block?: JsonValue
    /** The text block a text or `thinking` delta belongs to, or a main tool call or block ends.
     *  Ids rise, so a later block has a larger id. On a thinking delta it names the thinking
     *  block: chunks with the same id append to one block, a new id starts a new one. */
    streamBlock?: number
    /** How much of the block's text came before this text delta (0 for a snapshot). */
    offset?: number
  }
  "session:notification": { sessionId: string; message: string; meta?: JsonObject; messageId?: string }
  "session:attachment": { sessionId: string; id: string; content: string; media: MessageMediaWire[]; timestamp: number }
  "session:background": {
    sessionId: string
    transportState: string
    /** The session's status as reported, background work included. */
    status?: string
    backgroundActivity: {
      activeStreams: number
      activeAgents?: number
      activeMonitors?: number
      backgroundAgents?: number
      backgroundRerun?: boolean
      lastActivityAt: string
    } | null
  }
  /** `withdrawnMessageId` / `withdrawnMessageIds`: parked messages were cancelled (one, or the whole queue
   *  cleared) and their transcript rows removed. */
  "queue:updated": {
    sessionId: string
    sessionKey: string
    depth?: number
    paused?: boolean
    withdrawnMessageId?: string
    withdrawnMessageIds?: string[]
  }
  /** A send-later message of this session (its target) was created, edited, sent, cancelled or failed; the scheduled strip refetches. */
  "scheduled-messages:updated": { sessionId: string }
  /** A board hook run row was written or finished; the Hooks page refetches. */
  "hooks:run": { id: string; hook: string; status: string }
  /** A board member's own chat changed; sent to that member's socket only. Read again on a reconnect: a frame can be missed. */
  "chat:changed": ChatChangedEvent
  /** Words of a board member's own chat, as they are written; sent to that member's socket only. */
  "chat:delta": ChatDeltaEvent
  "company:changed": CompanyChangedEvent
  "pins:changed": Record<string, never>
  "notes:changed": { path: string; revision: string; action: "created" | "updated" }
  /** A person's note changed, sent to the people who may read it. One who has just lost access is sent `gone` once. */
  "human-notes:changed": { id: string; action: string }
  "org:changed": Record<string, never>
  "config:reloaded": Record<string, never>
  "skills:changed": Record<string, never>
  /** An app was scanned, built, enabled, disabled or broke; `id` names it when one did. */
  "apps:changed": { id?: string }
  /** A work grant or a host's state changed on `host`; the Work page refetches. */
  "work-grants:changed": { host: string }
  /** `ctx.host.notify` of an app's gateway code. */
  "app:notice": { appId: string; message: string; level: "info" | "warning" | "error" }
  "cron:reloaded": Record<string, never>
  "cron:run-finished": { jobId: string; status: "success" | "error" }
  "engines:updated": Record<string, never>
  /** The local speech install (voice mode): where it is, 0 to 1, and why it failed. */
  "voice:install": { state: "not_installed" | "installing" | "ready" | "failed"; progress: number; reason?: string }
}

export type GatewayEventName = keyof GatewayEventMap
export type GatewayEvent = {
  [K in GatewayEventName]: { event: K; payload: GatewayEventMap[K] }
}[GatewayEventName]
export type GatewayEventListener = (frame: GatewayEvent) => void
export type GatewayEmit = <K extends GatewayEventName>(event: K, payload: GatewayEventMap[K]) => void

export const GATEWAY_EVENTS = {
  sessionStarted: "session:started",
  sessionCreated: "session:created",
  sessionUpdated: "session:updated",
  sessionDeleted: "session:deleted",
  sessionArchived: "session:archived",
  sessionStopped: "session:stopped",
  sessionExternalTurn: "session:external-turn",
  sessionTerminalWait: "session:terminal-wait",
  sessionCompacted: "session:compacted",
  sessionInterrupted: "session:interrupted",
  sessionCompleted: "session:completed",
  sessionDelta: "session:delta",
  sessionNotification: "session:notification",
  sessionAttachment: "session:attachment",
  sessionBackground: "session:background",
  queueUpdated: "queue:updated",
  scheduledMessagesUpdated: "scheduled-messages:updated",
  hooksRun: "hooks:run",
  chatChanged: "chat:changed",
  chatDelta: "chat:delta",
  companyChanged: "company:changed",
  pinsChanged: "pins:changed",
  notesChanged: "notes:changed",
  humanNotesChanged: "human-notes:changed",
  orgChanged: "org:changed",
  configReloaded: "config:reloaded",
  skillsChanged: "skills:changed",
  appsChanged: "apps:changed",
  workGrantsChanged: "work-grants:changed",
  appNotice: "app:notice",
  cronReloaded: "cron:reloaded",
  cronRunFinished: "cron:run-finished",
  enginesUpdated: "engines:updated",
  voiceInstall: "voice:install",
} as const satisfies Record<string, GatewayEventName>

const gatewayEventNames = new Set<string>(Object.values(GATEWAY_EVENTS))

export function isGatewayEventName(value: unknown): value is GatewayEventName {
  return typeof value === "string" && gatewayEventNames.has(value)
}

import { isRecord, payloadGuards } from "./payload-guards.js"

/** Decode an untrusted websocket frame into the shared discriminated union. */
export function decodeGatewayEvent(value: unknown): GatewayEvent | null {
  if (!isRecord(value) || !isGatewayEventName(value.event)) return null
  if (!payloadGuards[value.event](value.payload)) return null
  return value as GatewayEvent
}

export function isGatewayEvent(value: unknown): value is GatewayEvent {
  return decodeGatewayEvent(value) !== null
}
export * from "./human-note-frames.js"
