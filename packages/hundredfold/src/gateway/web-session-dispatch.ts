import fs from "node:fs";
import path from "node:path";
import {
  getFile,
  getSession,
  getQueueItem,
  beginSessionAttempt,
  listReleasableParentCompletionQueuesForSource,
} from "../sessions/registry.js";
import { FILES_DIR } from "../shared/paths.js";
import { settleSteeredDelivery } from "../sessions/steered-deliveries.js";
import { settleTurn } from "../sessions/turn/completion.js";
import { isKeptPrompt, restartedTurn, settleLoginStops } from "../sessions/login-stops.js";
import { cutOffCronFireTurn, leavesCronFireToWake, markCronFireAttempt } from "../sessions/cron-fire.js";
import { deliverCronAnswer } from "./connector-reply.js";
import { maybeRevertEngineOverride } from "../sessions/engine-override.js";
import { applyPendingSwitch } from "../sessions/pending-switch-apply.js";
import { pendingSwitchOfResume } from "../sessions/pending-switch.js";
import { resolveTurnHierarchy } from "../sessions/turn/preflight.js";
import { orgRegistry } from "./org-registry.js";
import { runTurn } from "../sessions/turn/runner.js";
import { logger } from "../shared/logger.js";
import type { Engine, Session } from "../shared/types.js";
import { createWebTurnSurface, type WebTurnSurfaceOptions } from "./web-turn-surface.js";
import { resolveMessageAudiences } from "./speech-context.js";
import { withVoiceEnvelope } from "../voice/envelope.js";
// Type-only, so the pair below can name the context every web route already
// carries without this module and api.ts importing each other at runtime.
import { startDelegatedTurn } from "./delegation-handoff.js";
import { recordTurnRequester } from "../sessions/turn-requester.js";
import { recordTurnStartedByChildReport } from "../sessions/settled-session-reply.js";
import { isHeartbeatQueueItem, markHeartbeatTurn } from "../heartbeats/turn-origin.js";
import { staleChildWatchWakeReason } from "../heartbeats/child-watch.js";
import { retireStaleLateralNotice } from "../sessions/lateral-notice-staleness.js";
import { withdrawDetachedOnlyQueueItems } from "../sessions/detachments.js";
import { clearTurnOutput, markTurnOutput } from "../sessions/turn/output-clock.js";
import { placeDeliveredMessages } from "../sessions/delivered-messages.js";
import type { ApiContext } from "./api.js";
import { announceRemovedMessages } from "./announce-withdrawn.js";

/**
 * How a turn on a web-surfaced session is dispatched and run.
 *
 * Lifted out of api.ts unchanged so a caller that is not an HTTP route — the
 * apps' `sessions.spawn` — starts a turn the same way every route does,
 * rather than through a second copy of the queue, attempt and settlement dance.
 */

/** The turn surface every web-dispatched turn reports through. */
export function webTurnSurface(sessionId: string, context: ApiContext, turn: Pick<WebTurnSurfaceOptions, "cronFire" | "holdAnswer"> = {}) {
  return createWebTurnSurface({
    ...turn,
    sessionId,
    emit: context.emit,
    connectors: context.connectors,
    getConfig: context.getConfig,
  });
}

/**
 * A turn that never reached settlement, settled.
 *
 * Only when an attempt was actually begun: without a token there is no attempt
 * to fail, and inventing one would mark a session errored for a dispatch that
 * never started it.
 */
async function settleDispatchFailure(
  session: Session,
  context: ApiContext,
  attemptToken: string | undefined,
  queueItemId: string | undefined,
  err: unknown,
): Promise<void> {
  const errMsg = err instanceof Error ? err.message : String(err);
  logger.error(`Web session ${session.id} dispatch error: ${errMsg}`);
  if (!attemptToken) return;
  await settleTurn({
    sessionId: session.id,
    attemptToken,
    outcome: "failed",
    error: errMsg,
    surface: webTurnSurface(session.id, context),
  });
  settleLoginStops({ sessionId: session.id, attemptToken, queueItemId, answered: false });
}

/**
 * A queued wake that has nothing left to say is dropped (the queue closes its row) rather than
 * spending a model turn to find that out: a child-watch wake that can wait here for hours, once
 * nothing is left to watch; a notice that a sender's messages are undelivered, once they have all
 * run or been withdrawn; and, gate G5, a wake whose every update is from a child the session
 * detached from after the wake was accepted. True when it was dropped.
 */
function dropWakeWithNothingToSay(session: Session, context: ApiContext, queueItemId: string | undefined): boolean {
  const stale = staleChildWatchWakeReason(queueItemId);
  if (stale) {
    logger.info(`Dropped stale child-watch wake ${queueItemId} for session ${session.id}: ${stale}`);
    return true;
  }
  const staleNotice = retireStaleLateralNotice(queueItemId);
  if (staleNotice) {
    logger.info(`Dropped stale undelivered-messages notice ${queueItemId} for session ${session.id}: ${staleNotice.reason}`);
    announceRemovedMessages(context, session, staleNotice.removedMessageIds);
    return true;
  }
  if (queueItemId && withdrawDetachedOnlyQueueItems(session.id, { queueItemIds: [queueItemId], running: true }).queueItemIds.length > 0) {
    logger.info(`Dropped queued wake ${queueItemId} for session ${session.id}: its updates are from sessions it detached from`);
    return true;
  }
  return false;
}

/**
 * One turn, once the queue has let it through.
 *
 * `onAttempt` fires the moment the attempt exists rather than when the turn
 * finishes, because a turn that throws still has an attempt to settle — a
 * token published only on success would leave exactly the failures that need
 * settling with nothing to settle.
 */
async function runQueuedTurn(
  session: Session,
  context: ApiContext,
  request: Omit<WebTurnRequest, "attemptToken">,
  opts: { sessionKey: string; queueItemId?: string; operatorTurn?: boolean; userTurn?: boolean; onAttempt: (token: string) => void },
): Promise<void> {
  if (dropWakeWithNothingToSay(session, context, opts.queueItemId)) return;
  // Asked of the chat as its last turn left it: this turn's own attempt ends the question.
  const cutOffFire = cutOffCronFireTurn(session.id, opts.queueItemId);
  const startedAttempt = beginSessionAttempt(session.id, {
    lastActivity: new Date().toISOString(),
    lastError: null,
    attemptOperatorTurn: opts.operatorTurn === true,
  });
  if (!startedAttempt?.attemptToken) {
    logger.info(`Skipping web session ${session.id}: attempt could not be started`);
    return;
  }
  opts.onAttempt(startedAttempt.attemptToken);
  if (isHeartbeatQueueItem(opts.queueItemId)) markHeartbeatTurn(session.id, startedAttempt.attemptToken);
  startDelegatedTurn(startedAttempt, opts.queueItemId);
  recordTurnRequester(startedAttempt, opts.queueItemId);
  recordTurnStartedByChildReport(startedAttempt, opts.queueItemId);
  // What this turn reads goes after what the turn ahead of it wrote, in the store and in every live view.
  const messageIds = placeDeliveredMessages(session.id, opts.queueItemId);
  // Tells a listener (voice) whether a person's message started this turn. A turn that answers a notification
  // must not cut off the reply being spoken to a person: it is spoken after it.
  context.emit("session:started", { sessionId: session.id, userTurn: opts.userTurn === true, ...(messageIds.length > 0 ? { messageIds } : {}) });
  // Item moved pending → running: refresh the queue panel.
  if (opts.queueItemId) context.emit("queue:updated", { sessionId: session.id, sessionKey: opts.sessionKey });
  // The turn's progress clock starts with the attempt, not when the runner reaches the engine.
  markTurnOutput(session.id);
  try {
    const turn = { ...request, attemptToken: startedAttempt.attemptToken, queueItemId: opts.queueItemId };
    if (cutOffFire === "notice") await runNoticeAfterCutOffFire(startedAttempt, context, turn);
    else await runWebSession(startedAttempt, context, { ...turn, carriesCronFire: cutOffFire === "wake" });
  } finally {
    clearTurnOutput(session.id);
  }
}

/** A notice's turn in a job's chat whose run a restart cut off: its answer is the run's, unless a wake is still coming to finish that. */
async function runNoticeAfterCutOffFire(session: Session, context: ApiContext, turn: WebTurnRequest): Promise<void> {
  const answers: string[] = [];
  try {
    await runWebSession(session, context, { ...turn, carriesCronFire: true, holdAnswer: (text) => answers.push(text) });
  } finally {
    const answered = leavesCronFireToWake(session.id, turn.attemptToken) ? undefined : getSession(session.id);
    if (answered) for (const text of answers) await deliverCronAnswer(answered, text, context.connectors);
  }
}

/**
 * What this turn actually runs, decided when the queue lets it through rather
 * than when it was enqueued.
 *
 * A parked row can be edited while it waits. The operator is looking at the
 * row, so the row wins — and it wins whole: text, attachments and speech origin
 * travel together. The speech note is recomputed from that text exactly as
 * `resolveMessageAudiences` requires: derived per dispatch, never persisted.
 */
function requestForTurn(
  dispatched: Omit<WebTurnRequest, "attemptToken">,
  queueItemId?: string,
): Omit<WebTurnRequest, "attemptToken"> {
  const parked = queueItemId ? getQueueItem(queueItemId) : undefined;
  if (!parked) return dispatched;
  // Its text always. Its attachments only if it recorded any. A gateway delivery
  // with files does; other notifications and the workflow and app paths enqueue
  // without a payload and still carry files on the closure, and overriding those
  // with "none" would silently drop them.
  const prompt = withVoiceEnvelope(
    resolveMessageAudiences(parked.prompt, parked.dispatch?.speechDerived === true).engine,
    parked.dispatch?.voiceEnvelope,
  );
  // The operator's words are the row's text, without the notes put around it above.
  const typedText = parked.dispatch?.typed ?? dispatched.typedText !== undefined ? parked.prompt : undefined;
  if (!parked.dispatch) return { ...dispatched, prompt, typedText };
  return { ...dispatched, prompt, typedText, attachments: parked.dispatch.attachments.length > 0 ? parked.dispatch.attachments : undefined };
}

/**
 * Whether the engine already has this row's input: handed to the turn that ran
 * ahead of it, it was read by that turn, or run by the engine right after it.
 * Running the row as well would answer it twice. Taken back out, the row runs as usual.
 */
async function wasSteeredIn(session: Session, queueItemId: string | undefined): Promise<boolean> {
  const outcome = await settleSteeredDelivery(queueItemId);
  if (outcome === undefined || outcome === "withdrawn") return false;
  logger.info(`Session ${session.id} turn ${queueItemId} was steered into the running turn; no turn of its own`);
  return true;
}

/** How one web turn is dispatched, beyond the session, prompt, engine and gateway it runs in. */
interface WebRunOptions {
  delayMs?: number;
  queueItemId?: string;
  attachments?: string[];
  /** The operator sent this message themselves (an operator-authenticated
   *  user message, never a notification). Stamped on the attempt it runs in;
   *  absent means it is not, which is what every other caller wants. */
  operatorTurn?: boolean;
  /** A person's message (the operator's or a member's) started this turn. Absent means it answers a
   *  notification: a callback, a wake, a Todo or a brief. */
  userTurn?: boolean;
}

export function dispatchWebSessionRun(
  session: Session,
  prompt: string,
  engine: Engine,
  context: ApiContext,
  opts?: WebRunOptions,
): void {
  let dispatchedAttemptToken: string | undefined;
  const sessionKey = session.sessionKey || session.sourceRef;
  const run = async () => {
    try {
      await context.sessionManager.getQueue().enqueue(sessionKey, async () => {
        if (await wasSteeredIn(session, opts?.queueItemId)) return;
        // Settled while the turn still holds its queue slot, so that nobody sees the slot free and the failure not yet written.
        await runQueuedTurn(session, context, requestForTurn({
          prompt, engine, attachments: opts?.attachments, ...(opts?.operatorTurn ? { typedText: prompt } : {}),
        }, opts?.queueItemId), {
          sessionKey,
          queueItemId: opts?.queueItemId,
          operatorTurn: opts?.operatorTurn,
          userTurn: opts?.userTurn,
          onAttempt: (token) => { dispatchedAttemptToken = token; },
        }).catch((err: unknown) => settleDispatchFailure(session, context, dispatchedAttemptToken, opts?.queueItemId, err));
      }, opts?.queueItemId);
    } finally {
      // Item settled (completed/cancelled/errored): refresh so the "N queued"
      // panel drains. Without this the panel only refreshes on enqueue and the
      // badge sticks at its peak. (queue.ts marks the DB row done in its finally.)
      if (opts?.queueItemId) context.emit("queue:updated", { sessionId: session.id, sessionKey });
      for (const held of listReleasableParentCompletionQueuesForSource(session.id)) {
        context.sessionManager.getQueue().releaseCallbackDrain(held.sessionKey, held.queueItemId);
      }
    }
  };

  const launch = () => {
    run().catch((err) => settleDispatchFailure(session, context, dispatchedAttemptToken, opts?.queueItemId, err));
  };

  if (opts?.delayMs && opts.delayMs > 0) {
    setTimeout(launch, opts.delayMs);
  } else {
    launch();
  }
}
/** What one turn needs beyond the session and the gateway it runs in. */
interface WebTurnRequest {
  prompt: string;
  /** The words of `prompt` the operator typed (`TurnInput.typedText`). */
  typedText?: string;
  engine: Engine;
  attemptToken: string;
  attachments?: string[];
  /** The queue row this turn runs for: how a self-compaction resume is matched to the switch it carries. */
  queueItemId?: string;
  /** This turn carries on a scheduled job's run that a restart cut off. */
  carriesCronFire?: boolean;
  /** Takes the turn's answer instead of sending it on. */
  holdAnswer?: (text: string) => void;
}

/**
 * A session's own switch (compact_session with a target) is applied here, when its resume turn
 * starts: the compaction has settled, a stop between the two turns would have withdrawn the
 * switch, and the prompt depends on how the compaction ended. A resume that matches no pending
 * switch (stale, or withdrawn by an operator's switch) is left as queued. Runs before the
 * stand-in revert, so the revert and the engine pick see the switched row.
 */
function applySessionSwitch(
  liveSession: Session,
  context: ApiContext,
  request: WebTurnRequest,
): { session: Session; request: WebTurnRequest; moved: boolean } {
  const pending = pendingSwitchOfResume(liveSession, request.queueItemId);
  const applied = pending
    ? applyPendingSwitch({ config: context.getConfig(), emit: context.emit }, liveSession, pending, request.attemptToken)
    : undefined;
  if (!applied) return { session: liveSession, request, moved: false };
  return { session: applied.session, request: { ...request, prompt: applied.prompt }, moved: applied.applied };
}

/**
 * CLI-mode sends run against the PTY-backed view of the engine so the user sees the turn stream
 * into their live xterm; everything else takes the headless engine from the session manager. A
 * switched turn runs headless on its new engine: the terminal view the dispatch picked belongs to
 * the one it left.
 */
function engineForTurn(context: ApiContext, dispatched: Session, current: Session, requested: Engine, moved: boolean): Engine | undefined {
  const preferredPtyView = !moved && context.ptyViewEngines?.[dispatched.engine] === requested;
  return (preferredPtyView ? context.ptyViewEngines?.[current.engine] : undefined) ?? context.sessionManager.getEngine(current.engine);
}

async function runWebSession(
  session: Session,
  context: ApiContext,
  request: WebTurnRequest,
): Promise<void> {
  const startedSession = getSession(session.id);
  if (!startedSession) {
    logger.info(`Skipping deleted web session ${session.id} before run start`);
    return;
  }
  const { session: liveSession, request: turnRequest, moved } = applySessionSwitch(startedSession, context, request);
  // A session moved onto a stand-in by a spent allowance goes back to the engine
  // it left once that window has passed. Checked here, when the queue lets the
  // turn through, because every web entry point reaches this one — a message,
  // a callback, a Todo wake, a reused delegate — and the engine below is picked
  // from the row as it stands after it.
  const employee = liveSession.employee ? orgRegistry(context.getConfig()).get(liveSession.employee) : undefined;
  const currentSession = maybeRevertEngineOverride(liveSession, employee, context.getConfig());

  // The job's own run, brought back here: by a sign-in, or by the wake after a restart cut it off.
  const cronFire = turnRequest.carriesCronFire === true
    || (currentSession.source === "cron" && isKeptPrompt(restartedTurn(turnRequest.queueItemId)));
  const turnSession = cronFire ? markCronFireAttempt(currentSession) : currentSession;
  const runtimeEngine = engineForTurn(context, session, currentSession, turnRequest.engine, moved);

  await runTurn({
    session: turnSession,
    attemptToken: turnRequest.attemptToken,
    prompt: turnRequest.prompt,
    typedText: turnRequest.typedText,
    queueItemId: turnRequest.queueItemId,
    attachments: turnRequest.attachments ?? [],
    employee,
    config: context.getConfig(),
    engines: context.sessionManager.getEngines(),
    engineOverride: runtimeEngine,
    gatewayBootId: context.gatewayBootId ?? "",
    connectorNames: Array.from(context.connectors.keys()),
    roster: await resolveTurnHierarchy(context.getConfig()),
    channel: currentSession.sourceRef,
    user: currentSession.userId ?? "web-user",
  }, webTurnSurface(currentSession.id, context, { cronFire, holdAnswer: turnRequest.holdAnswer }));
}
/** Resolve an array of file IDs to local filesystem paths for engine consumption. */
export function resolveAttachmentPaths(fileIds: unknown): string[] {
  if (!Array.isArray(fileIds)) return [];
  const paths: string[] = [];
  for (const id of fileIds) {
    if (typeof id !== "string" || !id.trim()) continue;
    const meta = getFile(id);
    if (!meta) {
      logger.warn(`Attachment file not found: ${id}`);
      continue;
    }
    const filePath = path.join(FILES_DIR, meta.id, meta.filename);
    if (fs.existsSync(filePath)) {
      paths.push(filePath);
    } else if (meta.path && fs.existsSync(meta.path)) {
      paths.push(meta.path);
    } else {
      logger.warn(`Attachment file missing on disk: ${id} (${meta.filename})`);
    }
  }
  return paths;
}
