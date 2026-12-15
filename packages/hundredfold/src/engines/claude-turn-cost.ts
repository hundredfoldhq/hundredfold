import { costOfUsage, type ModelUsage } from "../shared/model-pricing.js";
import type { EngineResult } from "../shared/types.js";
import type { TurnTranscripts, TurnTranscriptsRead } from "./claude-turn-transcripts.js";

/** One model request a transcript records: the model that answered it, and its tokens. */
interface TranscriptRequest {
  model?: string;
  usage: ModelUsage;
}

/** Which transcript entries are one turn's, by the gateway's clock. */
export interface TurnWindow {
  /** When the turn started. */
  from: number;
  /** Where its sub-agents' entries start: at the end of the last costed turn when that is earlier, because a
   *  background sub-agent works on between turns. */
  subagentsFrom: number;
  /** Where its sub-agents' entries end. Later ones are the next turn's. */
  until: number;
}

/** What a set of requests came to. `unpricedTurns` counts those whose model has no known price, in the unit of
 *  `turns`; `cost` is what the others came to, and absent when there were none. */
interface Spend {
  cost?: number;
  turns: number;
  unpricedTurns: number;
}

/** When a transcript line was written. */
export function transcriptLineTimestampMs(msg: any): number | undefined {
  const raw = msg?.timestamp ?? msg?.created_at ?? msg?.createdAt;
  const at = typeof raw === "string" ? Date.parse(raw) : raw;
  return Number.isFinite(at) ? at : undefined;
}

/** A request's usage record as priceable tokens. A cache write that does not say how long it is kept counts
 *  as a five-minute one, the API's default. */
function requestUsage(usage: any): ModelUsage {
  const cacheWrites = Number(usage.cache_creation_input_tokens ?? 0);
  const cacheWrites1h = Math.min(cacheWrites, Number(usage.cache_creation?.ephemeral_1h_input_tokens ?? 0));
  return {
    inputTokens: Number(usage.input_tokens ?? 0),
    cachedInputTokens: Number(usage.cache_read_input_tokens ?? 0),
    cacheWriteInputTokens: cacheWrites - cacheWrites1h,
    cacheWrite1hInputTokens: cacheWrites1h,
    outputTokens: Number(usage.output_tokens ?? 0),
  };
}

/** One transcript line that records a model request. */
interface RequestEntry {
  id?: string;
  at?: number;
  request: TranscriptRequest;
}

/** The request a transcript line records, or undefined when it records none. */
function requestEntry(line: string): RequestEntry | undefined {
  let msg: any;
  try { msg = JSON.parse(line); } catch { return undefined; }
  if (msg?.type !== "assistant" || !msg.message?.usage) return undefined;
  const { id, model, usage } = msg.message;
  return {
    ...(typeof id === "string" ? { id } : {}),
    at: transcriptLineTimestampMs(msg),
    request: { ...(typeof model === "string" && model ? { model } : {}), usage: requestUsage(usage) },
  };
}

/** Whether this is the first entry of its request. A later one can only add the output tokens the first had yet to
 *  report. Entries without an id are always counted (can't dedupe what we can't key). */
function isFirstEntry({ id, request }: RequestEntry, seen: Map<string, TranscriptRequest>): boolean {
  if (id === undefined) return true;
  const met = seen.get(id);
  if (!met) {
    seen.set(id, request);
    return true;
  }
  if ((request.usage.outputTokens ?? 0) > (met.usage.outputTokens ?? 0)) met.usage = request.usage;
  return false;
}

/**
 * The model requests a Claude transcript records, each with its own model and usage.
 *
 * `afterMs` scopes them to ONE turn. A Claude transcript is cumulative — it
 * holds every turn of the session — so an unscoped read returns the session to
 * date. Callers that ADD the result to a running total (accumulateSessionCost)
 * must pass the turn's start time, or an N-turn session is counted
 * quadratically. Codex reports a per-run delta already; this is what makes the
 * two engines agree. An untimestamped line can't be placed in a turn, so a
 * scoped read skips it rather than attribute another turn's tokens to this one.
 *
 * `seen` holds the requests already met by id, in this transcript or another.
 * One request is several entries (one per content block), all with the same id
 * and usage, and a forked sub-agent's transcript opens with a copy of the entry
 * that launched it, whose usage can be an early one with few output tokens: the
 * fullest counts. A request is where its first entry is, so one that began
 * before the turn is not the turn's, whatever it went on to write. Entries from
 * `beforeMs` on are left unseen, for the turn they belong to.
 */
export function transcriptRequests(
  content: string,
  afterMs = Number.NEGATIVE_INFINITY,
  beforeMs = Number.POSITIVE_INFINITY,
  seen: Map<string, TranscriptRequest> = new Map(),
): TranscriptRequest[] {
  // Not a number compares false with any bound, so a scoped read takes no untimestamped entry.
  const undated = Number.isFinite(afterMs) ? Number.NaN : afterMs;
  return content.split("\n")
    .map(requestEntry)
    .filter((entry) => entry !== undefined)
    .filter((entry) => {
      const at = entry.at ?? undated;
      return at < beforeMs && isFirstEntry(entry, seen) && at >= afterMs;
    })
    .map((entry) => entry.request);
}

/** One request's cost. Claude Code writes its own notices (an API error, an interruption) as assistant entries
 *  from the model "<synthetic>" with no tokens: those reached no model and cost nothing. */
function requestCost(request: TranscriptRequest, model: string | undefined): number | undefined {
  if (!Object.values(request.usage).some((tokens) => tokens > 0)) return 0;
  return costOfUsage(request.model ?? model, request.usage);
}

/** Each request is priced as the model its entry names, because `model` is often an alias ("opus") that moves
 *  to a newer model at a different price. */
function priceRequests(requests: TranscriptRequest[], model: string | undefined): Spend {
  const costs = requests.map((request) => requestCost(request, model));
  const priced = costs.filter((cost) => cost !== undefined);
  return {
    ...(priced.length > 0 ? { cost: priced.reduce((sum, cost) => sum + cost, 0) } : {}),
    turns: costs.length,
    unpricedTurns: costs.length - priced.length,
  };
}

/** What ONE turn spent: in its session's own transcript, and in that and its sub-agents' together. */
export function turnSpend(read: TurnTranscripts, model: string | undefined, window: TurnWindow): { own: Spend; all: Spend } {
  const offset = read.clockOffsetMs;
  const seen = new Map<string, TranscriptRequest>();
  const own = transcriptRequests(read.main, window.from + offset, undefined, seen);
  const subagents = transcriptRequests(read.subagents, window.subagentsFrom + offset, window.until + offset, seen);
  return { own: priceRequests(own, model), all: priceRequests([...own, ...subagents], model) };
}

/** Record that what the turn spent is not known. It still answers for its sub-agents' window: their spend is part of what is not known. */
function applyUnknownCost(result: EngineResult): boolean {
  delete result.cost;
  result.unpricedTurns = result.numTurns || 1;
  return true;
}

/** Put a turn's cost on its result, however the turn ended: one stopped part-way has spent its tokens too. Returns
 *  whether the turn now answers for its sub-agents' window.
 *
 *  A read that failed makes the cost unknown, never what little was read. So does a transcript with none of the
 *  requests behind the turn's answer (`hasAnswer`): its sub-agents' alone are not the turn's cost. */
export function applyTurnCost(result: EngineResult, read: TurnTranscriptsRead, model: string | undefined, window: TurnWindow, hasAnswer = false): boolean {
  if (read === "missing") return false;
  if (read === "unreadable") return applyUnknownCost(result);
  const spend = turnSpend(read, model, window);
  if (hasAnswer && spend.own.turns === 0) return applyUnknownCost(result);
  return applySpend(result, spend);
}

/** A failed turn that reached no model keeps the turn count it settled with, because no cost and no turns is how
 *  `isDeadSessionError` knows a stale resume id; what sub-agents spent before it is left for the next turn. */
function applySpend(result: EngineResult, { own, all }: { own: Spend; all: Spend }): boolean {
  const reachedNoModel = !!result.error && !own.cost && own.unpricedTurns === 0;
  const spend = reachedNoModel ? own : all;
  if (spend.turns === 0) return false;
  result.cost = spend.cost;
  result.unpricedTurns = spend.unpricedTurns;
  if (!reachedNoModel) result.numTurns = spend.turns;
  return !reachedNoModel;
}
