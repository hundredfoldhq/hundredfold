import { logger } from "../../shared/logger.js";
import { LOST_CONVERSATION_NOTICE_KIND, UNHEARD_CONVERSATION_META_KEY } from "../sync-markers.js";
import { lostConversationNotice } from "./lost-conversation-notice.js";
import { detectRateLimit, isDeadSessionError, wasCharged, type RateLimitDetection } from "../../shared/rateLimit.js";
import { isClaudeAuthFailure, observeClaudeTurnOutcome } from "../claude-auth-watch.js";
import { signedOutTurnCanMove } from "../signed-out-fallback.js";
import { observeEngineLoginOutcome } from "../login-watch.js";
import type { EngineResult, Session } from "../../shared/types.js";
import { awaitEffortLevels } from "../../shared/effort-wait.js";
import { completedStreamedBlockIds } from "../../gateway/streamed-blocks.js";
import {
  deletePartialMessages,
  getMessages,
  getPartialMessages,
  getSession,
  settlePartialMessages,
  updateSession,
  updateSessionForAttempt,
  type UpdateSessionFields,
} from "../registry.js";
import { recordCutOffSpend } from "./accounting.js";
import { createPartialStreamWriter } from "../partial-stream.js";
import { runEngineAttempt, resolveModelFallback, type EngineAttempt } from "./engine-run.js";
import { compactColdSessionFirst, settlePreemptedBeforeEngine } from "./auto-compact.js";
import { armTurnHeartbeat } from "./heartbeat.js";
import { clearTurnOutput, markTurnOutput } from "./output-clock.js";
import { preflightTurn, resolveTurnPrompt, warnIfNearUsageLimit, withHeldFiles } from "./preflight.js";
import { withLeftBackgroundNote } from "../left-background-tasks.js";
import { backgroundSessionMayHoldPrompt, isConversationOnAnotherAccount, isLostConversationError, isProcessStartFailure, missingConversationReport } from "../../shared/process-start.js";
import { isRawEngineCommand } from "../../shared/skill-commands.js";
import { ensureRemoteHostReady } from "./remote-ready.js";
import { settleHundredfoldAttachGate } from "../../mcp/attachment.js";
import { runRateLimitTurn, runSignedOutTurn, type RateLimitTurnArgs } from "./rate-limit-turn.js";
import { settleTurn } from "./completion.js";
import { compactionSurface, DISCARDED_STREAM } from "./compaction-stream.js";
import {
  clearDeadEngineSession,
  markConversationOnAnotherAccount,
  settleAnsweredTurn,
  settleDeclinedTurn,
  settleRateLimitedCompaction,
  settleRefusedTurn,
  settleThrownTurn,
} from "./settle.js";
import { postEngineNotices } from "./engine-notices.js";
import { COMPACT_STARTED_STATUS } from "../compact-command.js";
import { clearSupersededTurnMeta, heldFiles, isTurnSuperseded, removeSpentDownloads } from "./superseded.js";
import type { TurnInput, TurnPlan, TurnRun, TurnSurface } from "./types.js";
import { confineRunEmployee } from "../../calendar/runs/confine.js";
import { recordEngineReached } from "../engine-reach.js";
import { noteTurnServed } from "./served-health.js";
import { isSignedOutError, recordLoginStop, settleLoginStops } from "../login-stops.js";
import { closeLoginVerdict, isUnreachableError, noteLoginVerdict } from "./login-verdict.js";
import { pinMemoryTodo } from "../../memory/pin.js";

/**
 * Run one turn, from preflight to terminal receipt, for every transport.
 *
 * The caller has already begun the attempt and owns the queue slot; this owns
 * everything between. Both the connector runner and the web runner call it, and
 * the only thing they supply differently is the `TurnSurface`.
 */
export async function runTurn(input: TurnInput, surface: TurnSurface): Promise<void> {
  // A scheduler run's session is clamped to its own tools on every turn and transport.
  let turn: TurnInput | undefined = { ...input, employee: confineRunEmployee(input.session, input.employee) };
  // Files an earlier interrupt kept for this turn to carry; a downloaded one is removed once no longer owed.
  const carried = heldFiles(input.session.id);
  try {
    while (turn) turn = await runTurnOnce(turn, surface);
  } catch (err) {
    await settleEscapedTurn(input, surface, err);
    throw err;
  } finally {
    // The turn is over, every pass of it: a stale clock must not speak for the next one.
    clearTurnOutput(input.session.id);
    removeSpentDownloads(carried);
    const { session: { id: sessionId }, attemptToken, queueItemId } = input;
    closeLoginVerdict(input, (verdict) => settleLoginStops({ sessionId, attemptToken, queueItemId, answered: verdict === "accepted" }));
  }
}

/**
 * A pass threw where nothing settles it (its files could not be written, before the engine ran): the attempt failed.
 * Written down here, for every transport, so that whatever reads how the turn ended finds it. A turn already settled,
 * stopped or replaced keeps what it has.
 */
async function settleEscapedTurn(input: TurnInput, surface: TurnSurface, err: unknown): Promise<void> {
  const error = err instanceof Error ? err.message : String(err);
  const { session, attemptToken, employee } = input;
  await settleTurn({ sessionId: session.id, attemptToken, outcome: "failed", error, employee, expectedStatuses: ["running", "waiting"], surface }).catch((failure: unknown) => {
    logger.error(`Session ${session.id}: could not settle a turn that threw (${error}): ${failure instanceof Error ? failure.message : String(failure)}`);
  });
}

/**
 * One pass of a turn. Returns the input to run it again with when a rate-limit
 * wait on a substitute Claude account handed the session back to its own
 * account: the same turn, under the same attempt, from preflight onwards, so it
 * resumes that account's thread with the sync transcript it is owed.
 */
async function runTurnOnce(input: TurnInput, surface: TurnSurface): Promise<TurnInput | undefined> {
  const sessionId = input.session.id;
  // Every pass, every transport: the clock runs from here, not from when the engine is reached.
  markTurnOutput(sessionId);
  const terminalFields = (): UpdateSessionFields => input.terminalFields?.() ?? {};

  // The Todo a session's memory follows is set as its first turn starts, and what it was told is dropped while memory is off (memory/pin.ts).
  pinMemoryTodo(input.config, sessionId);
  await awaitEffortLevels(input.config, input.session.engine, input.session, input.employee);
  if (!await awaitCompanyToolset(input)) return undefined;
  const plan = preflightTurn(input);
  if (!plan.ok) {
    if (plan.signedOut) keepSignedOutTurn(input);
    if (plan.declined) await settleDeclinedTurn(input, surface, plan.error, terminalFields);
    else await settleRefusedTurn(input, surface, plan.error, terminalFields);
    return undefined;
  }

  // A remote employee's host may be asleep. Wake it and wait for it BEFORE the
  // turn is announced as started, so the session reads as `waiting` rather than
  // `running` against a machine that is still booting. No-op for local employees.
  if (!await awaitTurnHost(input, surface, plan, terminalFields)) return undefined;

  logger.info(`Session ${sessionId} running engine "${plan.engineName}" (model: ${plan.model || "default"})`);
  recordEngineReached(sessionId);
  await surface.started();
  // Nothing a compaction streams is shown (see compaction-stream.ts), so say what is happening.
  if (plan.compaction) surface.delta({ type: "status", content: COMPACT_STARTED_STATUS });
  await warnIfNearUsageLimit(input, plan, surface);
  await postEngineNotices(surface, sessionId, plan.heldFilesNotices);

  const run: TurnRun = {
    input,
    plan,
    ...streamDestinations(input, plan, surface),
    heartbeat: armTurnHeartbeat(sessionId, input.attemptToken),
    turnStartedAt: Date.now(),
    postedNotices: new Set(),
    terminalFields,
  };
  markTurnOutput(sessionId, run.turnStartedAt);

  return await runPlannedTurn(run);
}

/**
 * A remote employee's host, ready for this turn. False when the turn has been refused and settled; a refused
 * login there with somewhere else to go marks the plan instead, and the turn carries on to its chain.
 */
async function awaitTurnHost(input: TurnInput, surface: TurnSurface, plan: TurnPlan, terminalFields: () => UpdateSessionFields): Promise<boolean> {
  const ready = await ensureRemoteHostReady(input, plan.engineName);
  if (ready.ok) return true;
  if (ready.signedOut && signedOutTurnCanMove(input)) {
    // A wait for the host leaves the session `waiting`.
    updateSessionForAttempt(input.session.id, input.attemptToken, { status: "running", lastError: null }, ["running", "waiting"]);
    plan.signInRefusal = ready.error;
    return true;
  }
  if (ready.signedOut) keepSignedOutTurn(input);
  else if (ready.unreachable) noteLoginVerdict(input, "unreachable");
  await settleRefusedTurn(input, surface, ready.error, terminalFields);
  return false;
}

/** Where what the engine streams goes: the chat and its stored rows, or nowhere for a compaction's summary. */
function streamDestinations(input: TurnInput, plan: TurnPlan, surface: TurnSurface): Pick<TurnRun, "surface" | "partialStream"> {
  if (plan.compaction) return { surface: compactionSurface(surface), partialStream: DISCARDED_STREAM };
  return { surface, partialStream: createPartialStreamWriter(input.session.id, input.attemptToken) };
}

/**
 * Preflight fixes the turn's MCP servers, and a turn replayed right after a boot can
 * get there before the MCP health probe has passed, so wait for its verdict. False
 * when the turn was stopped or replaced during the wait: it must not be run. The
 * attempt's terminal version says so, not the status: a message sent after a stop
 * sets the session `running` again while the stopped turn still holds its lane.
 */
async function awaitCompanyToolset(input: TurnInput): Promise<boolean> {
  const settling = settleHundredfoldAttachGate();
  if (!settling) return true;
  // Kept fresh, or a slow probe reads to the status reconciler as a dead turn.
  const heartbeat = armTurnHeartbeat(input.session.id, input.attemptToken);
  try {
    await settling;
  } finally {
    heartbeat.stop();
  }
  const live = getSession(input.session.id);
  return live?.attemptToken === input.attemptToken && live.attemptTerminalVersion === 0;
}

/** From the engine run to the terminal receipt, or to the hand-back's re-run. */
async function runPlannedTurn(run: TurnRun): Promise<TurnInput | undefined> {
  try {
    if (run.plan.signInRefusal !== undefined) {
      run.heartbeat.stop();
      await moveRefusedTurn(run, run.plan.signInRefusal);
      return undefined;
    }
    if (!await compactFirstIfCold(run)) return undefined;
    const { attempt, model } = await runEngineOrStartAfresh(run);
    run.heartbeat.stop();
    const handedBack = await concludeTurn(run, attempt, model);
    return handedBack ? { ...run.input, session: handedBack, carriedPauseStamp: run.plan.pauseStamp ?? run.input.carriedPauseStamp } : undefined;
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    logger.error(`Session ${run.input.session.id} error: ${errMsg}`);
    if (claimSettleableSession(run, "error")) await settleThrownTurn(run, errMsg);
    return undefined;
  } finally {
    run.heartbeat.stop();
  }
}

/**
 * Preflight refused the login and the chain has somewhere to go: move there without launching on it. With
 * nothing taking the turn after all, it is refused as it would have been.
 */
async function moveRefusedTurn(run: TurnRun, refusal: string): Promise<void> {
  noteLoginVerdict(run.input, "refused");
  const { systemPrompt, refresh, fingerprint } = run.plan.prepareContext(run.plan.model);
  const result: EngineResult = { sessionId: "", result: "", error: refusal, conversationIntact: true };
  const attempt = { result, systemPrompt, contextRefresh: refresh, fingerprint };
  if (await runSignedOutTurn(fallbackTurnArgs(run, attempt, { signedOut: true }))) return;
  if (!claimSettleableSession(run, "result")) return;
  keepSignedOutTurn(run.input);
  await settleRefusedTurn(run.input, run.surface, refusal, run.terminalFields);
}

/**
 * Auto-compaction: a long session whose prompt cache has gone cold is compacted first,
 * inside this turn and its queue slot (a no-op unless configured). False when
 * the turn was preempted meanwhile and has been settled as such.
 */
async function compactFirstIfCold(run: TurnRun): Promise<boolean> {
  const precompaction = await compactColdSessionFirst(run);
  if (precompaction.kind === "run") {
    run.plan = precompaction.plan;
    return true;
  }
  run.heartbeat.stop();
  if (claimSettleableSession(run, "result")) await settlePreemptedBeforeEngine(run);
  return false;
}

/**
 * Run the engine; if the CLI says the conversation it was asked to resume no
 * longer exists, run the turn once more in a fresh conversation that is handed
 * the session's recent messages. Without this the turn fails at birth, the
 * message it carried is never answered, and the session sits in `error` until
 * someone sends it something else. If the second run fails too, the transcript
 * stays owed to the session's next turn.
 */
async function runEngineOrStartAfresh(run: TurnRun): Promise<{ attempt: EngineAttempt; model: string | undefined }> {
  // The session's account changed and has no conversation of its own: the thread the mirror names is another
  // account's, which this login would refuse. Start the fresh one now, rather than spend a start on the refusal.
  const elsewhere = run.plan.threadOnAnotherAccount;
  if (elsewhere && turnStillOwnsSession(run)) {
    logger.warn(
      `Session ${run.input.session.id}: ${run.plan.engineName} conversation ${elsewhere} was started on another account than the one the session runs on now`
      + ", which has none of its own; starting a fresh one with the session's recent messages",
    );
    markConversationOnAnotherAccount(run.input.session.id, run.plan.engineName);
    await startAfresh(run, "other-account");
    return await runEngineWithModelFallback(run);
  }

  // The cold auto-compaction already met the engine's refusal to resume this
  // conversation: go straight to a fresh one.
  let lostError = refusedBeforeTurn(run);
  if (lostError === undefined) {
    const first = await runEngineWithModelFallback(run);
    let lost = first;
    if (!lostResumedConversation(run, first.attempt.result)) {
      const again = await rerunAfterStartFailure(run, first);
      // The second start may be the one that finds the conversation gone.
      if (again === first || !lostResumedConversation(run, again.attempt.result)) return again;
      lost = again;
    }
    lostError = lost.attempt.result.error ?? "";
  }

  const sessionId = run.input.session.id;
  const lostId = run.plan.resumeSessionId;
  const otherAccount = isConversationOnAnotherAccount(lostError, lostId);
  logger.warn(
    `Session ${sessionId}: ${run.plan.engineName} `
    + (otherAccount ? `conversation ${lostId} belongs to another account than the one the session runs on now, so it cannot be resumed here` : `has no conversation ${lostId} to resume`)
    + `; starting a fresh one with the session's recent messages (${lostError})`,
  );
  clearDeadEngineSession(sessionId, run.plan.engineName, { lostConversation: true, cause: lostError });
  await startAfresh(run, otherAccount ? "other-account" : "gone", missingConversationReport(lostError, lostId));
  return await runEngineWithModelFallback(run);
}

/**
 * Point the turn at a fresh conversation, once the session is marked as having lost its own: the plan resumes
 * nothing and carries the lost-conversation prompt, which stays owed until a turn settles cleanly with it.
 */
async function startAfresh(run: TurnRun, why: "gone" | "other-account", reported?: string): Promise<void> {
  const sessionId = run.input.session.id;
  // Say so in the chat: the engine now holds a rebuilt copy of the session, not the
  // conversation it had, and the operator should not have to infer that from the
  // answers. The messages above stay as they are. Not when the engine has no such
  // conversation and never said anything here: its first turn was ended as it began,
  // so there was nothing to lose, and the messages it never answered are in the prompt below.
  if (why === "other-account" || !nothingHeard(sessionId, run.plan.engineName)) {
    await run.surface.notice(lostConversationNotice(run.plan.engineName, why, reported), { kind: LOST_CONVERSATION_NOTICE_KIND }).catch((err: unknown) => {
      logger.warn(`Session ${sessionId}: could not post the lost-conversation notice: ${err instanceof Error ? err.message : String(err)}`);
    });
  } else {
    logger.info(`Session ${sessionId}: no reply had been given in the conversation that could not be resumed, so the chat is not told`);
  }
  deletePartialMessages(sessionId);
  updateSession(sessionId, { lastError: null });
  const session = getSession(sessionId) ?? run.input.session;
  run.plan = {
    ...run.plan,
    resumeSessionId: undefined,
    resumeNativeId: undefined,
    resumeRefused: undefined,
    threadOnAnotherAccount: undefined,
    // The session is marked as having lost the conversation, so this is the
    // lost-conversation prompt. The notes about tasks left behind and held files
    // that are gone are recomposed with it: the plan's own are gone.
    ...withHeldFiles(session, run.input.attachments, withLeftBackgroundNote(session, resolveTurnPrompt(session, run.plan.engineName, run.input.prompt, false))),
  };
}

/**
 * Whether the conversation is known to have given nothing back: every turn on it was cut off before any output, and the
 * chat holds none either (a turn typed in the terminal leaves its rows). The rows alone cannot say so, since a cut-off
 * turn's prose is not kept.
 */
function nothingHeard(sessionId: string, engineName: string): boolean {
  if (getSession(sessionId)?.transportMeta?.[UNHEARD_CONVERSATION_META_KEY] !== engineName) return false;
  return getMessages(sessionId).every((message) => message.role === "user" || message.role === "notification");
}

/**
 * Run the turn once more when its engine process died before starting the
 * session: the engine never saw the message, so there is nothing to undo, and
 * the turn keeps its place in the session's queue. Without this a transient
 * failure (a dropped ssh hop, a crash on boot) costs the session the message
 * outright, and only the operator sending it again gets it through. A second
 * failure settles as it always has, with the process's own reason.
 */
async function rerunAfterStartFailure(
  run: TurnRun,
  first: { attempt: EngineAttempt; model: string | undefined },
): Promise<{ attempt: EngineAttempt; model: string | undefined }> {
  const { plan, input } = run;
  const error = first.attempt.result.error;
  // A prompt Claude Code says it handed to a background session is not undelivered.
  if (!error || !isProcessStartFailure(error) || backgroundSessionMayHoldPrompt(error) || plan.compaction || isRawEngineCommand(plan.engineName, input.prompt)) return first;
  const live = getSession(input.session.id);
  if (live?.attemptToken !== input.attemptToken || live.status !== "running" || live.engine !== plan.engineName) return first;

  logger.warn(`Session ${input.session.id}: ${plan.engineName} did not start; running the turn again (${error})`);
  deletePartialMessages(input.session.id);
  updateSession(input.session.id, { lastError: null });
  return await runEngineWithModelFallback(run);
}

/**
 * Whether this attempt's process never started because the CLI no longer has
 * the conversation the turn resumed, with the turn still this attempt's to run.
 * An engine-native command (`/compact` and the like) is not re-run: in a new,
 * empty conversation it has nothing to act on.
 */
function lostResumedConversation(run: TurnRun, result: EngineResult): boolean {
  const { plan, input } = run;
  if (!plan.resumeSessionId || !result.error || plan.compaction || isRawEngineCommand(plan.engineName, input.prompt)) return false;
  if (!isLostConversationError(result.error, plan.resumeSessionId)) return false;
  return turnStillOwnsSession(run);
}

/** The refusal the cold auto-compaction met on this turn's conversation, when the turn should start afresh on it. */
function refusedBeforeTurn(run: TurnRun): string | undefined {
  const refused = run.plan.resumeRefused;
  if (!refused) return undefined;
  return lostResumedConversation(run, { sessionId: run.plan.resumeSessionId ?? "", result: "", error: refused }) ? refused : undefined;
}

function turnStillOwnsSession(run: TurnRun): boolean {
  const { plan, input } = run;
  const live = getSession(input.session.id);
  return live?.attemptToken === input.attemptToken && live.status === "running" && live.engine === plan.engineName;
}

/** Run the engine, retrying once on a model Claude has since withdrawn. */
async function runEngineWithModelFallback(run: TurnRun): Promise<{ attempt: EngineAttempt; model: string | undefined }> {
  let model = run.plan.model;
  let attempt = await runEngineAttempt({ ...run, model });

  const retryModel = await resolveModelFallback(run.input, run.plan, attempt.result, model);
  if (retryModel) {
    deletePartialMessages(run.input.session.id);
    model = retryModel;
    updateSession(run.input.session.id, { model: retryModel, lastError: null });
    attempt = await runEngineAttempt({ ...run, model });
  }
  return { attempt, model };
}

/**
 * The session this turn belongs to, or undefined when the result no longer has
 * anywhere to land: the session was deleted, or it has since switched engines
 * and this answer came from the old one.
 */
function claimSettleableSession(run: TurnRun, what: "result" | "error"): Session | undefined {
  const sessionId = run.input.session.id;
  const live = getSession(sessionId);
  if (!live) {
    deletePartialMessages(sessionId);
    logger.warn(`Dropping engine ${what} for deleted session ${sessionId}`);
    return undefined;
  }
  if (live.engine !== run.plan.engineName) {
    deletePartialMessages(sessionId);
    clearSupersededTurnMeta(sessionId);
    logger.info(`Dropping stale ${run.plan.engineName} ${what} for session ${sessionId}; session now uses ${live.engine}`);
    return undefined;
  }
  return live;
}

/**
 * Was this turn's answer preempted before it could land? A newer user message,
 * a stop, or another turn taking the attempt all mean
 * the same thing: settle as interrupted and say nothing to anyone.
 */
function wasQuietlyPreempted(run: TurnRun, live: Session, result: EngineResult, superseded: boolean): boolean {
  if (result.error?.startsWith("Interrupted")) return true;
  if (live.attemptToken !== run.input.attemptToken || live.status !== "running") return true;
  return superseded;
}

/**
 * What this turn said about the login it ran under, so the second auth failure
 * of an outage is counted and the first is alerted. A preempted, dead-session
 * or rate-limited turn says nothing either way.
 */
function noteClaudeLogin(run: TurnRun, result: EngineResult, silent: boolean): void {
  if (silent) return;
  // A clean turn that produced nothing and cost nothing (a native `/command`)
  // never reached the API, so it is no evidence the login works.
  if (!result.error && !result.result?.trim() && !wasCharged(result)) return;
  noteAnswer(run, result);
  if (run.plan.engineName === "claude") observeClaudeTurnOutcome(run.input.employee, result.error, new Date(), run.input.session, run.turnStartedAt);
  // Every other engine's login: a refusal opens its outage, a served turn closes it.
  else observeEngineLoginOutcome(run.plan.engineName, run.input.employee, result.error);
}

/** Whether the provider answered this turn, refused its login or could not be reached. A turn that was charged for was
 *  answered, however it ended; one whose model has no known price is not taken as that, since a CLI's own error notice can look the same. */
function noteAnswer(run: TurnRun, result: EngineResult): void {
  if (isSignedOutError(run.plan.engineName, result.error)) keepSignedOutTurn(run.input);
  else if (!result.error || wasCharged(result)) noteLoginVerdict(run.input, "accepted");
  else if (isUnreachableError(result.error)) noteLoginVerdict(run.input, "unreachable");
}

/** The login refused this turn: it is owed once somebody signs in, and whoever is watching the session has their answer. */
function keepSignedOutTurn(input: TurnInput): void {
  recordLoginStop(input);
  noteLoginVerdict(input, "refused");
}

/** What the turn's outcome says about its target: the login it ran under, and whether it could serve. A silent turn (preempted, dead, limited) says nothing of either. */
function noteTurnOutcome(run: TurnRun, model: string | undefined, outcome: { result: EngineResult; silent: boolean; signedOut: boolean }): void {
  // A turn about to move off its refused login records the outage, and is owed a sign-in only if nothing takes it.
  if (outcome.signedOut) {
    observeClaudeTurnOutcome(run.input.employee, outcome.result.error, new Date(), run.input.session);
    noteLoginVerdict(run.input, "refused");
    return;
  }
  noteClaudeLogin(run, outcome.result, outcome.silent);
  noteTurnServed(run, model, outcome);
}

/**
 * A turn its engine refused with a usage limit: wait and retry, or switch to a
 * fallback engine. Not a compaction, though — a substitute would get "/compact"
 * as text to answer, or compact a different conversation — which is settled
 * where it is, for the operator to send again once the limit lifts.
 *
 * What the turn spent before the limit is recorded here, while the session
 * still names the engine that spent it: whatever settles the turn later
 * accounts only for the engine that answered. A turn refused outright spent
 * nothing, and is not a turn of its own.
 */
async function settleLimitedTurn(
  run: TurnRun,
  attempt: EngineAttempt,
  rateLimit: RateLimitDetection,
  model: string | undefined,
): Promise<Session | undefined> {
  // A limit is answered to a login the provider knows; only a dead key is not.
  noteLoginVerdict(run.input, rateLimit.refused === "auth" ? "refused" : "accepted");
  recordCutOffSpend(run.input.session.id, attempt.result, { model });
  if (run.plan.compaction) {
    await settleRateLimitedCompaction(run, rateLimit.resetsAt);
    return undefined;
  }
  return await runRateLimitTurn(fallbackTurnArgs(run, attempt, rateLimit));
}

function fallbackTurnArgs(run: TurnRun, attempt: EngineAttempt, rateLimit: RateLimitTurnArgs["rateLimit"]): RateLimitTurnArgs {
  return {
    input: run.input,
    plan: run.plan,
    surface: run.surface,
    systemPrompt: attempt.systemPrompt,
    platformContextRefresh: attempt.contextRefresh,
    platformContextFingerprint: attempt.fingerprint,
    rateLimit,
    originalResult: attempt.result,
    terminalFields: run.terminalFields,
  };
}

/** Whether the engine's answer refused the Claude login and the turn has somewhere else to go. */
function answerCanMove(run: TurnRun, result: EngineResult): boolean {
  if (run.plan.engineName !== "claude" || run.plan.compaction || !isClaudeAuthFailure(result.error)) return false;
  return signedOutTurnCanMove({ ...run.input, session: getSession(run.input.session.id) ?? run.input.session });
}

/**
 * Move a turn the engine refused for its login. The outage is recorded as for any refused turn, but the turn is only
 * kept for a sign-in when nothing else takes it. False when nothing did.
 */
async function moveAnsweredTurn(run: TurnRun, attempt: EngineAttempt, model: string | undefined): Promise<boolean> {
  recordCutOffSpend(run.input.session.id, attempt.result, { model });
  // The live row: the thread the refused attempt ran on is the one to come back to.
  const input = { ...run.input, session: getSession(run.input.session.id) ?? run.input.session };
  if (await runSignedOutTurn({ ...fallbackTurnArgs(run, attempt, { signedOut: true }), input })) return true;
  keepSignedOutTurn(run.input);
  return false;
}

/** Which kind of ending a result is: a refused login with somewhere else to go, a dead conversation or a limit. */
function readEnding(run: TurnRun, result: EngineResult, quietPreempted: boolean): { dead: boolean; rateLimit: RateLimitDetection; signedOut: boolean } {
  // A refused login that can move on: the conversation is not dead for it.
  const signedOut = !quietPreempted && answerCanMove(run, result);
  // A stale engine-session id can carry text like "429" that would otherwise
  // read as a rate limit, so dead sessions are cleared before that check.
  const dead = !quietPreempted && !signedOut && isDeadSessionError(result);
  if (dead) clearDeadEngineSession(run.input.session.id, run.plan.engineName, { lostConversation: Boolean(run.plan.resumeSessionId), cause: result.error });
  const rateLimit = !quietPreempted && !dead ? detectRateLimit(result) : { limited: false as const };
  return { dead, rateLimit, signedOut };
}

/** Settle whichever terminal class this turn landed in, or return the session
 *  a rate-limit hand-back left it to be re-run on. */
async function concludeTurn(run: TurnRun, attempt: EngineAttempt, model: string | undefined): Promise<Session | undefined> {
  const sessionId = run.input.session.id;
  const live = claimSettleableSession(run, "result");
  if (!live) return undefined;

  const result = attempt.result;
  const superseded = isTurnSuperseded(sessionId, run.turnStartedAt);
  const quietPreempted = wasQuietlyPreempted(run, live, result, superseded);

  const { dead, rateLimit, signedOut } = readEnding(run, result, quietPreempted);
  noteTurnOutcome(run, model, { result, silent: quietPreempted || dead || rateLimit.limited, signedOut });

  // Keep the same completed evidence the live view kept — interim prose, tools,
  // media, delegation blocks — and drop exact streamed copies of the result,
  // which the canonical final row replaces.
  const streamedBlocks = getPartialMessages(sessionId);
  settlePartialMessages(sessionId, completedStreamedBlockIds({
    quietPreempted,
    rateLimited: rateLimit.limited,
    result: result.result,
    error: result.error,
    streamedBlocks,
  }));

  if (rateLimit.limited) return await settleLimitedTurn(run, attempt, rateLimit, model);
  if (signedOut && await moveAnsweredTurn(run, attempt, model)) return undefined;

  const streamedThrough = streamedBlocks.reduce((latest, message) => Math.max(latest, message.timestamp), 0);
  // A turn killed before it emitted anything is one the engine never began, so
  // its prompt is absent from the engine's own transcript. Anything it did emit
  // proves the engine read the prompt and recorded it.
  const enginePromptRead = !quietPreempted || streamedBlocks.length > 0;
  await settleAnsweredTurn(run, attempt, model, { quietPreempted, streamedThrough, superseded, enginePromptRead });
  return undefined;
}
