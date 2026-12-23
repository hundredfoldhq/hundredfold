import { costOfUsage, type ModelUsage } from '../shared/model-pricing.js';
import { mergeTokenUsage, tokenUsageOf } from '../shared/turn-usage.js';
import type { EngineResult } from '../shared/types.js';
import { CODEX_SESSIONS_DIR, findLastCodexTokenCount, forEachCodexTokenCount, latestCodexTranscript } from './codex-transcript.js';

/**
 * Most-recent-turn input-context size from a codex per-turn usage object.
 * codex's `cached_input_tokens` is a SUBSET of `input_tokens` (OpenAI semantics),
 * so the window fill is `input_tokens` alone — summing would double-count.
 * Best-effort: returns undefined on any shape mismatch.
 */
export function extractCodexContextTokens(usage: unknown): number | undefined {
  if (!usage || typeof usage !== "object") return undefined;
  const last = (usage as Record<string, unknown>).last_token_usage;
  if (last && typeof last === "object") {
    return positiveTokens((last as Record<string, unknown>).input_tokens);
  }
  const n = Number((usage as Record<string, unknown>).input_tokens ?? 0);
  // Some Codex CLI builds report cumulative/billed input tokens here, not the
  // active context window. A value above any supported Codex window is unusable
  // for the UI context meter, so omit it instead of showing impossible values
  // like 9282k/272k.
  if (n > 1_000_000) return undefined;
  return positiveTokens(n);
}

function positiveTokens(value: unknown): number | undefined {
  const tokens = Number(value ?? 0);
  return Number.isFinite(tokens) && tokens > 0 ? tokens : undefined;
}

export interface CodexTokenUsage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}

export function extractCodexTokenUsage(usage: unknown): CodexTokenUsage | undefined {
  if (!usage || typeof usage !== "object") return undefined;
  const record = usage as Record<string, unknown>;
  const inputTokens = Number(record.input_tokens ?? 0);
  const cachedInputTokens = Number(record.cached_input_tokens ?? 0);
  const outputTokens = Number(record.output_tokens ?? 0);
  if (![inputTokens, cachedInputTokens, outputTokens].every(Number.isFinite)) return undefined;
  return {
    inputTokens: Math.max(0, inputTokens),
    cachedInputTokens: Math.max(0, cachedInputTokens),
    outputTokens: Math.max(0, outputTokens),
  };
}

export function codexUsageDelta(start: CodexTokenUsage, end: CodexTokenUsage): ModelUsage {
  const inputTokens = Math.max(0, end.inputTokens - start.inputTokens);
  const cachedInputTokens = Math.min(
    inputTokens,
    Math.max(0, end.cachedInputTokens - start.cachedInputTokens),
  );
  return {
    inputTokens: inputTokens - cachedInputTokens,
    cachedInputTokens,
    outputTokens: Math.max(0, end.outputTokens - start.outputTokens),
  };
}





/**
 * What a codex turn used and what it cost: the counters' growth over the turn, with cached tokens (a subset of codex's
 * input) taken out of the input so that no token is in two kinds. Both are of exactly the same tokens, and `cost` is
 * absent for a model with no known price while its `usage` is not.
 */
export function codexTurnSpend(
  model: string | undefined, start: CodexTokenUsage, end: CodexTokenUsage,
): Pick<EngineResult, 'cost' | 'usage'> {
  const delta = codexUsageDelta(start, end);
  const cost = costOfUsage(model, delta);
  const usage = mergeTokenUsage([tokenUsageOf(model, delta, cost)]);
  return { ...(cost === undefined ? {} : { cost }), ...(usage ? { usage } : {}) };
}

/** The counters a rollout `file` had in its first `end` bytes (all of it when omitted): its last `token_count` that
 *  carries them. Undefined when the file is missing, or holds none. */
export function codexRolloutTotalUsage(file: string, end?: number): CodexTokenUsage | undefined {
  const payload = findLastCodexTokenCount(file, end, (p) => !!extractCodexTokenUsage(p.info?.total_token_usage));
  return payload ? extractCodexTokenUsage(payload.info?.total_token_usage) : undefined;
}

/** The thread's counters as its rollout last had them. Every turn counts on from this, whichever engine ran the turns
 *  before it, because the rollout is the one record both write. Undefined when the rollout is missing or holds none. */
export function lastCodexTranscriptTotalUsage(threadId: string, root = CODEX_SESSIONS_DIR): CodexTokenUsage | undefined {
  const file = latestCodexTranscript(threadId, root);
  return file ? codexRolloutTotalUsage(file) : undefined;
}

/** A new thread's counters before its first request. */
export const NO_CODEX_USAGE: CodexTokenUsage = Object.freeze({ inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 });

export function lastCodexTranscriptContextTokens(sessionId: string, root = CODEX_SESSIONS_DIR): number | undefined {
  let last: number | undefined;
  forEachCodexTokenCount(sessionId, root, (payload) => {
    const ctx = extractCodexContextTokens(payload.info?.last_token_usage);
    if (ctx) last = ctx;
  });
  return last;
}
