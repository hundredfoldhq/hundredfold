import { get, post } from "./api"

/**
 * The context meter's two calls. They live outside `lib/api.ts` to keep that
 * file from growing further. The shapes
 * mirror `GET /api/sessions/:id/context-usage` and `POST /api/sessions/:id/compact`
 * on the gateway — change both.
 */

export type CompactRefusalCode =
  | "busy"
  | "queued"
  | "compacting"
  | "cooldown"
  | "unsupported"
  | "no-conversation"
  | "terminal"
  | "stopped"

export interface ContextUsageWire {
  sessionId: string
  engine: string
  /** The model the session runs. */
  model: string | null
  /** Registry label for that model, when known. */
  modelLabel: string | null
  /** Null = unknown (fresh chat, just compacted without a size, engine reports none). */
  contextTokens: number | null
  /** Null = unknown. */
  contextWindow: number | null
  autoCompact: {
    enabled: boolean
    budgetTokens: number | null
    /** The cold-cache trigger's settings; null for an engine that cannot compact. */
    coldTrigger: { enabled: boolean; minContextTokens: number; cacheWindowSeconds: number } | null
    /** ISO time the engine's prompt cache was last refreshed (the clock the cold trigger reads); null = nothing says. */
    lastActivityAt: string | null
  }
  compact: {
    available: boolean
    /** Present iff `!available`. */
    reason?: { code: CompactRefusalCode; message: string }
    /** ISO time; only for the `cooldown` code. */
    retryAt?: string
  }
}

export interface CompactQueuedWire {
  status: "queued"
  sessionId: string
  engine: string
}

export const contextUsageApi = {
  getContextUsage: (sessionId: string) =>
    get<ContextUsageWire>(`/api/sessions/${encodeURIComponent(sessionId)}/context-usage`),
  compactSession: (sessionId: string) =>
    post<CompactQueuedWire>(`/api/sessions/${encodeURIComponent(sessionId)}/compact`),
}
