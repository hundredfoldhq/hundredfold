import { sessionClaudeProfile, sessionRemoteTarget } from "../session-account.js";
import { remoteScopeFor, spawnCwd } from "../session-cwd.js";
import { isRemoteTarget } from "../../shared/remote-target.js";
import { logger } from "../../shared/logger.js";
import { postEngineNotices } from "./engine-notices.js";
import { selectClaudeModelFallback } from "../../shared/model-fallback.js";
import { getModelRegistry, refreshClaudeModels } from "../../shared/models.js";
import type { EngineResult, EngineRunOpts, StreamDelta } from "../../shared/types.js";
import { getSession, insertMessage, updateSessionForAttempt } from "../registry.js";
import { normalizeBlockDeltaForTurn, type PartialStreamWriter } from "../partial-stream.js";
import { settleTurn } from "./completion.js";
import type { TurnHeartbeat } from "./heartbeat.js";
import { noteLoginVerdict, provesLogin } from "./login-verdict.js";
import { noteTurnOutput } from "./output-clock.js";
import type { TurnInput, TurnPlan, TurnSurface } from "./types.js";
import { withBoardReminder } from "./board-reminder.js";
import { rememberCompactionReminder } from "./compaction-reminder.js";
import { withPauseNotice } from "../pause-notice.js";
import { timedEngine } from "../run-timed.js";
import { recordReply } from "../message-events.js";
import { announcingStart } from "../../work-grants/session-start.js";

/** One engine invocation plus the context that was built for it. */
export interface EngineAttempt {
  result: EngineResult;
  fingerprint: string;
  contextRefresh: string | undefined;
  systemPrompt: string;
}

export interface EngineAttemptArgs {
  input: TurnInput;
  plan: TurnPlan;
  surface: TurnSurface;
  heartbeat: TurnHeartbeat;
  partialStream: PartialStreamWriter;
  turnStartedAt: number;
  model: string | undefined;
  /** As in TurnRun. */
  postedNotices?: Set<string>;
}

/** The files the engine is called with, held ones first, and which of them were held. */
function filesForEngine(input: TurnInput, plan: TurnPlan): Pick<EngineRunOpts, "attachments" | "heldAttachments"> {
  const held = plan.heldAttachments ?? [];
  const files = [...held, ...input.attachments];
  return { attachments: files.length ? files : undefined, ...(held.length ? { heldAttachments: held } : {}) };
}

/**
 * The prompt the engine is called with: the turn's message, any notice of what changed (a pause, its memory) and the board reminder. If the engine
 * compacts the conversation during the turn, the reminder goes with it, so the reminder this
 * prompt carries (none, for an engine command) is noted for the hook relay to give back
 * (compaction-reminder.ts).
 */
function promptForEngine(sessionId: string, plan: TurnPlan): string {
  const paused = withPauseNotice(plan.promptToRun, plan.pauseNotice);
  const message = withPauseNotice(paused, plan.memory?.notice(plan.resumeSessionId));
  const prompt = withBoardReminder(message, plan.boardReminder);
  rememberCompactionReminder(sessionId, prompt === message ? undefined : plan.boardReminder);
  return prompt;
}

/**
 * Run the engine once for this turn. The system prompt is rebuilt per attempt
 * because a model fallback changes the platform context, and the context
 * fingerprint recorded against the resumed engine session must match the prompt
 * the engine actually saw.
 */
export async function runEngineAttempt(args: EngineAttemptArgs): Promise<EngineAttempt> {
  const { input, plan, surface, partialStream } = args;
  const sessionId = input.session.id;
  const prepared = plan.prepareContext(args.model);

  const engine = timedEngine(announcingStart(plan.engine, input.employee));
  const result = await engine.run({
    prompt: promptForEngine(sessionId, plan),
    typedText: input.typedText,
    resumeSessionId: plan.resumeSessionId,
    systemPrompt: prepared.systemPrompt,
    platformContextRefresh: prepared.refresh,
    quick: plan.quick,
    cwd: spawnCwd(input.session, isRemoteTarget(input.employee)),
    bin: plan.engineConfig.bin,
    model: args.model,
    effortLevel: plan.effortLevel,
    cliFlags: input.employee?.cliFlags,
    // `cwd` above is the gateway-side working directory (the Hundredfold home, or a scoped
    // session's stage directory) and is meaningless on the remote host. The engine branches on `remoteHost` and
    // uses `remoteCwd` instead — passing both is what lets one code path serve
    // a local and a remote employee.
    // A scoped employee's remote cwd is its department's stage directory on the host.
    ...sessionRemoteTarget(input.employee, remoteScopeFor(input.config.remote, input.session), input.session),
    claudeProfile: sessionClaudeProfile(input.session, input.employee),
    resolvedMcp: plan.resolvedMcp,
    ...filesForEngine(input, plan),
    sessionId,
    source: plan.runtimeSource,
    onStream: (delta) => handleStreamDelta(args, delta),
    onLateRecovery: ({ result: lateText, sessionId: engineSid }) => {
      void recoverLateTurn({ input, plan, surface, lateText, engineSid, fingerprint: prepared.fingerprint });
    },
  }).finally(() => {
    // Stop any pending debounced text flush so it can't re-insert a partial row
    // after the turn-end cleanup deletes them.
    partialStream.finish();
  });

  // Notices the engine asks for, once each, ahead of the reply.
  const { postedNotices } = args;
  await postEngineNotices(surface, sessionId, result.notices?.filter((notice) => !postedNotices?.has(notice)));
  for (const notice of result.notices ?? []) postedNotices?.add(notice);
  return {
    result,
    fingerprint: prepared.fingerprint,
    contextRefresh: prepared.refresh,
    systemPrompt: prepared.systemPrompt,
  };
}

/**
 * Mirror one live block into the session: refresh the context meter, keep the
 * heartbeat alive, push it to the transport, and persist it so a page refresh
 * restores the in-progress turn.
 */
function handleStreamDelta(args: EngineAttemptArgs, delta: StreamDelta): void {
  const sessionId = args.input.session.id;
  // A delta can arrive after the user deleted the session; never resurrect
  // registry state for it.
  if (!getSession(sessionId)) return;
  const normalized = normalizeBlockDeltaForTurn(delta, args.turnStartedAt);
  if (!normalized.ok) {
    logger.warn(`Dropped invalid block delta for session ${sessionId}: ${normalized.error}`);
    return;
  }
  noteTurnOutput(sessionId);
  const outgoing = normalized.delta;
  if (provesLogin(args.plan.engineName, outgoing)) noteLoginVerdict(args.input, "accepted");
  // Live context-meter: message_start.usage arrives as a `context` delta, once
  // per assistant message, so persisting it here is cheap and makes the meter
  // tick during the turn rather than only at completion.
  if (outgoing.type === "context") {
    const contextTokens = Number(outgoing.content);
    if (Number.isFinite(contextTokens) && contextTokens > 0) {
      updateSessionForAttempt(sessionId, args.input.attemptToken, { lastContextTokens: contextTokens });
    }
  }
  args.heartbeat.beat();
  // Persisted first: the writer stamps where a text delta sits in its block, which
  // lets a view opened mid-block join the read's text to the deltas without a seam.
  // If persisting fails the delta still goes out, unstamped.
  let positioned: StreamDelta | null = outgoing;
  try {
    positioned = args.partialStream.persist(outgoing);
  } catch (err) {
    logger.warn(`Failed to persist partial block for session ${sessionId}: ${err instanceof Error ? err.message : String(err)}`);
  }
  // A delta the writer drops (thinking past its cap) goes nowhere, so the live view and the stored row agree.
  // Pictures in memory are the writer's to store, and never go out on a stream event (a discarded writer keeps none).
  if (positioned) {
    const { toolImages: _inMemory, ...outgoingDelta } = positioned;
    args.surface.delta(outgoingDelta);
  }
}

/**
 * Claude occasionally rejects a model that was valid when the session was
 * created. Re-read the registry once and name a live substitute rather than
 * failing the turn on a stale model id. Returns the model to retry with, or
 * undefined when this turn should stand as it is.
 */
export async function resolveModelFallback(
  input: TurnInput,
  plan: TurnPlan,
  result: EngineResult,
  modelForTurn: string | undefined,
): Promise<string | undefined> {
  if (plan.engineName !== "claude" || !result.error || result.result.trim()) return undefined;
  const live = getSession(input.session.id);
  if (live?.attemptToken !== input.attemptToken || live.status !== "running") return undefined;

  await refreshClaudeModels(input.config);
  const fallbackModel = selectClaudeModelFallback({
    engine: plan.engineName,
    requestedModel: modelForTurn,
    error: result.error,
    models: getModelRegistry(input.config).claude?.models ?? [],
  });
  if (!fallbackModel) return undefined;
  logger.warn(`Claude model "${modelForTurn}" failed availability check; retrying session ${input.session.id} with "${fallbackModel}"`);
  return fallbackModel;
}

/** How long a late answer waits for the failure it supersedes to be settled. The engine can still be reading what the turn spent. */
const FAILURE_SETTLE_WAIT_MS = 60_000;
const FAILURE_SETTLE_POLL_MS = 100;

/** Wait until the session is no longer running this attempt. */
async function awaitAttemptSettled(sessionId: string, attemptToken: string): Promise<void> {
  const deadline = Date.now() + FAILURE_SETTLE_WAIT_MS;
  const running = () => {
    const live = getSession(sessionId);
    return live?.attemptToken === attemptToken && live.status === "running";
  };
  while (running() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, FAILURE_SETTLE_POLL_MS));
  }
}

/**
 * A turn that settled as failed but whose CLI later finished delivers its text
 * here, possibly before that failure has been written. Restore a clean idle status and label the answer as a supersede, unless
 * the session is gone or a newer turn already owns it.
 */
async function recoverLateTurn(args: {
  input: TurnInput;
  plan: TurnPlan;
  surface: TurnSurface;
  lateText: string;
  engineSid: string;
  fingerprint: string;
}): Promise<void> {
  const { input, plan, surface } = args;
  const sessionId = input.session.id;
  await awaitAttemptSettled(sessionId, input.attemptToken);
  const live = getSession(sessionId);
  if (!live || live.engine !== plan.engineName) return;

  // The parent/channel already saw this turn fail — label the late answer so it
  // reads as a supersede, not a fresh unprompted turn.
  const labelled = `(recovered — this supersedes the earlier reported failure)\n\n${args.lateText}`;
  const recovered = await settleTurn({
    sessionId,
    attemptToken: input.attemptToken,
    outcome: "succeeded",
    result: labelled,
    error: null,
    ...(args.engineSid.trim()
      ? {
        engineSession: {
          engine: plan.engineName,
          nativeId: args.engineSid,
          meta: { model: plan.model, effortLevel: plan.effortLevel, platformContextFingerprint: args.fingerprint },
        },
      }
      : {}),
    // A recovery settles the failed turn's own row, so it lands out of `error`
    // rather than the default running-only fence.
    expectedStatuses: ["error"],
    employee: input.employee,
    surface,
  });
  if (!recovered) return;
  // It answered after all, so it did read what the prompt told it.
  plan.memory?.heard(args.engineSid);

  insertMessage(sessionId, "assistant", args.lateText);
  recordReply(sessionId);
  await surface.reply(labelled);
  logger.info(`Session ${sessionId} recovered by late Stop after a failed turn`);
}
