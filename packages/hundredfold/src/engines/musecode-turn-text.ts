import type { StreamDelta, TurnTokenUsage } from "../shared/types.js";
import { redactedInputStart, redactedStart } from "../shared/tool-detail.js";
import { mergeTokenUsage } from "../shared/turn-usage.js";
import { extractActivityReceiptId } from "../shared/activity-receipts.js";

/**
 * The pure parts of reading a Muse turn: typed values out of loose notification
 * params, and the words the live view shows for what happened.
 */

/**
 * What every result carries once the conversation exists: one turn, and an
 * explicit statement that it is intact. Muse reports no cost until a catalog
 * supplies rates, and its errors are provider text that can contain anything,
 * so neither may decide that a resumable conversation is dead.
 */
export const CONVERSATION_KEPT = { numTurns: 1, conversationIntact: true } as const;

/** What a model costs per million tokens, as the catalog (`model/list`) states it. */
export interface MuseModelCost {
  input: number;
  cached: number;
  output: number;
}

export interface TokenUsage {
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

/** The turn's failure as the server states it. */
export interface MuseTurnError {
  kind: string;
  message: string;
  quota?: { limitKind: string; resetsAtMs: number };
  retryable?: boolean;
}

/** A tool call as it is built up over its started, updated and completed items. */
export interface ToolItem {
  announced: boolean;
  name: string | undefined;
  args: string | undefined;
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

export function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

export function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** "1s", "1.5s", "2m 5s": a retry delay for a status line. */
export function formatRetryDelay(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)}s`;
  const whole = Math.round(seconds);
  const rest = whole % 60;
  return rest ? `${Math.floor(whole / 60)}m ${rest}s` : `${Math.floor(whole / 60)}m`;
}

/** The status line for a `turn/modelRetryScheduled`: what failed, and which try is next. */
export function describeModelRetry(params: Record<string, unknown>): string {
  const kind = (str(params.errorKind) ?? "error").replace(/_/g, " ");
  const http = num(params.httpStatus);
  const next = num(params.nextAttempt) ?? (num(params.attempt) ?? 0) + 1;
  const max = num(params.maxAttempts);
  const delay = num(params.retryDelayMs);
  return `Muse Code ${kind}${http === undefined ? "" : ` (HTTP ${http})`}; retry ${next}${max === undefined ? "" : `/${max}`}`
    + (delay === undefined ? "" : ` in ${formatRetryDelay(delay)}`);
}

/** A one-line summary of a tool call for the live view: its name and the thing it acts on. */
export function describeMuseToolCall(name: string | undefined, args: string | undefined): string {
  const tool = name ?? "tool";
  let parsed: Record<string, unknown> | undefined;
  if (args) {
    try {
      parsed = asRecord(JSON.parse(args));
    } catch {
      parsed = undefined;
    }
  }
  const detail = ["command", "path", "file_path", "filePath", "pattern", "query", "url"].map((k) => str(parsed?.[k])).find(Boolean);
  return detail ? `${tool}: ${detail}` : `Running ${tool}`;
}

/** USD for a turn's usage at a model's per-million-token rates. `cachedTokens` is read as a part of `inputTokens`. */
export function museTurnCost(usage: TokenUsage | undefined, rates: MuseModelCost | undefined): number | undefined {
  if (!usage || !rates) return undefined;
  const cached = Math.min(usage.cachedTokens, usage.inputTokens);
  const cost = ((usage.inputTokens - cached) * rates.input + cached * rates.cached + usage.outputTokens * rates.output) / 1_000_000;
  return cost > 0 ? cost : undefined;
}

/**
 * A turn's usage as `EngineResult.usage`: the four kinds, with none inside another, and of the same tokens
 * {@link museTurnCost} bills: `cachedTokens` is the cache reads, taken out of `inputTokens` (never more than it holds).
 *
 * Muse counts them inside the input: the cost bills `inputTokens - cachedTokens` at the input rate and `cachedTokens`
 * at the cached one. That is the premise, and it is not verified against a real cached turn. `cacheReadTokens`, which
 * a host may send as well, is not used: the repository reads it two ways (the tests pair it with `cachedTokens`, while
 * `contextTokens()` adds it to the input), so it is neither assumed to be the same count nor added.
 * `cacheWriteTokens` is outside the input, as `contextTokens()` has it; no price here covers it. A usage with no token
 * in it is none.
 */
export function museTurnUsage(usage: TokenUsage | undefined, cost: number | undefined): TurnTokenUsage[] | undefined {
  if (!usage) return undefined;
  const cacheRead = Math.min(usage.cachedTokens, usage.inputTokens);
  return mergeTokenUsage([{
    inputTokens: usage.inputTokens - cacheRead,
    outputTokens: usage.outputTokens,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: usage.cacheWriteTokens ?? 0,
    ...(cost === undefined ? {} : { cost }),
  }]);
}

export function numOr(value: unknown, fallback: number): number {
  return num(value) ?? fallback;
}

/** The server's failure object, or undefined when the turn carried none. */
export function parseTurnError(error: Record<string, unknown> | undefined, reason: string | undefined): MuseTurnError | undefined {
  if (!error) return undefined;
  const quota = asRecord(error.quota);
  const resetsAtMs = num(quota?.resetsAtMs);
  return {
    kind: str(error.kind) ?? "unknown",
    message: str(error.message) ?? reason ?? "Muse Code reported an error with no message",
    ...(quota && resetsAtMs !== undefined ? { quota: { limitKind: str(quota.limitKind) ?? "quota", resetsAtMs } } : {}),
    ...(typeof error.retryable === "boolean" ? { retryable: error.retryable } : {}),
  };
}

export function parseTokenUsage(usage: Record<string, unknown> | undefined): TokenUsage | undefined {
  if (!usage) return undefined;
  const cacheRead = num(usage.cacheReadTokens);
  const cacheWrite = num(usage.cacheWriteTokens);
  return {
    inputTokens: numOr(usage.inputTokens, 0),
    cachedTokens: numOr(usage.cachedTokens, 0),
    outputTokens: numOr(usage.outputTokens, 0),
    ...(cacheRead === undefined ? {} : { cacheReadTokens: cacheRead }),
    ...(cacheWrite === undefined ? {} : { cacheWriteTokens: cacheWrite }),
  };
}

export interface MuseUsageSnapshot {
  observedAtMs: number;
  tier: string;
  window: { usedPercent: number; windowDurationMins: number; resetsAtMs: number };
  weekly: { usedPercent: number; resetsAtMs: number };
}

/** `usage/changed`'s params as a snapshot, or undefined when they are not one. */
export function parseUsageChanged(params: Record<string, unknown>): MuseUsageSnapshot | undefined {
  const window = asRecord(params.window);
  const weekly = asRecord(params.weekly);
  const observedAtMs = num(params.observedAtMs);
  if (!window || !weekly || observedAtMs === undefined) return undefined;
  return {
    observedAtMs,
    tier: str(params.tier) ?? "",
    window: {
      usedPercent: numOr(window.usedPercent, 0),
      windowDurationMins: numOr(window.windowDurationMins, 0),
      resetsAtMs: numOr(window.resetsAtMs, 0),
    },
    weekly: { usedPercent: numOr(weekly.usedPercent, 0), resetsAtMs: numOr(weekly.resetsAtMs, 0) },
  };
}

/** Two usage counters summed; either may be absent. */
export function addTokenUsage(a: TokenUsage | undefined, b: TokenUsage | undefined): TokenUsage | undefined {
  if (!a || !b) return a ?? b;
  const sum = (x: number | undefined, y: number | undefined) => (x === undefined && y === undefined ? undefined : (x ?? 0) + (y ?? 0));
  const cacheRead = sum(a.cacheReadTokens, b.cacheReadTokens);
  const cacheWrite = sum(a.cacheWriteTokens, b.cacheWriteTokens);
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    cachedTokens: a.cachedTokens + b.cachedTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    ...(cacheRead === undefined ? {} : { cacheReadTokens: cacheRead }),
    ...(cacheWrite === undefined ? {} : { cacheWriteTokens: cacheWrite }),
  };
}

/** The short `input` of a call's arguments. They are JSON as a rule, where a key can say that its value is secret. */
function argsStart(args: string): string {
  try {
    return redactedInputStart(JSON.parse(args), 200);
  } catch {
    return redactedStart(args, 200);
  }
}

export function toolUseDelta(entry: ToolItem, toolId: string): StreamDelta {
  return {
    type: "tool_use",
    content: describeMuseToolCall(entry.name, entry.args),
    ...(entry.name ? { toolName: entry.name } : {}),
    toolId,
    ...(entry.args ? { input: argsStart(entry.args) } : {}),
  };
}

/**
 * What a finished tool call shows. Muse's shell tool reports a JSON envelope
 * (`{"exit_code": 0, "output": "…", …}`); the output is what the live view wants,
 * and the exit code only when it is not zero.
 */
export function toolOutputText(visibleOutput: unknown, failureReason?: string): string {
  if (typeof visibleOutput !== "string") return failureReason ?? "";
  try {
    const envelope = asRecord(JSON.parse(visibleOutput));
    if (typeof envelope?.output === "string") {
      const code = num(envelope.exit_code);
      return code ? `${envelope.output}${envelope.output && !envelope.output.endsWith("\n") ? "\n" : ""}(exit code ${code})` : envelope.output;
    }
  } catch {
    /* not an envelope: show it as it is */
  }
  return visibleOutput;
}

export function toolResultDelta(entry: ToolItem, toolId: string, item: Record<string, unknown>, status: string): StreamDelta {
  const output = toolOutputText(item.visibleOutput, str(item.failureReason));
  const activityReceiptId = extractActivityReceiptId(output, { isError: status !== "completed" });
  return {
    type: "tool_result",
    content: redactedStart(output, 500),
    ...(entry.name ? { toolName: entry.name } : {}),
    toolId,
    ...(activityReceiptId ? { activityReceiptId } : {}),
  };
}
