import { costOfUsage, type ModelUsage } from "../shared/model-pricing.js";
import type { CostMark, StoredCostMark } from "../shared/cost-mark.js";
import type { EngineResult, TurnTokenUsage } from "../shared/types.js";
import { mergeTokenUsage, tokenUsageOf, usageField } from "../shared/turn-usage.js";
import type { TurnTranscripts, TurnTranscriptsRead } from "./claude-turn-transcripts.js";

/** One model request, put together from every entry that records it. */
interface TranscriptRequest {
  /** When its first entry was written. */
  at: number;
  /** The session's own, rather than one of its sub-agents'. */
  own: boolean;
  model?: string;
  /** Absent when it was made and what it used is not recorded. */
  usage?: ModelUsage;
  /** The API's own id for it. */
  requestId?: string;
  /** Sent, and nothing is recorded of how it ended. */
  unanswered?: boolean;
}

/** What to count. */
export interface SpendWindow {
  /** When the turn started, by the gateway's clock. */
  turnFrom: number;
  /** The conversation the transcripts are of. */
  conversation: string;
  /** What of it is counted already. */
  stored?: StoredCostMark;
  /** Where counting starts without a mark, when that is before `turnFrom`. */
  since?: number;
  /** The process that wrote the transcripts has gone, so a request still unanswered never will be. */
  ended?: boolean;
}

/** What a set of requests came to. `unpricedTurns` counts those whose cost is not known, in the unit of `turns`;
 *  `cost` is what the others came to, and absent when there were none. */
export interface Spend {
  cost?: number;
  turns: number;
  unpricedTurns: number;
}

/** A `Spend`, and the tokens of the requests its `cost` is of, by model. A request is in both in the same measure:
 *  whole the first time it is counted, and later only the output tokens it has gained. */
interface PricedRequests {
  spend: Spend;
  usage?: TurnTokenUsage[];
}

/** How long a counted request stays listed in the mark: longer than an entry takes to reach the disk, or a request
 *  to finish once its first entry is written. */
const MARK_OVERLAP_MS = 5 * 60_000;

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

/** A transcript's entries that can be placed in time, in file order. One that cannot belongs to no turn. */
function datedEntries(content: string, mentions: string): Array<{ msg: any; at: number }> {
  return content.split("\n").flatMap((line) => {
    if (!line.includes(mentions)) return [];
    let msg: any;
    try { msg = JSON.parse(line); } catch { return []; }
    const at = transcriptLineTimestampMs(msg);
    return at === undefined ? [] : [{ msg, at }];
  });
}

const outputOf = ({ usage }: TranscriptRequest) => usage?.outputTokens ?? 0;

const modelName = (model: unknown) => (typeof model === "string" && model ? { model } : {});

/**
 * Add the requests a transcript records. One request is several entries (one per content block), all with the same
 * id, and a forked sub-agent's transcript opens with a copy of the entry that launched it. An early entry can have
 * few of the output tokens: the fullest counts. The request is where its first entry is.
 */
function addTranscript(requests: Map<string, TranscriptRequest>, content: string, own: boolean): void {
  for (const { msg, at } of datedEntries(content, '"usage"')) {
    if (msg.type !== "assistant" || !msg.message?.usage) continue;
    const { id, model } = msg.message;
    const key = typeof id === "string" ? id : `at:${at}`;
    const request: TranscriptRequest = { at, own, ...modelName(model), usage: requestUsage(msg.message.usage), requestId: msg.requestId };
    const met = requests.get(key);
    if (!met) requests.set(key, request);
    else {
      met.at = Math.min(met.at, at);
      if (outputOf(request) > outputOf(met)) met.usage = request.usage;
    }
  }
}

/** A request Claude Code logs apart from the conversation, as it does the one that summarises it for a compaction. */
interface LoggedCall extends TranscriptRequest {
  key: string;
  compacts: boolean;
}

/** The logged requests. Each is a chain of entries: what was sent, its prompt, and what came back with the usage. */
function loggedCalls(content: string): LoggedCall[] {
  const calls: LoggedCall[] = [];
  const chains = new Map<string, LoggedCall>();
  for (const { msg, at } of datedEntries(content, "uuid")) {
    const { sent, came, source } = msg.attachment ?? {};
    let call = chains.get(msg.parentUuid);
    if (sent) {
      call = { key: `call:${msg.uuid}`, at, own: true, compacts: source === "compact", ...modelName(sent.model), unanswered: true };
      calls.push(call);
    }
    if (!call) continue;
    chains.set(msg.uuid, call);
    if (came) Object.assign(call, { unanswered: false, requestId: came.requestId, usage: came.usage && requestUsage(came.usage) });
  }
  return calls;
}

/** Add the requests logged apart, leaving out any the transcripts hold too. A compaction that has none logged, as
 *  older versions of Claude Code leave it, is a request whose usage is not known. */
function addLoggedCalls(requests: Map<string, TranscriptRequest>, read: TurnTranscripts): void {
  const calls = loggedCalls(read.calls);
  const inTranscripts = new Set([...requests.values()].map(({ requestId }) => requestId));
  for (const call of calls) {
    if (!call.requestId || !inTranscripts.has(call.requestId)) requests.set(call.key, call);
  }
  let previous = Number.NEGATIVE_INFINITY;
  for (const at of compactionsIn(read.main)) {
    const summary = calls.find((call) => call.compacts && call.at > previous && call.at <= at);
    if (summary) summary.unanswered = false;
    else requests.set(`compaction:${at}`, { at, own: true });
    previous = at;
  }
}

/** Where each compaction a transcript records ended. */
function compactionsIn(content: string): number[] {
  return datedEntries(content, '"compact_boundary"').flatMap(({ msg, at }) => (msg.type === "system" && msg.subtype === "compact_boundary" ? [at] : []));
}

/** Whether a transcript records a compaction at or after `afterMs`. Its summary request is logged before that is. */
export function holdsCompaction(content: string, afterMs: number): boolean {
  return compactionsIn(content).some((at) => at >= afterMs);
}

/** Every model request the transcripts record. */
function requestsOf(read: TurnTranscripts): Map<string, TranscriptRequest> {
  const requests = new Map<string, TranscriptRequest>();
  addTranscript(requests, read.main, true);
  addTranscript(requests, read.subagents, false);
  addLoggedCalls(requests, read);
  return requests;
}

/** One request's cost. Claude Code writes its own notices (an API error, an interruption) as assistant entries
 *  from the model "<synthetic>" with no tokens: those reached no model and cost nothing. */
function requestCost({ model, usage }: TranscriptRequest, fallbackModel: string | undefined): number | undefined {
  if (!usage) return undefined;
  if (!Object.values(usage).some((tokens) => tokens > 0)) return 0;
  return costOfUsage(model ?? fallbackModel, usage);
}

/** What is new of a request counted with `before` output tokens, while it was still being answered: the rest of its answer, or nothing. */
function costOfTheRest(request: TranscriptRequest, model: string | undefined, before: number): number | undefined {
  if (outputOf(request) <= before) return undefined;
  const whole = requestCost(request, model);
  const counted = requestCost({ ...request, usage: { ...request.usage, outputTokens: before } }, model);
  return whole === undefined || counted === undefined ? undefined : whole - counted;
}

/** Nothing to record: no new request, no cost, and no tokens (output gained on a model with no known price has tokens only). */
const isNothing = ({ cost, turns }: Spend, usage?: TurnTokenUsage[]) => turns === 0 && !cost && !usage;

/** What a request adds to a count: its tokens and cost, whole when it is not counted yet, else the output it has gained
 *  since it was counted with `before`. A request counted as unknown, or one with nothing new, adds nothing. */
function requestSpend(request: TranscriptRequest, model: string | undefined, before: number | undefined): { usage?: TurnTokenUsage; cost?: number } {
  const ranOn = request.model ?? model;
  if (before === undefined) {
    const cost = requestCost(request, model);
    return { cost, ...(request.usage ? { usage: tokenUsageOf(ranOn, request.usage, cost) } : {}) };
  }
  const cost = costOfTheRest(request, model, before);
  const gained = outputOf(request) - before;
  if (!request.usage || gained <= 0) return { cost };
  return { cost, usage: tokenUsageOf(ranOn, { outputTokens: gained }, cost) };
}

/** What requests came to, less what each was counted with before. Each is priced as the model its entry names,
 *  because `model` is often an alias ("opus") that moves to a newer model at a different price. */
function priceRequests(requests: Array<[string, TranscriptRequest]>, model: string | undefined, counted: CostMark["counted"] = {}): PricedRequests {
  const spend: Spend = { turns: 0, unpricedTurns: 0 };
  const entries: TurnTokenUsage[] = [];
  for (const [key, request] of requests) {
    const before = counted[key];
    const { cost, usage } = requestSpend(request, model, before);
    if (cost !== undefined) spend.cost = (spend.cost ?? 0) + cost;
    if (usage) entries.push(usage);
    if (before !== undefined) continue;
    spend.turns += 1;
    if (cost === undefined) spend.unpricedTurns += 1;
  }
  const usage = mergeTokenUsage(entries);
  return { spend, ...(usage ? { usage } : {}) };
}

/** A request counted as unknown stays so, whatever is recorded of it later. */
const COUNTED_AS_UNKNOWN = Number.MAX_SAFE_INTEGER;

/** The mark that follows `before` once `requests` are counted. It never passes one that is still to be, begun at one of `leftAt`. */
function nextMark(requests: Array<[string, TranscriptRequest]>, before: CostMark, leftAt: number[]): CostMark {
  const latest = requests.reduce((max, [, { at }]) => Math.max(max, at), before.from);
  const from = Math.max(before.from, Math.min(latest - MARK_OVERLAP_MS, ...leftAt));
  const recent = requests.filter(([, { at }]) => at >= from);
  const countedAs = ([key, request]: [string, TranscriptRequest]) =>
    (before.counted[key] === COUNTED_AS_UNKNOWN || !request.usage ? COUNTED_AS_UNKNOWN : outputOf(request));
  return { from, counted: Object.fromEntries(recent.map((entry) => [entry[0], countedAs(entry)])) };
}

/** Where counting starts, by the transcript's clock, which is `offset` ahead of the gateway's. */
function countingStart({ turnFrom, stored, since }: SpendWindow, offset: number): number {
  if (!stored) return Math.min(turnFrom, since ?? turnFrom) + offset;
  return stored.mark.from + (stored.mark.gatewayClock ? offset : 0);
}

interface TurnSpend {
  own: Spend;
  all: Spend;
  /** The tokens of `own` and of `all`. */
  ownUsage?: TurnTokenUsage[];
  allUsage?: TurnTokenUsage[];
  mark: CostMark;
  inFlight: boolean;
}

/**
 * What the transcripts hold that is not counted yet (`all`), and the mark that says it now is.
 *
 * A transcript is cumulative: it holds every turn of the session, and the result is ADDED to a running total
 * (accumulateSessionCost), so a request must never be in two results. `own` is the part of the session's own
 * requests made since the turn started, counted before or not: it says whether the turn reached a model.
 * `inFlight` says that a request is still to be answered: it is left for a later count.
 */
export function turnSpend(read: TurnTranscripts, model: string | undefined, window: SpendWindow): TurnSpend {
  const { turnFrom, ended } = window;
  const mark = window.stored?.mark;
  const turnStart = turnFrom + read.clockOffsetMs;
  const from = countingStart(window, read.clockOffsetMs);
  const all = [...requestsOf(read)].filter(([, { at }]) => at >= Math.min(from, turnStart));
  const inFlight = ended ? [] : all.filter(([key, { at, unanswered }]) => unanswered && at >= from && mark?.counted[key] === undefined);
  const requests = all.filter((request) => !inFlight.includes(request));
  const uncounted = requests.filter(([, { at }]) => at >= from);
  const ownPriced = priceRequests(requests.filter(([, { own, at }]) => own && at >= turnStart), model);
  const allPriced = priceRequests(uncounted, model, mark?.counted);
  return {
    own: ownPriced.spend,
    all: allPriced.spend,
    ...(ownPriced.usage ? { ownUsage: ownPriced.usage } : {}),
    ...(allPriced.usage ? { allUsage: allPriced.usage } : {}),
    mark: nextMark(uncounted, { from, counted: mark?.counted ?? {} }, inFlight.map(([, { at }]) => at)),
    inFlight: inFlight.length > 0,
  };
}

/** Nothing up to now is to be counted later: it is part of a cost recorded as unknown. */
const allSettled = (): CostMark => ({ from: Date.now(), gatewayClock: true, counted: {} });

const markUpdate = ({ conversation, stored }: SpendWindow, mark: CostMark) => ({ conversation, mark, after: stored?.revision ?? 0 });

/** Record that what the turn spent is not known, what was spent between turns before it included. */
function applyUnknownCost(result: EngineResult, window: SpendWindow): void {
  delete result.cost;
  delete result.usage;
  result.unpricedTurns = result.numTurns || 1;
  result.costMark = markUpdate(window, allSettled());
}

/** Put a turn's cost on its result, however the turn ended: one stopped part-way has spent its tokens too. With it
 *  goes what the session spent between turns before it, and the mark that says both are counted.
 *
 *  A read that failed makes the cost unknown, never what little was read. So does a transcript with none of the
 *  requests behind the turn's answer (`hasAnswer`): the others alone are not the turn's cost.
 *
 *  Returns whether that is all: false when something is left to be counted after the turn. */
export function applyTurnCost(result: EngineResult, read: TurnTranscriptsRead, model: string | undefined, window: SpendWindow, hasAnswer = false): boolean {
  if (read === "missing") return false;
  const spend = read === "unreadable" ? undefined : turnSpend(read, model, window);
  if (!spend || (hasAnswer && spend.own.turns === 0)) {
    applyUnknownCost(result, window);
    return true;
  }
  applySpend(result, spend, window);
  return !!result.costMark && !spend.inFlight;
}

/** A failed turn that reached no model keeps the turn count it settled with, because no cost and no turns is how
 *  `isDeadSessionError` knows a stale resume id; what the session spent before it is left uncounted. */
function applySpend(result: EngineResult, { own, all, ownUsage, allUsage, mark }: TurnSpend, window: SpendWindow): void {
  const reachedNoModel = !!result.error && !own.cost && own.unpricedTurns === 0;
  const [spend, usage] = reachedNoModel ? ([own, ownUsage] as const) : ([all, allUsage] as const);
  if (own.turns === 0 && isNothing(spend, usage)) return;
  result.cost = spend.cost;
  Object.assign(result, usageField(usage));
  result.unpricedTurns = spend.unpricedTurns;
  result.ownCost = own.cost ?? 0;
  if (reachedNoModel) return;
  if (spend.turns === 0) {
    // A count that was under way when the turn started took in every request of it. It did work, and adds nothing.
    result.cost ??= 0;
    result.conversationIntact = true;
  }
  result.numTurns = spend.turns;
  result.costMark = markUpdate(window, mark);
}

/** What a session spent with no turn to count it. No `cost` when that is nothing; `inFlight` when there is more to come. */
export function betweenTurnsCost(
  read: TurnTranscriptsRead, model: string | undefined, window: SpendWindow,
): { cost?: Pick<EngineResult, "cost" | "numTurns" | "unpricedTurns" | "costMark" | "usage">; inFlight: boolean } {
  if (read === "missing") return { inFlight: false };
  if (read === "unreadable") return { cost: { numTurns: 1, unpricedTurns: 1, costMark: markUpdate(window, allSettled()) }, inFlight: false };
  const { all, allUsage, mark, inFlight } = turnSpend(read, model, window);
  if (isNothing(all, allUsage)) return { inFlight };
  return { cost: { cost: all.cost, numTurns: all.turns, unpricedTurns: all.unpricedTurns, ...usageField(allUsage), costMark: markUpdate(window, mark) }, inFlight };
}
