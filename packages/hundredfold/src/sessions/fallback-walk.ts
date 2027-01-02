import { CLAUDE_AUTH_RECHECK_MS } from "../shared/claude-auth-outage.js";
import { awaitEffortLevels } from "../shared/effort-wait.js";
import type { FallbackChainSource, FallbackHop, FallbackHopReason, ResolvedFallbackLink } from "../shared/fallback-chain-wire.js";
import { logger } from "../shared/logger.js";
import { rateLimitEngineLabel } from "../shared/rateLimit.js";
import { isLinkSignedOut, linkHealthKey } from "../shared/fallback-chain-health.js";
import { engineHealthForTarget, readEngineHealth } from "../shared/engine-health.js";
import { recordTurnServed } from "../shared/engine-health-opencode.js";
import type { EngineName } from "../shared/models.js";
import type { EngineResult, Session } from "../shared/types.js";
import { claudeLinkRefusal, linkFailure, noteLinkAuthFailure, recordLinkLimit, runLink, type LinkResult } from "./fallback-link-run.js";
import { buildHop, chainExhaustedReason, hopLogLine, limitReason, windowOf, type ChainExhausted, type HopEnd } from "./fallback-hop.js";
import { metaOf, readFallbackHops, readFallbackRun, servedBy, targetOfLink, withHop, withRun, withServedBy, type FallbackRunState } from "./fallback-run.js";
import { abandonEngineSubstitution, beginEngineSubstitution, standingOverrideUntil, type EngineSubstitution } from "./engine-override.js";
import { chooseSubstituteOrReason, type SubstituteDecision } from "./rate-limit-substitute.js";
import type { RateLimitHandlerOpts } from "./rate-limit-contract.js";
import { getSession, nextEngineSessionFields, updateSessionForAttempt, withoutEngineThread } from "./registry.js";
import { isConversationOnAnotherAccount, isLostConversationError, missingConversationReport } from "../shared/process-start.js";
import { isRawEngineCommand } from "../shared/skill-commands.js";
import { LOST_CONVERSATION_META_KEY } from "./sync-markers.js";
import { withLeftBackgroundTasksNote, withLeftBackgroundTasksOf } from "./left-background-tasks.js";
import { handoffPrompt, resumedPrompt } from "./rate-limit-hop-prompt.js";
import { spawnCwd } from "./session-cwd.js";
import { recordCutOffSpend } from "./turn/accounting.js";
import type { RemoteTarget, SessionRemoteTarget } from "../shared/types.js";

/**
 * Branch A of the rate-limit handler: hand a limited turn along the session's
 * fallback chain until one target serves it or the chain runs out.
 *
 * Each pass moves to the next link (`rate-limit-substitute.ts` chooses it), runs
 * the turn there and reads the result. A limit on that link (or, on a fallback
 * link only, a model it does not serve or a profile that is signed out) records
 * the failure, adds the link to the run's tried set and goes round again, so a
 * chain of N links makes at most N hops in one turn and never visits a target
 * twice. See docs/fallback-chains.md.
 */

export interface WalkInput {
  opts: RateLimitHandlerOpts;
  remote: (RemoteTarget & { remoteHost: string }) | undefined;
  remoteTarget: SessionRemoteTarget;
  /** The target that returned the limit: where the walk starts from. */
  limited: { engine: string; account: string };
}

export type WalkOutcome =
  | { kind: "served"; result: EngineResult }
  | { kind: "cancelled" }
  /**
   * Nothing served the turn: it waits on its own target. `reason` says why no one else did, `hop` is the record that
   * the chain ran out. `signedOut`: the fallback links, in chain order, that are signed out (their key or login
   * refused, this turn or an earlier one), which only the operator can renew.
   */
  | { kind: "unserved"; reason?: string; hop?: FallbackHop; walked: boolean; exhausted?: ChainExhausted; signedOut?: string[] };

/** The target that just failed, and how. */
interface Failure {
  end?: HopEnd;
  engine: string;
  account: string;
  reason: FallbackHopReason;
  resetsAt?: number;
}

interface Walk {
  input: WalkInput;
  metaBefore: Session["transportMeta"];
  runAtStart: FallbackRunState | undefined;
  tried: Set<string>;
  /** The chain index the next scan resumes after. */
  cursor: number;
  /** Key of the link at `cursor`: it names the link the session stands on if the chain is re-ordered meanwhile. */
  at?: string;
  source: FallbackChainSource | undefined;
  /** Every hop decided in this walk, oldest first; the first `written` are on the session already. */
  hops: FallbackHop[];
  written: number;
  flipped: boolean;
  /** A link has failed in a way that moves the walk on. */
  failedOver: boolean;
  failure: Failure;
  triedLabels: string[];
  /** The links this walk tried whose key or login was refused (`auth`), in the order it tried them. */
  signedOut: HopEnd[];
  /** The session's chain, from the first look at it. */
  links: readonly ResolvedFallbackLink[];
  ownLabel: string;
  startedAt: string;
  /** The tasks the prompt of the link now running carries; settle clears them once the link has served the turn. */
  carried: string[];
}

type Found = SubstituteDecision & { choice: NonNullable<SubstituteDecision["choice"]>; next: NonNullable<SubstituteDecision["next"]>; chain: NonNullable<SubstituteDecision["chain"]> };

const endOf = (link: ResolvedFallbackLink): HopEnd => ({ key: link.key, label: link.label });

/** What a link tried in an earlier turn is named: what its latest hop recorded, since the chain's label says what it inherits, not what ran. */
function recordedLabel(hops: readonly FallbackHop[], link: ResolvedFallbackLink): string {
  return hops.find((hop) => hop.to === link.key)?.toLabel ?? hops.find((hop) => hop.from === link.key)?.fromLabel ?? link.label;
}

/** The session row the choice reads: the turn's own snapshot, with the mode and target as they stand on the stored row (they may have changed while the turn ran). */
function sessionForChoice(w: Walk): Session {
  const { session } = w.input.opts;
  const live = getSession(session.id);
  if (w.flipped && live) return live;
  return live ? { ...session, fallbackMode: live.fallbackMode, fallbackTarget: live.fallbackTarget } : session;
}

function choose(w: Walk): SubstituteDecision {
  const { opts, remote, remoteTarget } = w.input;
  const run = w.source === undefined ? undefined : { position: w.cursor, ...(w.at === undefined ? {} : { at: w.at }), tried: [...w.tried] };
  return chooseSubstituteOrReason({
    config: opts.config, engines: opts.engines, session: sessionForChoice(w), employee: opts.employee,
    account: w.failure.account, remote, remoteTarget, ...(run ? { run } : {}),
    ...(opts.rateLimit.signedOut ? { signedOutAccount: w.input.limited.account } : {}),
  });
}

/** What the first look at the chain tells the walk: where the session stands, and its own target. */
function adopt(w: Walk, decision: SubstituteDecision): void {
  const chain = decision.chain;
  if (!chain || w.source !== undefined) return;
  w.source = chain.source;
  w.links = chain.links;
  w.cursor = decision.position ?? 0;
  w.ownLabel = chain.links[0]!.label;
  w.tried.add(chain.links[0]!.key);
  const here = chain.links[w.cursor]!;
  w.at = here.key;
  w.tried.add(here.key);
  w.failure.end = endOf(here);
  for (const key of w.runAtStart?.tried ?? []) w.tried.add(key);
  // What the run has tried so far, own target apart, in chain order: the notice names it all.
  const hops = readFallbackHops(metaOf({ transportMeta: w.metaBefore }));
  w.triedLabels = chain.links.slice(1).filter((link) => w.tried.has(link.key)).map((link) => recordedLabel(hops, link));
}

function startWalk(input: WalkInput): Walk {
  const { session, originalResult, rateLimit } = input.opts;
  const metaBefore = (getSession(session.id) ?? session).transportMeta;
  return {
    input, metaBefore, runAtStart: readFallbackRun(metaOf({ transportMeta: metaBefore })), tried: new Set(), cursor: 0, source: undefined,
    hops: [], written: 0, flipped: false, failedOver: false, triedLabels: [], signedOut: [], links: [], ownLabel: "", startedAt: new Date().toISOString(), carried: [],
    failure: { engine: input.limited.engine, account: input.limited.account, reason: rateLimit.signedOut ? "auth" : limitReason(originalResult), resetsAt: rateLimit.resetsAt },
  };
}

export async function walkFallbackChain(input: WalkInput): Promise<WalkOutcome> {
  const w = startWalk(input);
  // The chain bounds the loop: every pass adds a link to the tried set.
  for (let pass = 0; pass < 64; pass++) {
    const decision = choose(w);
    adopt(w, decision);
    // A session's own target is one link: once it has failed there is nothing else, and the reason says how it failed.
    if (w.source === "session" && w.failedOver) return await unserved(w, { ...decision, reason: sessionTargetFailed(w) });
    if (!decision.choice || !decision.next || !decision.chain) return await unserved(w, decision);
    const outcome = await moveOnto(w, decision as Found);
    if (outcome) return outcome;
  }
  return await unserved(w, {});
}

const TARGET_FAILED: Record<FallbackHopReason, string> = {
  "rate-limit": "is limited too", quota: "is limited too", billing: "is out of credit too", "retry-exhausted": "is limited too",
  "invalid-model": "does not serve this model", auth: "is signed out",
};

function sessionTargetFailed(w: Walk): string {
  const target = w.input.opts.session.fallbackTarget ?? getSession(w.input.opts.session.id)?.fallbackTarget;
  const how = TARGET_FAILED[w.failure.reason];
  return target ? `the chosen fallback ${target.engine} (${target.model}) ${how}` : `the chosen fallback ${how}`;
}

/** Move the turn onto the chosen link and run it there. Undefined: that link failed in a way that moves on, so the walk goes round again. */
async function moveOnto(w: Walk, found: Found): Promise<WalkOutcome | undefined> {
  const { link } = found.next;
  const hop = buildHop({
    at: new Date(), from: w.failure.end!, to: endOf(link), reason: w.failure.reason, resetsAt: w.failure.resetsAt, skipped: found.next.skipped,
  });
  w.hops.push(hop);
  logger.info(hopLogLine(w.input.opts.session.id, hop));
  const refusal = claudeLinkRefusal(w.input.opts, found.choice);
  if (refusal) {
    await w.input.opts.hooks.onFallbackStart?.(startInfo(w, found.choice, hop));
    failedOver(w, found, { reason: "auth", isLimit: false, refused: true });
    return undefined;
  }
  return await launch(w, found, hop);
}

function startInfo(w: Walk, choice: Found["choice"], hop: FallbackHop) {
  const { resetsAt } = w.failure;
  const { resumeAt, until } = windowOf(resetsAt);
  return { resumeAt: resumeAt ?? null, until, substitute: choice.engine, ...(choice.model ? { model: choice.model } : {}), hop };
}

function labelOf(choice: Found["choice"]): string {
  const account = choice.accounts ? `the ${choice.accounts.substitute} Claude account` : rateLimitEngineLabel(choice.engine);
  return account + (choice.model ? ` (${choice.model})` : "");
}

/**
 * How a swap made now is recorded. It holds to the limit's reset or, off a refused login, until that login is due
 * another try; the target it leaves has missed what was said from now, or from the message it never read.
 */
function swapTerms({ rateLimit, unseenSince }: RateLimitHandlerOpts): { resumeAt: Date | undefined; until: Date; syncSince: string; signedOut?: true } {
  const syncSince = unseenSince ?? new Date().toISOString();
  if (!rateLimit.signedOut) return { ...windowOf(rateLimit.resetsAt), syncSince };
  return { resumeAt: undefined, until: new Date(Date.now() + CLAUDE_AUTH_RECHECK_MS), syncSince, signedOut: true };
}

/** What the session's status line says it left its target for. */
function causeOf({ input, failure }: Walk): string {
  return `${rateLimitEngineLabel(failure.engine)} ${input.opts.rateLimit.signedOut && failure.reason === "auth" ? "is signed out" : "usage limit"}`;
}

/** Announce the hop, then flip the session onto the link: the run, the hops and the override go in one write. Undefined when the attempt fence was lost. */
async function flipOnto(w: Walk, found: Found, hop: FallbackHop): Promise<EngineSubstitution | undefined> {
  const { opts } = w.input;
  const { session, attemptToken, config, employee, hooks } = opts;
  const { choice, next, chain } = found;
  const { resumeAt, ...terms } = swapTerms(opts);
  const current = w.flipped ? (getSession(session.id) ?? session) : session;
  await hooks.onFallbackStart?.(startInfo(w, choice, hop));

  // A swap made while another stands keeps that swap's window, so the session stays on the substitute until then.
  const backAt = standingOverrideUntil(current) ?? resumeAt;
  const cause = causeOf(w);
  await awaitEffortLevels(config, choice.engine, current, employee);
  const run: FallbackRunState = { source: chain.source, position: next.index, at: next.link.key, tried: [...w.tried], startedAt: w.runAtStart?.startedAt ?? w.startedAt };
  const substitution = beginEngineSubstitution({
    session: current, attemptToken, config, employee, substitute: choice.engine, model: choice.model, accounts: choice.accounts, ...terms,
    lastError: backAt
      ? `${cause} — using ${labelOf(choice)} until ${backAt.toISOString()}`
      : `${cause} — using ${labelOf(choice)} temporarily`,
    target: targetOfLink(next.link),
    fallback: { run, hops: w.hops.slice(w.written) },
  });
  if (substitution) {
    w.written = w.hops.length;
    w.flipped = true;
  }
  return substitution;
}

/** The prompt the link is sent: what its thread missed when it has one, the conversation so far when it has not. It leads
 *  with the note on any background task the session was left without (the process that held it was released when the turn
 *  moved off its engine), read from the live row, so a link that fails and moves on leaves them owed to the next. */
function promptFor(w: Walk, substitution: EngineSubstitution): string {
  const { session, promptOn } = w.input.opts;
  const prompt = promptOn?.(substitution.resumeSessionId) ?? w.input.opts.prompt;
  const base = substitution.resumeSessionId ? resumedPrompt(session.id, substitution.syncedThrough ?? session.createdAt, prompt) : handoffPrompt(session.id, prompt);
  const { promptToRun, carriedLeftBackgroundTaskIds } = withLeftBackgroundTasksNote(getSession(session.id) ?? session, base);
  w.carried = carriedLeftBackgroundTaskIds;
  return promptToRun;
}

/**
 * Run the turn on the link's thread. A thread the engine can no longer resume (deleted, or another login's) is
 * dropped, and the link runs once more in a new conversation handed the session so far.
 */
async function runOnThread(w: Walk, choice: Found["choice"], substitution: EngineSubstitution, cwd: string): Promise<LinkResult> {
  const { opts } = w.input;
  const run = (on: EngineSubstitution) => runLink({ walk: w.input, choice, engine: opts.engines.get(choice.engine)!, substitution: on, prompt: promptFor(w, on), cwd });
  const result = await run(substitution);
  const lost = substitution.resumeSessionId;
  // An engine command is not run again: wrapped in a handoff it would reach the model as text.
  if (!lost || !result.error || !isLostConversationError(result.error, lost) || isRawEngineCommand(choice.engine, opts.prompt)) return result;
  // Fenced: a turn stopped or superseded while the link was starting is not run again.
  if (!updateSessionForAttempt(opts.session.id, opts.attemptToken, (current) => withoutEngineThread(current, choice.engine, lost))) return result;
  logger.warn(`Session ${opts.session.id}: ${choice.engine} cannot resume conversation ${lost}; starting a new one with the session's recent messages (${result.error})`);
  const reported = missingConversationReport(result.error, lost);
  await opts.hooks.onFallbackThreadLost?.({ engine: choice.engine, otherAccount: isConversationOnAnotherAccount(result.error, lost), ...(reported ? { reported } : {}) });
  return await run({ ...substitution, resumeSessionId: undefined, syncedThrough: undefined });
}

async function launch(w: Walk, found: Found, hop: FallbackHop): Promise<WalkOutcome | undefined> {
  const { opts, remote } = w.input;
  const { choice } = found;
  const cwd = spawnCwd(opts.session, Boolean(remote)); // a scoped session's stage directory, resolved before anything is flipped
  const substitution = await flipOnto(w, found, hop);
  if (!substitution) return { kind: "cancelled" };
  const startedMs = Date.now();
  const result = await runOnThread(w, choice, substitution, cwd);
  const failure = linkFailure(result, choice.engine, opts.rateLimit.signedOut);
  if (!failure) return await served(w, found, substitution.model ?? substitution.engineConfig.model, { result, startedMs });
  recordCutOffSpend(opts.session.id, result, { engine: choice.engine, model: substitution.model ?? substitution.engineConfig.model });
  await opts.hooks.onFallbackFailed?.(result);
  if (failure.reason === "auth" && result.error) noteLinkAuthFailure(opts, choice, result.error);
  // A remote profile that is not ready to run there moves the walk on as a login that is down does, but its key was not refused.
  failedOver(w, found, { ...failure, model: substitution.model ?? substitution.engineConfig.model, refused: failure.reason === "auth" && !result.profileNotReady }, result);
  return undefined;
}

/** The link failed in a way that moves the walk on: remember it, and hold a limit against its target. */
function failedOver(w: Walk, found: Found, failure: { reason: FallbackHopReason; resetsAt?: number; isLimit: boolean; model?: string; error?: string; refused?: boolean }, result?: EngineResult): void {
  const { link } = found.next;
  w.failedOver = true;
  w.tried.add(link.key);
  w.triedLabels.push(link.label);
  if (failure.refused) w.signedOut.push(endOf(link));
  w.cursor = found.next.index;
  w.at = link.key;
  w.failure = { end: endOf(link), engine: link.engine, account: link.account, reason: failure.reason, resetsAt: failure.resetsAt };
  if (failure.isLimit) recordLinkLimit(link, failure.resetsAt, failure.model, { error: failure.error, config: w.input.opts.config, host: w.input.remote?.remoteHost });
  if (result?.error) logger.info(`Session ${w.input.opts.session.id}: ${link.label} could not serve the turn (${failure.reason})`);
}

async function served(w: Walk, found: Found, model: string | undefined, ran: { result: EngineResult; startedMs: number }): Promise<WalkOutcome> {
  const { result } = ran;
  const { opts } = w.input;
  const { session, attemptToken, hooks } = opts;
  const live = getSession(session.id);
  if (live) {
    // The live row carries the override, so an account substitute's id lands in its own account's slot.
    const thread = result.sessionId ? nextEngineSessionFields(live, found.choice.engine, result.sessionId) : {};
    // A link that failed in an ordinary way (a dropped connection, say) did not serve the turn; its thread id is still kept.
    const served = result.error ? {} : { transportMeta: withServedBy(historyCarried(w, live, found.choice.engine, result), servedBy(found.next.link)) as never };
    updateSessionForAttempt(session.id, attemptToken, { ...thread, ...served });
  }
  // A link that answered a turn begun after its limit was recorded has lifted it.
  if (!result.error) {
    const { link } = found.next;
    recordTurnServed({ engine: link.engine, key: linkHealthKey(link), startedMs: ran.startedMs, model, servedOn: w.input.remote?.remoteHost });
  }
  await hooks.onFallbackComplete?.(result, { engine: found.choice.engine as EngineName, model, carriedLeftBackgroundTaskIds: w.carried });
  return { kind: "served", result };
}

/**
 * The live meta once a link has answered. A conversation this walk marked lost is no longer owed its history when the
 * answer left a thread to resume: the run that began it carried the history. A mark older than the walk is not ours.
 */
function historyCarried(w: Walk, live: Session, engine: string, result: EngineResult): Record<string, unknown> {
  const meta = { ...metaOf(live) };
  if (result.sessionId && meta[LOST_CONVERSATION_META_KEY] === engine && !metaOf({ transportMeta: w.metaBefore })[LOST_CONVERSATION_META_KEY]) {
    delete meta[LOST_CONVERSATION_META_KEY];
  }
  return meta;
}

/** Nothing left to move to. A session that left its own target goes back to where this turn found it; the run's hops are kept either way. */
async function unserved(w: Walk, decision: SubstituteDecision): Promise<WalkOutcome> {
  const walked = decision.chain !== undefined;
  const ranOut = walked && w.tried.size > 1;
  const hop = ranOut ? exhaustedHop(w, decision) : undefined;
  if (hop) {
    w.hops.push(hop);
    logger.info(hopLogLine(w.input.opts.session.id, hop));
  }
  if (!(await settleExhausted(w))) return { kind: "cancelled" };
  const signedOut = signedOutLinks(w);
  return { kind: "unserved", ...whyUnserved(w, decision, ranOut), ...(hop ? { hop } : {}), walked, ...(signedOut.length > 0 ? { signedOut } : {}) };
}

/**
 * Every fallback link that is signed out, in chain order: those this walk was refused, and those link health
 * holds as signed out (a provider that rejected its key), which a later walk passes over without a request.
 * Without the second, the turn after the one that met the dead key reports the own target's error alone.
 */
function signedOutLinks(w: Walk): string[] {
  const health = engineHealthForTarget(readEngineHealth(), w.input.remoteTarget);
  const refused = new Map(w.signedOut.map((end) => [end.key, end.label]));
  const inChain = w.links.slice(1).filter((link) => refused.has(link.key) || isLinkSignedOut(health, link)).map((link) => refused.get(link.key) ?? link.label);
  return [...new Set([...inChain, ...refused.values()])];
}

/** Why nothing took the turn: the session target's own reason, or that the chain ran out, naming what was tried and what the session waits for. */
function whyUnserved(w: Walk, decision: SubstituteDecision, ranOut: boolean): { reason?: string; exhausted?: ChainExhausted } {
  if (decision.reason) return { reason: decision.reason };
  if (!ranOut) return {};
  return { reason: chainExhaustedReason(w.triedLabels, w.ownLabel), exhausted: { tried: [...w.triedLabels], own: w.ownLabel } };
}

/** The hop that records the chain ran out: what was left after the cursor, and why none of it could be used. */
function exhaustedHop(w: Walk, decision: SubstituteDecision): FallbackHop {
  const left = decision.left ?? (decision.chain?.links ?? []).slice(w.cursor + 1).flatMap((link) => {
    const reason = w.tried.has(link.key) ? "tried" as const : link.skip;
    return reason === undefined ? [] : [{ key: link.key, reason }];
  });
  return buildHop({ at: new Date(), from: w.failure.end!, to: null, reason: w.failure.reason, resetsAt: w.failure.resetsAt, skipped: left });
}

/** Write what the walk decided that is not on the session yet. False when the attempt fence was lost. */
async function settleExhausted(w: Walk): Promise<boolean> {
  const { session, attemptToken } = w.input.opts;
  if (w.flipped) {
    // Back where the turn began: the engine, thread and model it ran on, with the hops this walk made on top.
    let meta = w.hops.reduce(withHop, metaOf({ transportMeta: w.metaBefore }));
    if (w.runAtStart) meta = withRun(meta, { ...w.runAtStart, tried: [...w.tried] });
    // What the session was left without when its engine was released is not part of "where the turn began": the live record stays.
    meta = withLeftBackgroundTasksOf(meta, getSession(session.id)?.transportMeta);
    return abandonEngineSubstitution(session, attemptToken, meta as Session["transportMeta"]);
  }
  const unwritten = w.hops.slice(w.written);
  if (unwritten.length === 0) return true;
  const ended = (current: Session) => {
    const meta = unwritten.reduce(withHop, metaOf(current));
    return (w.runAtStart ? withRun(meta, { ...w.runAtStart, tried: [...w.tried] }) : meta) as never;
  };
  return Boolean(updateSessionForAttempt(session.id, attemptToken, (current) => ({ transportMeta: ended(current) })));
}
