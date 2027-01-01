import fs from "node:fs";
import path from "node:path";
import { buildPlatformContextRefresh, fingerprintPlatformContext } from "../../engines/platform-context.js";
import { expandPath } from "../../shared/file-read-policy.js";
import { isBudgetExhausted } from "../../gateway/budgets.js";
import { refuseScopedTurn } from "./scoped-turn.js";
import { attachmentDisplayName } from "../../shared/remote-attachments.js";
import { isRemoteTarget, sshDestination } from "../../shared/remote-target.js";
import { refuseClaudeLogin } from "./claude-login-refusal.js";
import { signedOutTurnCanMove } from "../signed-out-fallback.js";
import { resolveEffort } from "../../shared/effort.js";
import { isCompactCommand, isRawEngineCommand } from "../../shared/skill-commands.js";
import { opencodeMode } from "../../engines/opencode-server.js";
import { compactCommandRefusal } from "../compact-command.js";
import { isCalendarRunSession } from "../../calendar/runs/confine.js";
import { heldTurnGate } from "../held/turn-gate.js";
import { heldMessage } from "../held/line.js";
import { heldPlan } from "../held/plan.js";
import { quickPlan } from "../quick-preset.js";
import { personalEmployeeBrief } from "../../calendar/privacy/notice.js";
import { initDb } from "../../shared/db.js";
import { isWalkEngine } from "../../board-walk/settings.js";
import { logger } from "../../shared/logger.js";
import { effortLevelsForModel, engineSupportsRemote, engineUnavailableMessage, isKnownEngine } from "../../shared/models.js";
import { remoteEngineMissingMessage } from "../../engines/remote-stage.js";
import { engineInstalledWhereRun } from "../availability-registry.js";
import type { EngineSessionRef, ResolvedMcpConfig, Session } from "../../shared/types.js";
import { buildContext, buildPlatformContextSnapshot, runtimeSessionSource, type BuildContextOptions } from "../context.js";
import { resolveEngineRunMcp } from "../engine-run-mcp.js";
import { claudeThreadOnAnotherAccount, getEngineSessionRef, getMessages } from "../registry.js";
import { openTurnMessages } from "../queue-item-registry.js";
import { isRemoteMcpSession } from "../remote-mcp-session.js";
import { isTerminalSession, TERMINAL_REFUSES_MESSAGES } from "../../terminals/session.js";
import { readUnseenInterrupted, unseenInterruptedAttachments, unseenInterruptedTexts } from "./superseded.js";
import { withLeftBackgroundNote } from "../left-background-tasks.js";
import { withInterruptedPrompts } from "../../shared/interrupted-prompts.js";
import { resolveBoardReminder } from "./board-reminder.js";
import { isSlashPrompt, takeTurnPause } from "../pause-notice.js";
import { memoryOn } from "../../shared/memory-config.js";
import { TurnMemory } from "../../memory/told.js";
import { findBuiltinMcp } from "../../mcp/builtin-name.js";
import type { TurnAbort, TurnHierarchy, TurnInput, TurnPlan, TurnPreflight } from "./types.js";
export { warnIfNearUsageLimit } from "./usage-warning.js";

import { SYNC_TRANSCRIPT_MESSAGES, TRANSCRIPT_MAX_BYTES, TRANSCRIPT_MESSAGE_MAX_BYTES, engineText, syncTranscriptPrompt, isRelayedMessage, relayLabel } from "./sync-transcript.js";
import { clipToBytes } from "./clip-to-bytes.js";
import { LOST_CONVERSATION_META_KEY, LOST_CONVERSATION_NOTICE_KIND, SYNC_MODE_META_KEY, withoutCatchUpMarkers } from "../sync-markers.js";
import { historyPointerPrompt } from "./history-pointer.js";
import { ACCOUNT_SWAP_INTRO, ENGINE_SWAP_INTRO, ENGINE_SWITCH_INTRO, LOST_CONVERSATION_INTRO } from "./catch-up-framing.js";

/**
 * Marks a session whose conversation on this engine was found gone: its next
 * turn without a resume id starts a fresh one handed a transcript, and the
 * marker clears when such a turn settles cleanly.
 */
export { LOST_CONVERSATION_META_KEY };

type EngineConfig = { bin?: string; model?: string; effortLevel?: string; childEffortOverride?: string };

/** Org hierarchy for the system prompt, or the reason this turn has none. */
export async function resolveTurnHierarchy(
  config: TurnInput["config"],
): Promise<TurnHierarchy> {
  try {
    const { readOrg } = await import("../../gateway/org-registry.js");
    const { resolveOrgHierarchy } = await import("../../gateway/org-hierarchy.js");
    const { registry, error } = readOrg(config);
    if (error) return { unavailable: error };
    // A board member's own employees are not on the roster of a turn that is not held: its words are theirs and its callers are theirs alone (call C94).
    const { withoutMemberEmployees } = await import("../../shared/personal-persona.js");
    return { hierarchy: resolveOrgHierarchy(withoutMemberEmployees(registry)) };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    logger.warn(`Org hierarchy resolution failed — the turn will report it: ${reason}`);
    return { unavailable: reason };
  }
}

/** Why a turn may not run; `signedOut` when it is the login it would run under. */
type Refusal = Pick<TurnAbort, "error" | "signedOut">;

/** Sessions that no engine may run, by what they are. */
function refuseSessionKind(session: Session): string | undefined {
  // D3: a connector anchor is an identity, never an agent. Running one would be an employee-less engine turn — COO-shaped.
  if (isRemoteMcpSession(session)) return "A remote MCP connector session never runs an engine; its results are read back through the connector.";
  if (isTerminalSession(session)) return TERMINAL_REFUSES_MESSAGES;
  if (isCalendarRunSession(session) && !isWalkEngine(session.engine)) {
    return `A scheduler run cannot be on "${session.engine}": it cannot be confined to the calendar's tools.`;
  }
  return undefined;
}

/** A held session runs only while its person is a member, on a version that has passed the check, on this machine, and takes no attachment. */
function refuseHeld(input: TurnInput): Refusal | undefined {
  const held = heldTurnGate(input.session, input.employee, input.config);
  if (!held.held) return undefined;
  if (!held.ok) return { error: held.error };
  return input.attachments.length > 0 ? { error: "This chat takes no attachments." } : undefined;
}

/**
 * The gates a turn must clear before an engine is worth spawning, in the order
 * that spends the least on a turn destined to fail: is the engine registered,
 * is its binary installed, is the employee still inside their budget. Returns
 * the error to settle as, or undefined when the turn may proceed.
 */
function refuseTurn(input: TurnInput): Refusal | undefined {
  const session = input.session;
  const kind = refuseSessionKind(session);
  if (kind) return { error: kind };
  if (!input.engineOverride && !input.engines.has(session.engine)) {
    return { error: `Engine "${session.engine}" not available` };
  }
  const heldRefusal = refuseHeld(input);
  if (heldRefusal) return heldRefusal;
  const missing = missingEngineMessage(input);
  if (missing) return { error: missing };
  if (session.employee && isBudgetExhausted(session.employee, input.config.budgets?.employees)) {
    return { error: `Budget limit exceeded for agent "${session.employee}". Session blocked.` };
  }
  return refuseScopedOrLogin(input);
}

/**
 * Why the session's engine is not installed where the turn runs, if it is not: on
 * the employee's host for a remote session whose engine can run there (the gateway
 * need not have it), on this gateway otherwise.
 */
function missingEngineMessage(input: TurnInput): string | undefined {
  const engine = input.session.engine;
  if (!isKnownEngine(engine)) return undefined;
  const host = isRemoteTarget(input.employee) ? sshDestination(input.employee) : undefined;
  if (engineInstalledWhereRun(input.config, engine, host)) return undefined;
  return host && engineSupportsRemote(engine) ? remoteEngineMissingMessage(host, engine) : engineUnavailableMessage(input.config, engine);
}

/** The department-scope gates (scoped-turn.ts), then the Claude login check. */
function refuseScopedOrLogin(input: TurnInput): Refusal | undefined {
  const scoped = refuseScopedTurn(input.session, input.engineOverride?.name, isRemoteTarget(input.employee), input.config.engines.claude?.bin);
  if (scoped) return { error: scoped };
  const login = refuseClaudeLogin(input);
  return login === undefined ? undefined : { error: login, signedOut: true };
}

function resolveTurnEffort(input: TurnInput, engineConfig: EngineConfig): string | undefined {
  const session = input.session;
  return resolveEffort(
    engineConfig,
    session,
    input.employee,
    effortLevelsForModel(input.config, session.engine, session.model ?? undefined),
  );
}

/** What the system prompt is built from, minus the model each attempt picks. */
function contextOptionsFor(
  input: TurnInput,
  effortLevel: string | undefined,
  resolvedMcp: ResolvedMcpConfig | undefined,
  runtimeSource: string,
): Omit<BuildContextOptions, "model"> {
  return {
    source: runtimeSource,
    channel: input.channel,
    thread: input.thread,
    user: input.user,
    employee: input.employee,
    engine: input.session.engine,
    connectors: input.connectorNames,
    config: input.config,
    gatewayBootId: input.gatewayBootId,
    sessionId: input.session.id,
    effortLevel,
    channelName: input.channelName,
    hierarchy: input.roster?.hierarchy,
    rosterUnavailable: input.roster?.unavailable,
    // The diet keys off the built-in hundredfold server specifically — custom MCP
    // servers don't carry the company tools.
    hundredfoldMcpAttached: Boolean(findBuiltinMcp(resolvedMcp?.mcpServers)),
  };
}

/**
 * Resolve everything `engine.run` needs, or the reason the turn cannot run. A held session's turn is planned as any
 * other's on a message that starts with the gateway's line, so that what its person wrote is words, whatever it starts
 * with, and is then given nothing of the company's (sessions/held/plan.ts).
 */
export function preflightTurn(input: TurnInput): TurnPreflight {
  const refusal = refuseTurn(input);
  if (!refusal) return planTurn(input);
  // A refused login with somewhere else to go is planned all the same: the chain runs the plan.
  if (!refusal.signedOut || !signedOutTurnCanMove(input)) return { ok: false, ...refusal };
  const plan = planTurn(input);
  return plan.ok ? { ...plan, signInRefusal: refusal.error } : plan;
}

function planTurn(input: TurnInput): TurnPreflight {
  const held = heldTurnGate(input.session, input.employee, input.config);
  if (!held.held || !held.ok) return quickPreflight(input);
  const plan = preflightPlan({ ...input, prompt: heldMessage(input.prompt) });
  return plan.ok ? heldPlan(plan, input.employee, held.turn.tools, input.employee ? personalEmployeeBrief(initDb(), input.employee.name) : undefined) : plan;
}

function quickPreflight(input: TurnInput): TurnPreflight {
  const plan = preflightPlan(input);
  return plan.ok ? quickPlan(input.session, plan.engine, plan) : plan;
}

function preflightPlan(input: TurnInput): TurnPreflight {
  const session = input.session;
  const engineName = session.engine;
  const resumeRef = getEngineSessionRef(session, engineName);
  const compaction = isCompactCommand(input.prompt);
  const declined = commandRefusal(input, engineName, compaction, Boolean(resumeRef.id));
  if (declined) return { ok: false, error: declined, declined: true };
  const { resolvedMcp } = resolveEngineRunMcp({
    config: input.config,
    employee: input.employee,
    engine: engineName,
    sessionId: session.id,
  });

  // Per-engine config keyed by engine name; unconfigured optional engines
  // resolve to {} so the engine falls back to dynamic bin/model resolution.
  const engineConfig = (input.config.engines as unknown as Record<string, EngineConfig | undefined>)[engineName] ?? {};
  const effortLevel = resolveTurnEffort(input, engineConfig);
  const runtimeSource = runtimeSessionSource(session.source);

  const baseContextOptions = contextOptionsFor(input, effortLevel, resolvedMcp, runtimeSource);
  const rawCommand = isRawEngineCommand(engineName, input.prompt);
  const memory = turnMemory(input, baseContextOptions.hundredfoldMcpAttached === true, compaction || rawCommand || isSlashPrompt(input.prompt));
  const turnPrompt = rawCommand
    ? verbatimTurnPrompt(input.prompt)
    : withHeldFiles(session, input.attachments, withLeftBackgroundNote(session, resolveTurnPrompt(session, engineName, input.prompt, Boolean(resumeRef.id))));

  return {
    ok: true,
    engine: input.engineOverride ?? input.engines.get(engineName)!,
    engineName,
    engineConfig,
    effortLevel,
    model: session.model ?? engineConfig.model,
    ...resumeFields(session, resumeRef),
    resolvedMcp,
    runtimeSource,
    ...turnPrompt,
    // A scheduler run's session has no Todo tools to apply it with.
    boardReminder: resolveBoardReminder(input.config, baseContextOptions.hundredfoldMcpAttached === true && !isCalendarRunSession(session)),
    ...pauseFields(takeTurnPause(session.id, input.prompt, turnPrompt.promptToRun, input.carriedPauseStamp)),
    compaction,
    memory,
    prepareContext: contextPreparer(baseContextOptions, resumeRef, rawCommand, memory),
  };
}

/**
 * The resolved turn with the files of any message an interrupt kept from the engine, less its own: the engine
 * has not read those either. One that is gone is left out and the agent told, since sending it could fail the turn,
 * and every turn after it. Settle clears the held ones with their text, once a turn has put them in front of the engine.
 */
export function withHeldFiles<T extends Pick<TurnPlan, "promptToRun">>(session: Session, attachments: string[], resolved: T): T & Pick<TurnPlan, "heldAttachments" | "heldFilesNotices"> {
  const held = unseenInterruptedAttachments(readUnseenInterrupted(session));
  if (held.length === 0) return resolved;
  const present = held.filter(isReadableFile);
  const gone = held.filter((file) => !present.includes(file)).map(attachmentDisplayName);
  const carried = { ...resolved, heldAttachments: present.filter((file) => !attachments.includes(file)) };
  if (gone.length === 0) return carried;
  const what = `attached to an earlier message and no longer available: ${gone.join(", ")}.`;
  return {
    ...carried,
    promptToRun: [resolved.promptToRun, `[Hundredfold: ${what} Tell the user if you need it.]`].filter(Boolean).join("\n\n"),
    heldFilesNotices: [`Not sent to the agent: ${what} The agent was told.`],
  };
}

function isReadableFile(file: string): boolean {
  try {
    return fs.statSync(path.resolve(expandPath(file))).isFile();
  } catch {
    return false;
  }
}

/**
 * What the turn resumes, or, when the session's Claude account has no conversation of its own and the mirror names
 * another account's thread, that thread, so the runner starts a fresh conversation in its place. (An engine command
 * in that state never gets here: `commandRefusal` declines it.)
 */
function resumeFields(session: Session, resumeRef: EngineSessionRef): Pick<TurnPlan, "resumeSessionId" | "resumeNativeId" | "threadOnAnotherAccount"> {
  return {
    resumeSessionId: resumeRef.id ?? undefined,
    resumeNativeId: resumeRef.id,
    threadOnAnotherAccount: resumeRef.id ? undefined : claudeThreadOnAnotherAccount(session),
  };
}

/**
 * An engine command the turn answers itself instead of sending. Declined, not failed: nothing went wrong.
 * - `/compact` never reaches an engine that cannot compact (sent as text it is just a message the model answers).
 * - Any other engine command is sent as written, so it cannot carry the session's history. Run while the session's
 *   Claude account has no conversation of its own yet (it changed, and the thread is another account's), it would
 *   open an empty conversation that gets filed as this account's, and the next message would carry on there
 *   without the history. The first ordinary message starts this account's conversation with it instead.
 */
function commandRefusal(input: TurnInput, engineName: string, compaction: boolean, resuming: boolean): string | undefined {
  if (compaction) return compactCommandRefusal(engineName, opencodeMode(input.config.engines.opencode), resuming);
  if (resuming || !isRawEngineCommand(engineName, input.prompt) || !claudeThreadOnAnotherAccount(input.session)) return undefined;
  const command = input.prompt.trim().split(/\s+/)[0];
  return `\`${command}\` was not run: this session now signs in to another Claude account than the one its conversation was started on, `
    + "and has no conversation on this account yet. Send a message first: it starts one, given this chat's recent messages, "
    + `and \`${command}\` works after that. Nothing was sent to the model.`;
}

/** None while memory is off, so nothing about the turn changes (FR-046). */
function turnMemory(input: TurnInput, attached: boolean, command: boolean): TurnMemory | undefined {
  return memoryOn(input.config) ? new TurnMemory({ sessionId: input.session.id, config: input.config, attached, command }) : undefined;
}

/** The plan's pause fields: the notice the turn carries and the pause it was made from. */
function pauseFields(pause: ReturnType<typeof takeTurnPause>): Pick<TurnPlan, "pauseNotice" | "pauseStamp"> {
  return { pauseNotice: pause.notice, pauseStamp: pause.stamp };
}

/**
 * An engine-native command (/compact, /clear, …) goes to the engine exactly as
 * written. Anything folded in front of it — an engine-switch transcript, a
 * message an interrupt kept from the engine — turns it into text for the model
 * and the command never runs. Both stay owed: neither is marked delivered, so
 * the next ordinary turn carries them.
 */
function verbatimTurnPrompt(prompt: string): Pick<TurnPlan, "promptToRun" | "syncRequested" | "carriedInterruptedPrompts" | "carriedLeftBackgroundTaskIds"> {
  return { promptToRun: prompt, syncRequested: false, carriedInterruptedPrompts: false, carriedLeftBackgroundTaskIds: [] };
}

/** The per-attempt context builder: system prompt, fingerprint, and the
 *  platform-context refresh a resumed thread is owed when its fingerprint moved. */
function contextPreparer(
  baseContextOptions: BuildContextOptions,
  resumeRef: EngineSessionRef,
  rawCommand: boolean,
  memory: TurnMemory | undefined,
): TurnPlan["prepareContext"] {
  return (modelForAttempt) => {
    // Just ahead of the prompt it speaks for, with nothing awaited between.
    memory?.prompted();
    const contextOptions: BuildContextOptions = { ...baseContextOptions, model: modelForAttempt };
    const snapshot = buildPlatformContextSnapshot(contextOptions);
    const fingerprint = fingerprintPlatformContext(snapshot);
    // An engine-native command (/compact, /clear, …) must reach the engine
    // exactly as written, so it cannot carry a refresh. Record the fingerprint
    // the thread already had rather than this one, so the refresh it did not
    // carry is still owed — and sent — on the next ordinary turn.
    if (rawCommand && resumeRef.id) {
      return { fingerprint: resumeRef.platformContextFingerprint ?? "", refresh: undefined, systemPrompt: buildContext(contextOptions) };
    }
    const refresh = resumeRef.id && resumeRef.platformContextFingerprint !== fingerprint
      ? buildPlatformContextRefresh(snapshot)
      : undefined;
    return { fingerprint, refresh, systemPrompt: buildContext(contextOptions) };
  };
}

/**
 * The prompt this turn actually sends, once the things a turn may owe the engine
 * are folded in: a transcript of a conversation the engine lost, or of what it
 * missed on another engine, and any message an interrupt kept from it. A sync
 * transcript is rebuilt from the message log, which already holds the
 * interrupted messages, so it delivers them on its own and the prefix would
 * only repeat them.
 */
export function resolveTurnPrompt(
  session: Session,
  engineName: string,
  prompt: string,
  resuming: boolean,
): Pick<TurnPlan, "promptToRun" | "syncRequested" | "carriedInterruptedPrompts"> {
  if (!resuming && session.transportMeta?.[LOST_CONVERSATION_META_KEY] === engineName) {
    return { ...resolveLostConversationPrompt(session, prompt), syncRequested: true };
  }
  const { promptToRun, syncRequested } = resolveSyncPrompt(session, engineName, prompt);
  const held = readUnseenInterrupted(session);
  return {
    promptToRun: syncRequested ? promptToRun : withInterruptedPrompts(promptToRun, unseenInterruptedTexts(held)),
    syncRequested,
    carriedInterruptedPrompts: held.length > 0,
  };
}

/** The instant a pending engine-switch transcript should start from, if any. */
function syncSince(session: Session, engineName: string): { sinceMs: number; engineSwitch: boolean; accountSwap?: boolean } | undefined {
  const meta = (session.transportMeta || {}) as Record<string, unknown>;
  const switchTarget = typeof meta.engineSyncTarget === "string" ? meta.engineSyncTarget : null;
  const switchSinceMs = new Date(String(meta.engineSyncSince ?? "")).getTime();
  if (switchTarget === engineName && Number.isFinite(switchSinceMs)) {
    return { sinceMs: switchSinceMs, engineSwitch: true };
  }
  const claudeSinceMs = new Date(String(meta.claudeSyncSince ?? "")).getTime();
  if (engineName === "claude" && Number.isFinite(claudeSinceMs)) {
    return { sinceMs: claudeSinceMs, engineSwitch: false, ...(meta.claudeSyncAccount === true ? { accountSwap: true } : {}) };
  }
  return undefined;
}

/** Whether the next turn on `engineName` already carries a catch-up of its own: a pasted transcript or a history pointer. */
export function owesCatchUp(session: Session, engineName: string): boolean {
  return syncSince(session, engineName) !== undefined;
}

/**
 * A session that switched engines mid-conversation resumes on the new engine
 * with no memory of what came before, so the prompt carries a transcript of the
 * turns since the switch. The markers driving this are cleared by the terminal
 * write once a synced turn settles cleanly.
 */
export function resolveSyncPrompt(
  session: Session,
  engineName: string,
  prompt: string,
): { promptToRun: string; syncRequested: boolean } {
  const sync = syncSince(session, engineName);
  if (!sync) return { promptToRun: prompt, syncRequested: false };
  // A deliberate switch (`switchSessionTarget`) points at the history instead of pasting it.
  if (sync.engineSwitch && session.transportMeta?.[SYNC_MODE_META_KEY] === "pointer") {
    return { promptToRun: historyPointerPrompt(session, prompt), syncRequested: true };
  }

  const recentMessages = getMessages(session.id).filter((message) => message.timestamp >= sync.sinceMs);
  const intro = sync.engineSwitch ? ENGINE_SWITCH_INTRO : sync.accountSwap ? ACCOUNT_SWAP_INTRO : ENGINE_SWAP_INTRO;

  return { promptToRun: syncTranscriptPrompt({ sessionId: session.id, recentMessages, prompt, intro }), syncRequested: true };
}

/**
 * The prompt for a turn whose engine no longer has the conversation this
 * session was running, sent to a fresh one with no memory of the session. It
 * carries the session's recent messages, then any message an interrupt kept
 * from the lost conversation, then the current message.
 *
 * The transcript leaves out this turn's own message and anything queued behind
 * it, which gets its own turn: the messages the session's open queue items
 * carry, known by id where the queue links them, else by their text appearing
 * in a queued prompt (which frames another session's message around it).
 * Tool-call rows and live partial blocks are left out; messages from other
 * sessions are kept, in full, since an agent's briefs and verdicts arrive that
 * way.
 */
export function resolveLostConversationPrompt(
  session: Session,
  prompt: string,
): Pick<TurnPlan, "promptToRun" | "carriedInterruptedPrompts"> {
  const held = readUnseenInterrupted(session);
  const unseen = unseenInterruptedTexts(held);
  const open = openTurnMessages(session.id);
  const pending = { messageIds: open.messageIds, prompts: [prompt, ...open.prompts] };
  const lines = transcriptLines(getMessages(session.id).filter((message) => !isOpenTurnMessage(message, pending)), unseen);
  const carriedInterruptedPrompts = held.length > 0;
  if (lines.length === 0) return { promptToRun: withInterruptedPrompts(prompt, unseen), carriedInterruptedPrompts };
  const intro = LOST_CONVERSATION_INTRO;
  const current = unseen.length > 0 ? withInterruptedPrompts(prompt, unseen) : prompt.trim() ? `CURRENT MESSAGE:\n${prompt}` : "";
  return { promptToRun: [intro, lines.join("\n\n"), current].filter(Boolean).join("\n\n"), carriedInterruptedPrompts };
}

type LoggedMessage = ReturnType<typeof getMessages>[number];

/** Whether a logged message is one an open turn (this one, or one queued) will answer. */
function isOpenTurnMessage(message: LoggedMessage, open: { messageIds: Set<string>; prompts: string[] }): boolean {
  if (open.messageIds.has(message.id)) return true;
  if (open.prompts.includes(message.content)) return true;
  if (message.role !== "notification") return false;
  const text = engineText(message);
  return open.prompts.some((prompt) => prompt === text || `\n${prompt}\n`.includes(`\n${text}\n`));
}

/** The newest transcript lines, oldest first, within budget. */
function transcriptLines(messages: LoggedMessage[], unseen: string[]): string[] {
  const lines: string[] = [];
  let bytes = 0;
  for (let i = messages.length - 1; i >= 0 && lines.length < SYNC_TRANSCRIPT_MESSAGES; i--) {
    const line = transcriptLine(messages[i]!, unseen);
    if (!line) continue;
    const size = Buffer.byteLength(line) + 2;
    if (bytes + size > TRANSCRIPT_MAX_BYTES) break;
    bytes += size;
    lines.unshift(line);
  }
  return lines;
}

/** One message as a transcript line, or nothing for a row the transcript leaves out. */
function transcriptLine(message: LoggedMessage, unseen: string[]): string | undefined {
  if (message.partial || message.toolCall) return undefined;
  if (message.role === "notification" && message.meta?.["kind"] === LOST_CONVERSATION_NOTICE_KIND) return undefined;
  const label = message.role === "notification" ? notificationLabel(message) : TRANSCRIPT_LABELS.get(message.role);
  const text = engineText(message);
  // A held interrupted prompt is asked for after the transcript instead.
  if (!label || (message.role === "user" && unseen.includes(text))) return undefined;
  return `${label}: ${clipToBytes(text, TRANSCRIPT_MESSAGE_MAX_BYTES)}`;
}

const TRANSCRIPT_LABELS = new Map([
  ["user", "USER"],
  ["assistant", "ASSISTANT"],
]);

function notificationLabel(message: LoggedMessage): string {
  return isRelayedMessage(message) ? relayLabel(message) : "NOTICE";
}

/** Strip the sync markers a settled synced turn consumed; `keepLostConversation` leaves a lost conversation's owed. */
export function withSyncMarkersCleared(meta: unknown, opts: { keepLostConversation?: boolean } = {}): Record<string, unknown> {
  const base = meta && typeof meta === "object" && !Array.isArray(meta) ? { ...(meta as Record<string, unknown>) } : {};
  return withoutCatchUpMarkers(base, opts);
}
