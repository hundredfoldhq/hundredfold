/**
 * Shared rate-limit / fallback / wait-and-retry handler.
 *
 * Both the connector path (sessions/manager.ts → runSession) and the web path
 * (gateway/api.ts → runWebSession) need to:
 *   1. Detect an engine usage-limit response.
 *   2. Hand the turn to the first engine in the limited one's chain that can serve one.
 *   3. Otherwise enter a "waiting" loop: sleep until the reset window, retry on the same engine,
 *      keep the session's lastActivity heartbeat fresh, and loop again if still limited.
 *   4. Bail out when the deadline passes without recovery.
 *
 * The state machine, engine invocations, retry math, heartbeat cadence, deadline
 * computation, and `transportMeta.engineOverride` bookkeeping are identical between
 * the two call sites — only the transport-side UI/notification details differ.
 * This module owns the common bits; per-transport behavior is injected via hooks.
 *
 * Per-engine thread ids live in the typed `engineSessions` refs the registry owns
 * (read with getEngineSessionRef, written with nextEngineSessionFields folded into
 * this module's existing attempt fences) — never in a transport-meta blob.
 *
 * Behavior is intentionally preserved verbatim from the original inlined
 * implementations — do not "improve" the wait math, the per-step state writes,
 * or the order of side effects without auditing both call sites.
 */

import { withStandingRemoteAccount } from "./session-account.js";
import type { RateLimitHandlerOpts, RateLimitOutcome } from "./rate-limit-contract.js";
import type { EngineResult, Session, StreamDelta } from "../shared/types.js";
import { rateLimitRemoteTarget } from "./rate-limit-remote-target.js";
import { isRemoteTarget } from "../shared/remote-target.js";
import { spawnCwd } from "./session-cwd.js";
import { logger } from "../shared/logger.js";
import { REMOTE_ENGINE_NAMES } from "../shared/models.js";
import { linkHealthKey } from "../shared/fallback-chain-health.js";
import {
  computeNextRetryDelayMs, computeRateLimitDeadlineMs, detectRateLimit, nextUnstatedParkDelayMs,
  rateLimitEngineLabel, MAX_UNSTATED_PARK_ATTEMPTS,
} from "../shared/rateLimit.js";
import { quotaHoldEndsAtSeconds, recordTurnServed } from "../shared/engine-health-opencode.js";
import { rateLimitAccount, recordAccountRateLimit } from "./rate-limit-account.js";
import { walkFallbackChain } from "./fallback-walk.js";
import { beginLimitProbe, endLimitProbe } from "./limit-probe.js";
import { chainExhaustedLastError, withSignedOut } from "./fallback-hop.js";
import { standingOverrideUntil } from "./engine-override.js";
import { earlier, handBack, handBackAt as accountHandBackAt } from "./rate-limit-handback.js";
import { getEngineSessionRef, getSession, updateSessionForAttempt, nextEngineSessionFields } from "./registry.js";
import { withLeftBackgroundTasksNote } from "./left-background-tasks.js";
import { runtimeSessionSource } from "./context.js";
import { handBackDue, ownTargetClearedCheck, withOwnClearWake } from "./rate-limit-own-clear.js";
import { EARLY_RESET_POLL_MS, earlyResetWatch, type EarlyReset } from "./rate-limit-early-reset.js";
import { stampSessionPause } from "./pause-notice.js";
import { timedEngine } from "./run-timed.js";
import { recordCutOffSpend } from "./turn/accounting.js";
import { HostRetryStreak, HOST_RETRY_WINDOW_MS, hostNotReadyFromThrown, isHostNotReadyError } from "./rate-limit-host-retry.js";

const WAIT_CANCEL_POLL_MS = 5000;
/** How long past a stated reset the wait keeps retrying before it times out. */
const RESET_GRACE_MS = 30 * 60_000;

export type {
  RateLimitHandlerHooks, RateLimitHandlerOpts, RateLimitInfo, RateLimitOutcome,
} from "./rate-limit-contract.js";

/**
 * The session as the walk should see it: an opencode turn that hit its limit on the session's first turn
 * has no thread on the row yet, but opencode made one before the limit, and the prompt is in it. Without
 * it a hop to another opencode provider starts a second opencode session, where the chain means "same
 * thread, other model" (docs/internals/fallback-chains.md, Context across a hop). The walk flips and restores the
 * row from this snapshot, so the thread rides along with it. Other engines keep what the row says.
 */
function withLimitedOpencodeThread(session: Session, originalResult: EngineResult): Session {
  const thread = originalResult.sessionId?.trim();
  if (session.engine !== "opencode" || !thread || getEngineSessionRef(session).id) return session;
  return { ...session, engineSessionId: thread };
}

/**
 * Drive the rate-limit recovery state machine. Returns once the situation
 * resolves (success, fallback completion, timeout, or cancellation).
 *
 * The caller has ALREADY detected the rate limit and confirmed it should be
 * handled (i.e. not a dead session, not an interrupted turn).
 */
export async function handleRateLimit(opts: RateLimitHandlerOpts): Promise<RateLimitOutcome> {
  const {
    session, attemptToken, prompt, systemPrompt, platformContextRefresh, engineConfig, effortLevel, cliFlags,
    resolvedMcp, attachments, employee, engine,
    rateLimit, originalResult, hooks,
  } = opts;

  const engineLabel = rateLimitEngineLabel(session.engine);

  // Where this turn actually runs: the employee record first, the target the turn ran with as the fallback.
  const remoteTarget = rateLimitRemoteTarget(opts);

  const { claudeProfile, account } = rateLimitAccount(session.engine, employee, session);
  // Held against the target that ran: its account for Claude, its provider for an opencode model, its engine otherwise.
  const limitedModel = session.model ?? engineConfig.model;
  const limitedKey = linkHealthKey({ engine: session.engine, model: limitedModel, account });
  recordAccountRateLimit(account, session.engine, engineLabel, rateLimit.resetsAt, {
    healthKey: limitedKey, model: limitedModel, error: originalResult.error, config: opts.config, host: isRemoteTarget(remoteTarget) ? remoteTarget.remoteHost : undefined,
  });

  // ── Branch A: hand the turn along this session's fallback chain ───────────
  // A remote employee's substitute has to be an engine that can ALSO run on that
  // host; hand the turn to one that ignores `remoteHost` and it runs on the
  // gateway — unattended, with --dangerously-skip-permissions, against a
  // repository deliberately never cloned there. A chain with nothing left in it
  // falls through to Branch B, which waits the limit out where the work lives.
  const remote = isRemoteTarget(remoteTarget) ? remoteTarget : undefined;
  // A subscription held for its re-probe interval is stood in for until then, not for the six hours an unstated limit gets.
  const heldUntil = rateLimit.resetsAt === undefined && session.engine === "opencode" ? quotaHoldEndsAtSeconds(limitedKey) : undefined;
  const walkOpts = {
    ...opts,
    session: withLimitedOpencodeThread(session, originalResult),
    ...(heldUntil === undefined ? {} : { rateLimit: { ...rateLimit, resetsAt: heldUntil } }),
  };
  const walk = await walkFallbackChain({ opts: walkOpts, remote, remoteTarget, limited: { engine: session.engine, account } });
  if (walk.kind === "cancelled") {
    await hooks.onCancelled?.();
    return { kind: "cancelled" };
  }
  if (walk.kind === "served") return { kind: "fallback", result: walk.result };
  if (remote) {
    logger.info(
      `Session ${session.id} runs on ${remote.remoteHost} — nothing in ${engineLabel}'s fallback chain can run there `
      + `(a substitute must be one of ${REMOTE_ENGINE_NAMES.join(", ")} and installed on that host); waiting for the reset instead`,
    );
  }
  // A spent balance does not reopen on a clock, and neither does a dead key or a model the account
  // is not enabled for, so there is nothing to wait out: the chain was the only way past it, and
  // with none left the turn fails to be seen.
  if (rateLimit.billing || rateLimit.refused) {
    const signedOutNote = walk.signedOut ? `; signed out: ${walk.signedOut.join(", ")}` : "";
    logger.warn(`Session ${session.id} hit a ${engineLabel} ${rateLimit.refused ?? "billing"} failure and no fallback link could serve it${signedOutNote}; failing the turn instead of waiting`);
    // The own target's failure is not the whole story: a link that was refused its key needs the operator too.
    await hooks.onBillingFailure?.(walk.signedOut ? { signedOut: walk.signedOut } : {});
    return { kind: "billing" };
  }
  const targetReason = walk.reason;
  // A signed-out fallback link stays named for the whole wait: no reset renews it, and every retry rewrites lastError.
  const { signedOut } = walk;
  // Nothing usable in the chain — fall through to wait-and-retry.

  // ── Branch B: wait-and-retry on the original engine ────────────────────────
  const { delayMs, resumeAt: limitResetAt } = computeNextRetryDelayMs(rateLimit.resetsAt);
  let deadlineMs = computeRateLimitDeadlineMs(
    rateLimit.resetsAt,
    rateLimit.resetsAt ? RESET_GRACE_MS : 6 * 60 * 60_000,
  );
  // A session on a substitute Claude account goes back to its own at the
  // override's `until`, which can be days before a weekly-limited substitute
  // resets, so the wait ends there at the latest. So does one on any stand-in
  // whose chain just ran out: it waits for its own target, which is when the override ends.
  const handBackAt = accountHandBackAt(session) ?? (walk.walked ? standingOverrideUntil(session) : undefined);
  const resumeAt = earlier(limitResetAt, handBackAt);
  const threadFields = originalResult.sessionId?.trim() ? nextEngineSessionFields(session, session.engine, originalResult.sessionId) : {};
  // A stand-in's wait ends when its own target does: the window closed while this turn ran, or the own target was cleared.
  const ownCleared = ownTargetClearedCheck({ session, employee, config: opts.config });
  const dueOnEntry = handBackDue(handBackAt, ownCleared);
  if (dueOnEntry) {
    noteHandBack(session.id, dueOnEntry);
    return await handBack(session.id, attemptToken, hooks, { waited: false, fields: threadFields, employee, config: opts.config });
  }

  logger.info(
    `Session ${session.id} hit ${engineLabel} usage limit — will auto-retry ${resumeAt ? `at ${resumeAt.toISOString()}` : `in ${Math.round(delayMs / 1000)}s`}`
    + (handBackAt && resumeAt === handBackAt ? " on its own target" : ""),
  );

  const enteredWaiting = updateSessionForAttempt(session.id, attemptToken, {
    ...threadFields,
    status: "waiting",
    lastActivity: new Date().toISOString(),
    // A chain that ran out names the own target and when it reopens; any other wait keeps its wording.
    lastError: walk.exhausted ? chainExhaustedLastError(walk.exhausted.own, resumeAt, signedOut) : withSignedOut((resumeAt
      ? `${engineLabel} usage limit — resumes ${resumeAt.toISOString()}`
      : `${engineLabel} usage limit — waiting for reset`) + (targetReason ? `; ${targetReason}` : ""), signedOut),
  });
  if (!enteredWaiting) {
    await hooks.onCancelled?.();
    return { kind: "cancelled" };
  }
  stampSessionPause(session.id, "usage-limit");

  await hooks.onWaitingStart?.({
    resumeAt: resumeAt ?? null, rateLimit, ...(targetReason ? { reason: targetReason } : {}), ...(walk.hop ? { hop: walk.hop } : {}),
    ...(walk.exhausted ? { exhausted: walk.exhausted } : {}), ...(signedOut ? { signedOut } : {}),
  });

  // Keep lastActivity fresh while waiting (UI / status endpoints).
  const heartbeat = setInterval(() => {
    if (getSession(session.id)?.status === "waiting") {
      updateSessionForAttempt(session.id, attemptToken, { status: "waiting", lastActivity: new Date().toISOString() }, ["waiting"]);
    }
  }, 60_000);

  try {
    let attempt = 0;
    let nextDelayMs = delayMs;
    // Consecutive retries against a limit that has still named no reset. Reset
    // to zero the moment one does, so a limit that starts stating a window goes
    // back to being slept to rather than guessed at.
    let unstatedAttempts = 0;
    // Retries the host they run on was not ready for. While a streak is open the
    // loop outlives the limit's own deadline; the streak's window bounds it instead.
    const hostStreak = new HostRetryStreak();
    const parkForHost = async (error: string): Promise<RateLimitOutcome | number> => {
      const step = hostStreak.fail();
      if (step.exhausted) {
        const hours = Math.round(HOST_RETRY_WINDOW_MS / 3_600_000);
        const message = `${error} (still not ready ${hours}h after the usage limit reset, ${step.failures} attempts)`;
        logger.warn(`Session ${session.id} giving up its usage-limit retry: ${message}`);
        await hooks.onRetryHostUnreachable?.({ error: message });
        return { kind: "unreachable", error: message };
      }
      const parked = updateSessionForAttempt(session.id, attemptToken, {
        status: "waiting",
        lastActivity: new Date().toISOString(),
        lastError: `${error}; retrying at ${step.retryAt.toISOString()}`,
      }, ["waiting", "running"]);
      if (!parked) {
        await hooks.onCancelled?.();
        return { kind: "cancelled" };
      }
      logger.info(`Session ${session.id} could not retry after its usage limit (${error}); attempt ${step.failures} of this streak, next at ${step.retryAt.toISOString()}`);
      await hooks.onRetryHostNotReady?.({ error, failures: step.failures, retryAt: step.retryAt });
      return step.delayMs;
    };
    // A limit can lift before the reset it named; the account's usage readings say so.
    const earlyReset = earlyResetWatch(session.engine, account);
    const resetWake = earlyReset ? (endMs: number): number | undefined => {
      const wake = earlyReset.wakeAt(endMs);
      if (wake) noteEarlyReset(session.id, attemptToken, engineLabel, wake.reset, signedOut);
      return wake?.atMs;
    } : undefined;
    const earlyWake = withOwnClearWake(resetWake, ownCleared, handBackAt);
    /** The retry reached its host: close any streak, and give the limit a fresh grace from now. */
    const hostAnswered = () => {
      if (hostStreak.active()) deadlineMs = Math.max(deadlineMs, Date.now() + RESET_GRACE_MS);
      hostStreak.reset();
    };

    // With a hand-back pending the wait never times out: every sleep is capped at
    // `until` and the hand-back check follows it, so the loop ends there anyway,
    // even when a retry against the substitute runs past it.
    while (handBackAt || Date.now() < deadlineMs || hostStreak.active()) {
      const stillWaiting = await waitWhileSessionWaiting(
        session.id,
        handBackAt ? Math.min(nextDelayMs, handBackAt.getTime() - Date.now()) : nextDelayMs,
        // A host backoff is not waiting on the limit, so a reading has nothing to say about it.
        hostStreak.active() ? undefined : earlyWake,
      );
      if (!stillWaiting) {
        const currentSession = getSession(session.id);
        logger.info(`Session ${session.id} stopped while waiting for usage reset (status=${currentSession?.status ?? "deleted"})`);
        await hooks.onCancelled?.();
        return { kind: "cancelled" };
      }
      attempt++;

      // Check if session was stopped while waiting. We set status:"waiting"
      // before entering this loop, so any other status (idle from a user
      // POST /stop, error from a crash, etc.) means the user/system pulled
      // us out of the waiting state and we should NOT retry. Previously this
      // only caught "error", so user-initiated stop ("idle") leaked through
      // and the retry fired against a session the user thought was stopped.
      const currentSession = getSession(session.id);
      if (!currentSession || currentSession.status !== "waiting") {
        logger.info(`Session ${session.id} stopped while waiting for usage reset (status=${currentSession?.status ?? "deleted"})`);
        await hooks.onCancelled?.();
        return { kind: "cancelled" };
      }

      const due = handBackDue(handBackAt, ownCleared);
      if (due) {
        noteHandBack(session.id, due);
        return await handBack(session.id, attemptToken, hooks, { waited: true, employee, config: opts.config });
      }

      // Wake the host the retry runs on and wait for it, still reading `waiting`.
      const prepared = await hooks.prepareRetry?.();
      if (prepared && !prepared.ok) {
        if (prepared.cancelled) {
          await hooks.onCancelled?.();
          return { kind: "cancelled" };
        }
        const parked = await parkForHost(prepared.error);
        if (typeof parked !== "number") return parked;
        nextDelayMs = parked;
        continue;
      }

      await hooks.onRetryAttempt?.({ attempt });
      logger.info(`Session ${session.id} retrying after usage limit (attempt ${attempt})`);

      const retryStarted = updateSessionForAttempt(session.id, attemptToken, {
        status: "running",
        lastActivity: new Date().toISOString(),
      }, ["waiting"]);
      if (!retryStarted) {
        await hooks.onCancelled?.();
        return { kind: "cancelled" };
      }

      // Reported as waiting until the engine shows output: a probe against a limit that is
      // still up can hang for minutes, and that is not the session running.
      const retryStartedMs = Date.now();
      const retryModel = currentSession.model ?? engineConfig.model;
      beginLimitProbe(session.id);
      const probeShowedOutput = () => { endLimitProbe(session.id); };
      let retryResult: EngineResult;
      // The process that held the session's background tasks may have been released since the turn began (a hop that failed before
      // the wait): the retry leads with the note, and settle clears what it carried once the engine has read it.
      // The retry also carries any pause notice the wait earned (`retryPrompt`), built now that the wait is over.
      const resumeSessionId = currentSession.engineSessionId ?? undefined;
      const { promptToRun: retryPrompt, carriedLeftBackgroundTaskIds } = withLeftBackgroundTasksNote(getSession(session.id) ?? currentSession, opts.retryPrompt?.(resumeSessionId) ?? prompt);
      try {
        retryResult = await timedEngine(engine).run({
          prompt: retryPrompt,
          typedText: opts.typedText,
          resumeSessionId,
          systemPrompt,
          platformContextRefresh,
          cwd: spawnCwd(session, Boolean(remote)),
          bin: engineConfig.bin,
          model: retryModel,
          effortLevel,
          cliFlags,
          quick: opts.quick,
          // The retry is a fresh spawn, not a resume of the limited process, so it
          // re-states where the session runs. Omit this and a rate-limited remote
          // turn silently comes back on the gateway. A session standing on a remote
          // account retries on that account's directory, as `claudeProfile` follows a local one.
          ...withStandingRemoteAccount(remoteTarget, session),
          claudeProfile,
          resolvedMcp,
          attachments: attachments?.length ? attachments : undefined,
          sessionId: session.id,
          source: runtimeSessionSource(session.source),
          ...(hooks.onRetryStream ? { onStream: (delta: StreamDelta) => {
            if (delta.type === "text" || delta.type === "text_snapshot" || delta.type === "tool_use" || delta.type === "tool_result") probeShowedOutput();
            hooks.onRetryStream!(delta);
          } } : {}),
        });
      } catch (err) {
        // The engine's own last-moment check found the host gone: try again later rather than fail the turn.
        const notReady = hostNotReadyFromThrown(err);
        if (!notReady) throw err;
        retryResult = { sessionId: "", result: "", error: notReady };
      } finally {
        endLimitProbe(session.id);
      }

      if (retryResult.error && isHostNotReadyError(retryResult.error)) {
        const parked = await parkForHost(retryResult.error);
        if (typeof parked !== "number") return parked;
        nextDelayMs = parked;
        continue;
      }
      hostAnswered();

      const retryInterrupted = retryResult.error?.startsWith("Interrupted");
      const retryRateLimit = !retryInterrupted ? detectRateLimit(retryResult) : { limited: false as const };

      if (retryRateLimit.limited) {
        recordCutOffSpend(session.id, retryResult, { engine: session.engine, model: retryModel });
        recordAccountRateLimit(account, session.engine, engineLabel, retryRateLimit.resetsAt, {
          healthKey: limitedKey, model: retryModel, error: retryResult.error, config: opts.config, host: remote?.remoteHost,
        });
        earlyReset?.limitedAgain();
        logger.info(`Session ${session.id} still rate limited (attempt ${attempt})`);

        const next = computeNextRetryDelayMs(retryRateLimit.resetsAt);
        const nextResumeAt = earlier(next.resumeAt, handBackAt);
        if (next.resumeAt) {
          unstatedAttempts = 0;
          nextDelayMs = next.delayMs;
        } else {
          unstatedAttempts++;
          nextDelayMs = nextUnstatedParkDelayMs(nextDelayMs);
        }

        const waitingAgain = updateSessionForAttempt(session.id, attemptToken, {
          ...(retryResult.sessionId?.trim() ? nextEngineSessionFields(currentSession, currentSession.engine, retryResult.sessionId) : {}),
          status: "waiting",
          lastActivity: new Date().toISOString(),
          lastError: withSignedOut(nextResumeAt
            ? `${engineLabel} usage limit — resumes ${nextResumeAt.toISOString()}`
            : `${engineLabel} usage limit — waiting for reset`, signedOut),
        });
        if (!waitingAgain) {
          await hooks.onCancelled?.();
          return { kind: "cancelled" };
        }

        await hooks.onStillLimited?.({ attempt, resumeAt: nextResumeAt ?? null });
        if (unstatedAttempts >= MAX_UNSTATED_PARK_ATTEMPTS && !handBackAt) {
          logger.warn(
            `Session ${session.id} stopping after ${unstatedAttempts} retries against a ${engineLabel} usage limit that never named a reset`,
          );
          break;
        }
        continue;
      }

      // The target answered a turn begun after its limit was recorded: the record is stale.
      if (!retryResult.error) {
        recordTurnServed({ engine: session.engine, key: limitedKey, startedMs: retryStartedMs, model: retryModel, servedOn: remote?.remoteHost });
      }
      // Success (or non-rate-limit error) — hand off to caller for persistence + transport.
      await hooks.onRetrySuccess?.(retryResult, { carriedLeftBackgroundTaskIds });
      logger.info(`Session ${session.id} resumed after usage reset`);
      return { kind: "resumed", result: retryResult };
    }

    // Deadline exhausted, or the unstated-reset park gave up, without recovery.
    await hooks.onTimeout?.();
    logger.warn(`Session ${session.id} exhausted usage limit retries`);
    return { kind: "timeout" };
  } finally {
    clearInterval(heartbeat);
  }
}

/** Say why a stand-in's wait ended: its own target cleared, or the override's window closed. */
function noteHandBack(sessionId: string, due: "window" | "own-target-cleared"): void {
  logger.info(
    due === "own-target-cleared"
      ? `Session ${sessionId}: its own target's limit was cleared while it waited on a stand-in; handing the turn back to it now`
      : `Session ${sessionId}: the stand-in's window closed; handing the turn back to its own target`,
  );
}

/** Say why a wait ended early, in the log and on the session's status line. */
function noteEarlyReset(sessionId: string, attemptToken: string, engineLabel: string, reset: EarlyReset, signedOut?: readonly string[]): void {
  const readAt = reset.readAt.toISOString();
  if (reset.kind === "lifted") {
    logger.info(`Session ${sessionId}: ${engineLabel} usage reading at ${readAt} shows the limit lifted before its stated reset; retrying now`);
    return;
  }
  const reopensAt = reset.reopensAt.toISOString();
  logger.info(`Session ${sessionId}: ${engineLabel} usage reading at ${readAt} moves the reset earlier, to ${reopensAt}`);
  updateSessionForAttempt(sessionId, attemptToken, { lastError: withSignedOut(`${engineLabel} usage limit — resumes ${reopensAt}`, signedOut) }, ["waiting"]);
}

/**
 * Sleep up to `delayMs` while the session stays `waiting`. `earlyWake`, asked
 * about once a minute with the current end, may bring the end forward (never
 * back): a usage reading that shows the limit lifted or reopening sooner.
 */
async function waitWhileSessionWaiting(sessionId: string, delayMs: number, earlyWake?: (endMs: number) => number | undefined): Promise<boolean> {
  let end = Date.now() + Math.max(0, delayMs);
  let nextLook = Date.now() + EARLY_RESET_POLL_MS;
  while (Date.now() < end) {
    const currentSession = getSession(sessionId);
    if (!currentSession || currentSession.status !== "waiting") return false;
    if (earlyWake && Date.now() >= nextLook) {
      nextLook = Date.now() + EARLY_RESET_POLL_MS;
      const wakeAt = earlyWake(end);
      if (wakeAt !== undefined) end = Math.min(end, Math.max(Date.now(), wakeAt));
      if (Date.now() >= end) break;
    }
    const sleepMs = Math.min(WAIT_CANCEL_POLL_MS, end - Date.now());
    if (sleepMs > 0) await new Promise<void>((resolve) => setTimeout(resolve, sleepMs));
  }
  const currentSession = getSession(sessionId);
  return !!currentSession && currentSession.status === "waiting";
}
