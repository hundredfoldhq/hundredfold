/** The runtime half of the event protocol: one guard per event name, checking an
 *  untrusted frame's payload against the shape ./index.js declares for it. Kept
 *  beside the map rather than in it so the protocol reads as a list of events. */
import type { GatewayEventMap, GatewayEventName } from "./index.js"
import { CHAT_CHANGE_ACTIONS, CHAT_DELTA_TYPES, CHAT_STATUSES, CHAT_STOP_REASONS } from "./chat-frames.js"
import type { CompanyChangedEvent, JsonValue, MessageMediaWire } from "./payloads.js"

type WireRecord = Record<string, unknown>

const deltaTypes = new Set<GatewayEventMap["session:delta"]["type"]>([
  "text",
  "text_snapshot",
  "thinking",
  "tool_use",
  "tool_update",
  "tool_result",
  "status",
  "error",
  "context",
  "block",
  "tone",
])

export function isRecord(value: unknown): value is WireRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isString(value: unknown): value is string {
  return typeof value === "string"
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value)
}

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || isString(value)
}

function isOptionalNumber(value: unknown): value is number | undefined {
  return value === undefined || isNumber(value)
}

function isOptionalStringArray(value: unknown): value is string[] | undefined {
  return value === undefined || (Array.isArray(value) && value.every(isString))
}

function isOptionalBoolean(value: unknown): value is boolean | undefined {
  return value === undefined || typeof value === "boolean"
}

function isJsonValue(value: unknown): value is JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true
  if (isNumber(value)) return true
  if (Array.isArray(value)) return value.every(isJsonValue)
  return isRecord(value) && Object.values(value).every(isJsonValue)
}

function isEmptyPayload(value: unknown): value is Record<string, never> {
  return isRecord(value) && Object.keys(value).length === 0
}

function isNullableString(value: unknown): value is string | null {
  return value === null || isString(value)
}

function isOptionalJsonObject(value: unknown): boolean {
  return value === undefined || (isRecord(value) && isJsonValue(value))
}

function isDeltaType(value: unknown): value is GatewayEventMap["session:delta"]["type"] {
  return isString(value) && deltaTypes.has(value as GatewayEventMap["session:delta"]["type"])
}

function isSessionIdPayload(value: unknown): value is { sessionId: string } {
  return isRecord(value) && isString(value.sessionId)
}

function isMessageMedia(value: unknown): value is MessageMediaWire {
  return isRecord(value)
    && (value.type === "image" || value.type === "audio" || value.type === "video" || value.type === "file")
    && isString(value.url)
    && isOptionalString(value.name)
    && isOptionalString(value.mimeType)
    && isOptionalNumber(value.size)
}

function isTodoChange(value: WireRecord): boolean {
  return isString(value.action)
    && isString(value.id)
    && isOptionalString(value.sessionId)
    // A board member's `removed` frame names only the Todo's id: it carries no version, because the Todo is no longer theirs to read.
    && (value.action === "removed" ? value.version === undefined || isNumber(value.version) : isNumber(value.version))
    && isOptionalJsonObject(value.value)
    && (value.fromDepartment === undefined || isNullableString(value.fromDepartment))
}

/** A project's change, which names its department, or a memory store's, which may name no one entry. */
function isPlacedChange(value: WireRecord): boolean {
  if (!isString(value.action)) return false
  if (value.entity === "project") return isString(value.id) && isString(value.department)
  return value.entity === "memory" && isNullableString(value.id) && isString(value.store)
}

function isCompanyChangedEvent(value: unknown): value is CompanyChangedEvent {
  if (!isRecord(value)) return false
  switch (value.entity) {
    case "todo":
      return isTodoChange(value)
    case "sprint":
    case "department":
      return isString(value.action) && isString(value.id)
    case "calendar":
      return isString(value.owner) && isString(value.kind)
    case "access":
      return true
    default:
      return isPlacedChange(value)
  }
}

function isSessionCompleted(value: unknown): boolean {
  return isRecord(value)
    && isString(value.sessionId)
    && isNullableString(value.result)
    && isNullableString(value.error)
    && isOptionalString(value.employee)
    && (value.title === undefined || isNullableString(value.title))
    && isOptionalNumber(value.cost)
    && isOptionalNumber(value.durationMs)
}

function isSessionDelta(value: unknown): boolean {
  return isRecord(value)
    && isString(value.sessionId)
    && isDeltaType(value.type)
    && isString(value.content)
    && hasOptionalDeltaToolFields(value)
    && (value.block === undefined || isJsonValue(value.block))
}

function hasOptionalDeltaToolFields(value: Record<string, unknown>): boolean {
  return isOptionalString(value.toolName)
    && isOptionalString(value.toolId)
    && isOptionalString(value.activityReceiptId)
    && isOptionalString(value.agentId)
    && isOptionalString(value.input)
    && isOptionalJsonObject(value.toolDetail)
    && isOptionalBoolean(value.sidechain)
    && isOptionalNumber(value.streamBlock)
    && isOptionalNumber(value.offset)
}

function isSessionAttachment(value: unknown): boolean {
  return isRecord(value)
    && isString(value.sessionId)
    && isString(value.id)
    && isString(value.content)
    && Array.isArray(value.media)
    && value.media.every(isMessageMedia)
    && isNumber(value.timestamp)
}

function isSessionBackground(value: unknown): boolean {
  if (!isRecord(value) || !isString(value.sessionId) || !isString(value.transportState)) return false
  if (!isOptionalString(value.status)) return false
  return value.backgroundActivity === null || isBackgroundActivity(value.backgroundActivity)
}

function isBackgroundActivity(value: unknown): boolean {
  return isRecord(value)
    && isNumber(value.activeStreams)
    && isOptionalNumber(value.activeAgents)
    && isOptionalNumber(value.activeMonitors)
    && isOptionalNumber(value.backgroundAgents)
    && isOptionalBoolean(value.backgroundRerun)
    && isString(value.lastActivityAt)
}

/** A record with these keys and no others: a frame that carries anything more is not one the gateway built. */
function hasOnly(value: WireRecord, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key))
}

const isMember = <T extends string>(list: readonly T[], value: unknown): value is T => isString(value) && (list as readonly string[]).includes(value)

const CHAT_STATE_KEYS = ["id", "action", "title", "status", "lastActivity", "archived", "stopped", "closed", "error"]

function isChatStop(value: unknown): boolean {
  return value === null
    || (isRecord(value) && hasOnly(value, ["by", "reason", "at"]) && (value.by === "you" || value.by === "owner")
      && isMember(CHAT_STOP_REASONS, value.reason) && isString(value.at))
}

function isChatState(value: WireRecord): boolean {
  return hasOnly(value, CHAT_STATE_KEYS)
    && isNullableString(value.title)
    && isMember(CHAT_STATUSES, value.status)
    && isString(value.lastActivity)
    && typeof value.archived === "boolean"
    && isChatStop(value.stopped)
    && typeof value.closed === "boolean"
    && isOptionalString(value.error)
}

function isChatChanged(value: unknown): boolean {
  if (!isRecord(value) || !isString(value.id) || !isMember(CHAT_CHANGE_ACTIONS, value.action)) return false
  return value.action === "deleted" ? hasOnly(value, ["id", "action"]) : isChatState(value)
}

function isChatDelta(value: unknown): boolean {
  return isRecord(value)
    && hasOnly(value, ["id", "type", "content", "streamBlock", "offset"])
    && isString(value.id)
    && isMember(CHAT_DELTA_TYPES, value.type)
    && isString(value.content)
    && isOptionalNumber(value.streamBlock)
    && isOptionalNumber(value.offset)
}

type PayloadGuard = (value: unknown) => boolean

/**
 * One guard per event, keyed by name. `Record<GatewayEventName, …>` is what
 * keeps the set exhaustive: adding an event to `GatewayEventMap` without a
 * guard for it fails to compile.
 */
export const payloadGuards: Record<GatewayEventName, PayloadGuard> = {
  "session:started": (value) => isRecord(value) && isString(value.sessionId) && isOptionalBoolean(value.userTurn) && isOptionalStringArray(value.messageIds),
  "session:created": isSessionIdPayload,
  "session:updated": (value) => isRecord(value) && isString(value.sessionId) && isOptionalString(value.title),
  "session:deleted": isSessionIdPayload,
  "session:archived": (value) => isRecord(value) && isString(value.sessionId) && value.reason === "todo-done",
  "session:stopped": isSessionIdPayload,
  "session:external-turn": isSessionIdPayload,
  "session:terminal-wait": (value) => isRecord(value) && isString(value.sessionId) && typeof value.waiting === "boolean",
  "session:compacted": (value) =>
    isRecord(value) && isString(value.sessionId) && isOptionalNumber(value.preTokens) && isOptionalNumber(value.postTokens),
  "session:interrupted": (value) => isRecord(value) && isString(value.sessionId) && isString(value.reason),
  "session:completed": isSessionCompleted,
  "session:delta": isSessionDelta,
  "session:notification": (value) =>
    isRecord(value) && isString(value.sessionId) && isString(value.message) && isOptionalJsonObject(value.meta)
      && isOptionalString(value.messageId),
  "session:attachment": isSessionAttachment,
  "session:background": isSessionBackground,
  "queue:updated": (value) =>
    isRecord(value)
      && isString(value.sessionId)
      && isString(value.sessionKey)
      && isOptionalNumber(value.depth)
      && isOptionalBoolean(value.paused)
      && isOptionalString(value.withdrawnMessageId)
      && isOptionalStringArray(value.withdrawnMessageIds),
  "scheduled-messages:updated": isSessionIdPayload,
  "hooks:run": (value) => isRecord(value) && isString(value.id) && isString(value.hook) && isString(value.status),
  "chat:changed": isChatChanged,
  "chat:delta": isChatDelta,
  "company:changed": isCompanyChangedEvent,
  "pins:changed": isEmptyPayload,
  "notes:changed": (value) =>
    isRecord(value)
      && isString(value.path)
      && isString(value.revision)
      && (value.action === "created" || value.action === "updated"),
  "human-notes:changed": (value) => isRecord(value) && isString(value.id) && isString(value.action),
  "org:changed": isEmptyPayload,
  "config:reloaded": isEmptyPayload,
  "skills:changed": isEmptyPayload,
  "apps:changed": (value) => isRecord(value) && isOptionalString(value.id),
  "work-grants:changed": (value) => isRecord(value) && isString(value.host),
  "app:notice": (value) =>
    isRecord(value)
      && isString(value.appId)
      && isString(value.message)
      && (value.level === "info" || value.level === "warning" || value.level === "error"),
  "cron:reloaded": isEmptyPayload,
  "cron:run-finished": (value) =>
    isRecord(value) && isString(value.jobId) && (value.status === "success" || value.status === "error"),
  "engines:updated": isEmptyPayload,
  "voice:install": (value) =>
    isRecord(value)
      && ["not_installed", "installing", "ready", "failed"].includes(String(value.state))
      && isNumber(value.progress)
      && isOptionalString(value.reason),
}
