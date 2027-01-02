import { execFile } from "node:child_process";
import fs from "node:fs";
import * as pty from "node-pty";
import type { BackgroundedWork, BoundaryInterruptibleEngine, CompactionStats, InterruptibleEngine, EngineRunOpts, EngineResult, EngineRateLimitInfo, ForegroundWork, SoftInterruptibleEngine, SoftInterruptOutcome, SteerableEngine, SteerOptions, SteerOutcome, StreamDelta, ToolBoundaryOutcome, TurnProgress } from "../shared/types.js";
import { logger } from "../shared/logger.js";
import { ENGINE_SWITCHED_REASON, type LostBackgroundCause } from "../shared/engine-switch.js";
import { HUNDREDFOLD_HOME, CLAUDE_SETTINGS_DIR } from "../shared/paths.js";
import { cleanupSessionSettings } from "../shared/claude-settings.js";
import { assertClaudeProfileDirExists, claudeResetSource, ensureClaudeProfileTrust, isConfinedClaudeSession, writeClaudeSessionSettings } from "./claude-profile-launch.js";
import type { ClaudeProfile } from "../shared/claude-profile.js";
import { runAccountOf } from "../sessions/run-account.js";
import { claudeAutoCompactWindow } from "../shared/claude-auto-compact.js";
import { resolveBin } from "../shared/resolve-bin.js";
import { buildEngineChildEnv } from "../shared/child-env.js";
import { departmentSessionEnv, isScopedSession } from "../gateway/department-scope/session-env.js";
import { PtyLifecycleManager, ptyHostKey, isProcessExitInterruption, processExitInterruption, type PtyExit, type PtyHandle } from "./pty-lifecycle.js";
import { backgroundHeldSessionId, backgroundSessionMayHoldPrompt, conversationOnAnotherAccountFailure, processStartFailure } from "../shared/process-start.js";
import { argumentLimitApplies, assertArgumentsFit } from "./argv-limit.js";
import { PtyStreamManager, createPtyHandle, setCapped } from "./pty-stream.js";
import type { PtyControlEvent, PtyViewEngine, PtyIdleSpawnOpts, PtySnapshotSubscription } from "./pty-view-engine.js";
import type { HookRegistry, HookPayload } from "../gateway/hook-registry.js";
import { BetweenTurns, type SpendLedger, type SpendSource } from "./claude-between-turns.js";
import { applyTurnCost, betweenTurnsCost, holdsCompaction, transcriptLineTimestampMs } from "./claude-turn-cost.js";
import { readRemoteTurnTranscripts, readTurnTranscripts, writtenSince, type TurnTranscripts, type TurnTranscriptsRead } from "./claude-turn-transcripts.js";
import { ProgressNotes } from "./claude-progress-notes.js";
import { SsePtyProxy, MAIN_AGENT_SENTINEL, type SseDataEvent, type UpstreamActivityInfo } from "./sse-pty-proxy.js";
import { BackgroundTaskStore, launchedBackgroundTask, launchedSubagentId } from "./background-tasks.js";
import { finishedTaskNotificationIds } from "./task-notifications.js";
import {
  BACKGROUND_ACK_MS, BACKGROUND_KEY, BACKGROUND_RETRY_MS, INTERRUPT_KEY, INTERRUPT_SETTLE_MS, SOFT_INTERRUPT_POLL_MS,
  ForegroundCalls, backgroundedByPostToolUse, composerClearKeys, viewportShowsQueued, viewportShowsTurnRunning,
} from "./claude-soft-interrupt.js";
import type { BackgroundTaskWait, BackgroundTasksReport, BackgroundTasksSource } from "../shared/session-waits.js";
import { isCompactCommand, isNativeClaudeCommand, neutralizeForPaste } from "../shared/skill-commands.js";
import { comparablePrompt, plainPrompt, withoutControls } from "../shared/plain-prompt.js";
import { buildPromptWithPlatformContext } from "./platform-context.js";
import { findSessionTranscript } from "./claude-transcript-path.js";
import { extractActivityReceiptId } from "../shared/activity-receipts.js";
import { toolEndParts, toolStartParts } from "../shared/tool-detail.js";
import { extractToolImages } from "../shared/tool-images.js";
import { claudeResetsAtSeconds, type ClaudeResetSource } from "../shared/engine-reset-times.js";
import { cleanupMcpConfigFile, writeMcpConfigFile } from "../mcp/resolver.js";
import { findBuiltinMcp } from "../mcp/builtin-name.js";
import { parsePermissionPrompt, chooseApproval, keystrokesToSelect } from "./claude-permission-prompt.js";
import { USER_MESSAGE_INTERRUPTION_REASON, USER_STOP_INTERRUPTION_REASON } from "../sessions/interruption-reasons.js";
import { assertRemoteTarget, isRemoteTarget, resolveRemoteClaudeConfigDir, sshDestination } from "../shared/remote-target.js";
import { deliverRemoteAttachments } from "./remote-scoped-attachments.js";
import type { RemoteTarget, ResolvedMcpConfig, SessionRemoteTarget } from "../shared/types.js";
import type { RemoteExecutionConfig } from "../shared/config-types.js";
import {
  buildSshSpawnArgs,
  remoteSessionBinDir,
  cachedRemoteFacts,
  ensureRemoteReady,
  gatherFacts,
  remoteNodeDir,
  remoteSessionHome,
  prepareRemoteSession,
  requireRemoteEngineBin,
  type RemoteFacts,
  type RemoteClaudeStaging,
} from "./remote-stage.js";
import { RemoteProfileNotReadyError } from "../shared/remote-profile-error.js";
import { CallsInMessage } from "./claude-calls-in-message.js";
import { employeeSessionEnv } from "../sessions/employee-env.js";
import { sessionIdentityEnv } from "../sessions/identity-env.js";
import { assertClaudeSignedIn } from "./claude-sign-in.js";
import { CLAUDE_ALTERNATE_AUTH_ENV } from "../shared/claude-cli-control.js";
import { ClaudeSignedOutError } from "../shared/login-refusal.js";
import { applyHeldClaudeEnv, assertHeldClaudeTurn, ensureHeldFolderTrust, heldRequestCheck } from "./claude-held.js";
import { beginHandover, currentProcessToken, endHandover, TOOLS_NOT_ATTACHED } from "../sessions/held/handover.js";
import { isHeldSession } from "../sessions/held/held-sessions.js";
import { firstRequestHasTools } from "../sessions/held/claude-check.js";
import { announcesTools } from "../mcp/held-handover.js";
import { heldEvents } from "../sessions/held/events.js";
import type { HeldViolation } from "../sessions/held/failure.js";
import type { HeldTurn } from "../sessions/held/turn.js";
import { sessionLaunch } from "../work-grants/session-launch.js";

export type { PtyControlEvent } from "./pty-view-engine.js";

/**
 * Claude Code's own ways to spawn an agent no one else can see: the subagent
 * tool (named `Task` until 2.1.x lists it as `Agent`; the flag takes either) and
 * `Workflow`. Disallowing them is what `engines.claude.disableSubagents` does.
 * An env var alone does not: `CLAUDE_CODE_DISABLE_WORKFLOWS` covers `Workflow`
 * only, and `CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS` drops the built-in agent
 * definitions but leaves the tool (verified on 2.1.346).
 */
export const CLAUDE_SUBAGENT_TOOLS = ["Agent", "Task", "Workflow"] as const;

/** The tools every Hundredfold Claude session runs without, for `--disallowedTools`. */
export function claudeDisallowedTools(disableSubagents: boolean): string[] {
  return ["AskUserQuestion", "ExitPlanMode", ...(disableSubagents ? CLAUDE_SUBAGENT_TOOLS : [])];
}

interface InteractiveArgsOpts {
  prompt: string;
  settingsPath: string;
  resumeSessionId?: string;
  model?: string;
  effortLevel?: string;
  mcpConfigPath?: string;
  cliFlags?: string[];
  attachments?: string[];
  /** `engines.claude.disableSubagents`. Absent means on. */
  disableSubagents?: boolean;
  /** Gateway system prompt (persona/org context) + main-agent sentinel, passed via
   *  the CLI `--append-system-prompt` flag. The settings-file `appendSystemPrompt`
   *  KEY is ignored by claude CLI ≥2.1.x, so this flag is the only path that
   *  actually lands it in the request `system` (and thus lets the SSE proxy tee). */
  appendSystemPrompt?: string;
  /** The quick preset: no tools, and `appendSystemPrompt` replaces Claude Code's own prompt instead of adding to it. */
  quick?: boolean;
}

/** The flags that decide what a session has to work with. The quick preset has nothing: `--tools ""` drops the built-in
 *  tools, `--strict-mcp-config` with no `--mcp-config` every MCP server, and `--no-chrome` the browser ones. The project's
 *  instructions are not loaded either; user settings stay, since signing in can depend on them. */
function toolFlags(quick: boolean | undefined): string[] {
  return quick ? ["--no-chrome", "--tools", "", "--strict-mcp-config", "--disable-slash-commands", "--setting-sources", "user"] : ["--chrome"];
}

/** The login a process started with these options runs on: what the Claude it spends between turns is recorded under. */
function launchAccount(opts: Parameters<typeof runAccountOf>[1]): string | undefined {
  return runAccountOf("claude", opts).account;
}

/** The profile a local PTY runs as, in the form `spawnParams` records it. */
function profileKeyOf(profile: ClaudeProfile | undefined): string | null {
  return profile?.key ?? null;
}

/** The profile a launch runs as, in the form `spawnParams` records it: a local
 *  profile's key, or for a remote launch the profile directory it runs under on
 *  its host (empty: the remote user's default). That is the directory the spawn
 *  resolves, the target's own or else the instance-wide `remote.claudeConfigDir`,
 *  so it varies when a session is moved onto a remote account and back, and when
 *  the instance-wide setting changes under a session that inherits it. */
function launchProfileKey(
  opts: { claudeProfile?: ClaudeProfile; remoteHost?: string; remoteClaudeConfigDir?: string },
  remote: RemoteExecutionConfig | undefined,
): string | null {
  return isRemoteTarget(opts) ? `remote:${resolveRemoteClaudeConfigDir(opts, remote) ?? ""}` : profileKeyOf(opts.claudeProfile);
}

/** Whether a warm PTY runs as a different Claude profile than the launch asks for now.
 *  A PTY with no recorded profile (spawned before this was recorded) is never judged. */
function warmProfileChanged(prev: { profileKey?: string | null } | undefined, wanted: string | null): boolean {
  return prev?.profileKey !== undefined && prev.profileKey !== wanted;
}

/** Whether a launch is given the gateway's own MCP server, the company toolset. */
function hasCompanyTools(opts: { resolvedMcp?: ResolvedMcpConfig }): boolean {
  return Boolean(findBuiltinMcp(opts.resolvedMcp?.mcpServers));
}

/** The input-context size (input + cache-read + cache-creation tokens) of this
 *  turn's last request — how full the window is — from transcript entries at or
 *  after `afterMs`. Undefined when the transcript has none of this turn's yet:
 *  the newest entry would then be an EARLIER turn's, and the meter the turn
 *  streamed live is the better reading. */
function lastTurnContextTokens(content: string, afterMs: number): number | undefined {
  let last: number | undefined;
  for (const line of content.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    let msg: any;
    try { msg = JSON.parse(t); } catch { continue; }
    if (msg.type !== "assistant") continue;
    const at = transcriptLineTimestampMs(msg);
    if (at === undefined || at < afterMs) continue;
    const u = msg?.message?.usage;
    if (!u) continue;
    last = Number(u.input_tokens ?? 0) + Number(u.cache_read_input_tokens ?? 0) + Number(u.cache_creation_input_tokens ?? 0);
  }
  return last && last > 0 ? last : undefined;
}

/**
 * The context size either side of a `/compact`, from the `compact_boundary`
 * entry Claude Code writes when one finishes: `{type:"system",
 * subtype:"compact_boundary", compactMetadata:{trigger, preTokens, postTokens}}`
 * (seen from 2.1.261 on). The newest manual one at or after `afterMs` — an
 * earlier boundary, or an auto-compaction, is not the one asked for. Empty when
 * the transcript has none (or is on another host): the compaction still happened,
 * PostCompact said so, there are just no numbers to show. Exported for tests.
 */
export function compactionStatsFromTranscript(transcriptPath: string, afterMs: number): CompactionStats {
  let content: string;
  try { content = fs.readFileSync(transcriptPath, "utf-8"); } catch { return {}; }
  let stats: CompactionStats = {};
  for (const line of content.split("\n")) {
    if (!line.includes("compact_boundary")) continue;
    let msg: any;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg?.type !== "system" || msg.subtype !== "compact_boundary") continue;
    const meta = msg.compactMetadata;
    if (!meta || meta.trigger === "auto") continue;
    const at = transcriptLineTimestampMs(msg);
    if (at !== undefined && at < afterMs) continue;
    const count = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n > 0 ? n : undefined);
    stats = {};
    const pre = count(meta.preTokens);
    const post = count(meta.postTokens);
    if (pre !== undefined) stats.preTokens = pre;
    if (post !== undefined) stats.postTokens = post;
  }
  return stats;
}

/** How long to wait for the `compact_boundary` after PostCompact has fired. */
const COMPACT_BOUNDARY_WAIT_MS = 2_000;
const COMPACT_BOUNDARY_POLL_MS = 100;

/** How long `claude stop` gets to release a background session. */
const BACKGROUND_STOP_TIMEOUT_MS = 30_000;
/** How much of a dying process's output a start failure keeps. Claude Code's
 *  refusal to resume a background session can run past the default: a title, a
 *  sentence on what became of the prompt, then the instructions. */
const START_FAILURE_TAIL_CHARS = 1_000;

/**
 * The sizes of a compaction PostCompact has just confirmed. Claude Code fires
 * the hook BEFORE it appends the `compact_boundary` to the transcript (25 ms
 * apart on 2.1.284, live through the gateway), so a single read at settle time
 * finds nothing. Poll briefly; a transcript that cannot be read at all (on
 * another host) is not waited on. Exported for tests.
 */
export async function awaitCompactionStats(
  transcriptPath: string,
  afterMs: number,
  waitMs = COMPACT_BOUNDARY_WAIT_MS,
): Promise<CompactionStats> {
  if (!fs.existsSync(transcriptPath)) return {};
  let stats: CompactionStats = {};
  await pollUntil(() => {
    stats = compactionStatsFromTranscript(transcriptPath, afterMs);
    return stats.preTokens !== undefined || stats.postTokens !== undefined;
  }, waitMs, COMPACT_BOUNDARY_POLL_MS);
  return stats;
}

/** How long to wait for a turn's answer to reach the transcript after its Stop. */
const TURN_ANSWER_WAIT_MS = 2_000;
const TURN_ANSWER_POLL_MS = 50;
/** How much of the transcript's end is read for the answer. Only the end can
 *  hold it, and a transcript runs to tens of megabytes. */
const TURN_ANSWER_TAIL_BYTES = 256 * 1024;

/** Check `done` until it says so or `waitMs` has passed. */
async function pollUntil(done: () => boolean, waitMs: number, pollMs: number): Promise<void> {
  const deadline = Date.now() + waitMs;
  while (!done() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

/** The last `bytes` of a file, or undefined when it cannot be read. The first
 *  line may be cut; a JSONL reader skips it. */
function readTail(filePath: string, bytes: number): string | undefined {
  let fd: number | undefined;
  try {
    fd = fs.openSync(filePath, "r");
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    return buf.toString("utf-8");
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* already gone */ }
  }
}

/** Whether the end of the transcript holds the answer the Stop hook reported,
 *  written at or after `afterMs`; undefined when it cannot be read. Exported
 *  for tests. */
export function transcriptHasTurnAnswer(transcriptPath: string, afterMs: number, answer: string): boolean | undefined {
  const tail = readTail(transcriptPath, TURN_ANSWER_TAIL_BYTES);
  if (tail === undefined) return undefined;
  const written = lastAssistantText(tail, afterMs);
  return written !== undefined && promptFingerprint(sanitizeAssistantText(written)) === promptFingerprint(answer);
}

/**
 * Wait for the turn's answer to be on disk before the transcript is read for
 * its cost. Claude Code fires Stop before it has flushed the turn's last
 * assistant entries, so a single read at settle time can miss the whole of a
 * short turn — typically one answering a notification — and its cost comes out
 * empty. Bounded. Between checks only the file's size is looked at; its end is
 * re-read only when it has grown. A transcript that cannot be read (on another
 * host, or not ours to read) is not waited on.
 */
async function awaitTurnAnswerInTranscript(transcriptPath: string, afterMs: number, answer: string): Promise<void> {
  let checkedSize = -1;
  await pollUntil(() => {
    let size: number;
    try { size = fs.statSync(transcriptPath).size; } catch { return true; }
    if (size === checkedSize) return false;
    checkedSize = size;
    return transcriptHasTurnAnswer(transcriptPath, afterMs, answer) !== false;
  }, TURN_ANSWER_WAIT_MS, TURN_ANSWER_POLL_MS);
}

/** Whether a transcript holds the end of the turn's answer, written at or after
 *  `afterMs`. Any entry will do, not only the last: a background re-run may have
 *  written since. An answer of several text blocks is one entry per block, and
 *  entries are written in order, so its last block is enough. */
function holdsTurnAnswer(content: string, afterMs: number, answer: string): boolean {
  const wanted = promptFingerprint(answer);
  return content.split("\n").some((line) => {
    const text = promptFingerprint(sanitizeAssistantText(lastAssistantText(line, afterMs) ?? ""));
    return text !== "" && wanted.endsWith(text);
  });
}

/** The conversation a transcript is of. Its file keeps the name when it moves to another account. */
function conversationOf(transcriptPath: string): string {
  return transcriptPath.slice(transcriptPath.lastIndexOf("/") + 1).replace(/\.jsonl$/, "");
}

/** Where this turn's transcript entries start. Entries before it belong to a
 *  background re-invocation the prompt waited behind or was queued behind. */
function turnTranscriptStart(promptWrittenAt: number, resolver: TurnResolver): number {
  return Math.max(promptWrittenAt, resolver.backgroundRerunEndedAt ?? 0);
}

export { findTranscriptForSession } from "./claude-transcript-path.js";

/** Last assistant text block from a Claude transcript — the turn's final
 *  message. Used to recover result text when the Stop hook (which normally
 *  carries last_assistant_message) was lost (gateway restart deleting
 *  gateway.json mid-turn, PTY crash, or SSE drop), so the parent-session
 *  callback shows real output instead of "(no output)". Exported for tests. */
export function lastAssistantTextFromTranscript(transcriptPath: string, afterMs?: number): string | undefined {
  let raw: string;
  try { raw = fs.readFileSync(transcriptPath, "utf-8"); } catch { return undefined; }
  return lastAssistantText(raw, afterMs);
}

/** Last assistant text block in transcript JSONL, at or after `afterMs` when given. */
function lastAssistantText(raw: string, afterMs?: number): string | undefined {
  let last: string | undefined;
  for (const line of raw.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    let msg: any;
    try { msg = JSON.parse(t); } catch { continue; }
    if (msg.type !== "assistant") continue;
    if (afterMs !== undefined) {
      const ts = transcriptLineTimestampMs(msg);
      if (ts === undefined || ts < afterMs) continue;
    }
    const content = msg?.message?.content;
    if (!Array.isArray(content)) continue;
    const text = content.filter((b: any) => b?.type === "text").map((b: any) => String(b.text ?? "")).join("");
    if (text.trim()) last = text;
  }
  return last;
}

/** Whitespace-collapsed, backtick-free, as it was written before it was made plain: what survives the paste's
 *  image-path quoting (neutralizeImagePathsForPaste), plainPrompt and the TUI's line handling. */
function promptFingerprint(text: string): string {
  return comparablePrompt(text).replace(/`/g, "").replace(/\s+/g, " ").trim();
}

/**
 * promptFingerprint of a message as Claude Code records it. A message of four
 * or more lines sent while a turn runs is recorded wrapped in
 * `<pasted_content id="…">` tags, in its UserPromptSubmit and its transcript
 * entries alike (verified on 2.1.325), with the id differing from message to
 * message; shorter ones, and long single lines, are recorded as sent.
 */
function steerFingerprint(text: string): string {
  return promptFingerprint(text.replace(/<\/?pasted_content id="[^"]*">/g, " "));
}

/** Whether `prompt` reached the transcript as a user prompt at or after
 *  `sinceMs`. Other user entries — a background re-run's `<task-notification>`,
 *  an interrupt marker — do not count. Scans from the end, where anything this
 *  recent is, and stops at the first entry older than `sinceMs`. Unreadable
 *  counts as no. */
export function transcriptHasPromptSince(transcriptPath: string, sinceMs: number, prompt: string): boolean {
  const needle = promptFingerprint(prompt).slice(0, 200);
  if (!needle) return false;
  let raw: string;
  try { raw = fs.readFileSync(transcriptPath, "utf-8"); } catch { return false; }
  const lines = raw.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const t = lines[i].trim();
    if (!t) continue;
    let msg: any;
    try { msg = JSON.parse(t); } catch { continue; }
    const ts = transcriptLineTimestampMs(msg);
    if (ts !== undefined && ts < sinceMs) return false;
    if (msg.type !== "user" || ts === undefined) continue;
    const content = msg?.message?.content;
    const text = typeof content === "string"
      ? content
      : Array.isArray(content) ? content.filter((b: any) => b?.type === "text").map((b: any) => String(b.text ?? "")).join("\n") : "";
    if (promptFingerprint(text).includes(needle)) return true;
  }
  return false;
}

/**
 * Fingerprints of the prompts Claude Code took into a running turn at a tool
 * boundary, read from newly appended transcript lines.
 *
 * A message sent while a turn runs is queued (`queue-operation` `enqueue`). At
 * the turn's next tool boundary it is folded into that turn: the transcript
 * gets a `queued_command` attachment carrying the prompt, and the model reads
 * it with the tool's result (verified on 2.1.325). A message the turn finishes
 * without folding is not an attachment: it is dequeued after the turn's Stop
 * and runs as a turn of its own, as an ordinary user entry. Hooks cannot tell
 * the two apart: the queued message's UserPromptSubmit fires when it is sent
 * either way. Exported for tests.
 */
export function queuedPromptsTakenIn(appended: string): string[] {
  const taken: string[] = [];
  for (const line of appended.split("\n")) {
    if (!line.includes('"queued_command"')) continue;
    let msg: any;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg?.type !== "attachment" || msg?.attachment?.type !== "queued_command") continue;
    const prompt = msg.attachment.prompt;
    if (typeof prompt === "string") taken.push(steerFingerprint(prompt));
  }
  return taken;
}

/** The part of a file written since `offset`, cut after its last newline so a line still being written is
 *  read whole next time; `next` is where the following read starts. Unreadable: nothing new. */
function readAppendedLines(filePath: string, offset: number): { text: string; next: number } {
  let fd: number | undefined;
  try {
    fd = fs.openSync(filePath, "r");
    const size = fs.fstatSync(fd).size;
    if (size <= offset) return { text: "", next: Math.min(offset, size) };
    const buf = Buffer.alloc(size - offset);
    fs.readSync(fd, buf, 0, buf.length, offset);
    const end = buf.lastIndexOf(0x0a);
    if (end < 0) return { text: "", next: offset };
    return { text: buf.subarray(0, end + 1).toString("utf-8"), next: offset + end + 1 };
  } catch {
    return { text: "", next: offset };
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* already gone */ }
  }
}

export function stripReasoningBlocks(text: string): string {
  return text
    .replace(/<\s*(thinking|reasoning|thought)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, "")
    .replace(/```(?:thinking|reasoning|thought)\b[\s\S]*?```/gi, "")
    .trim();
}

/** The Claude engine emits `<suggestion>…</suggestion>` — a model-generated *suggested
 *  next user turn*. Hundredfold has no producer or consumer for the tag, so it lands in stored
 *  transcripts as `role: "assistant"` content, where another agent reading the session
 *  cannot tell it from an operator instruction. See issue #102.
 *
 *  STRIP, never drop the whole message: the observed shape is most often a suggestion
 *  fused to the FRONT of a genuine reply with no separator, so dropping would trade an
 *  information leak for silent data loss. Callers drop only when nothing but whitespace
 *  survives (the standalone shape). Kept separate from stripReasoningBlocks so private
 *  reasoning and suggested user turns stay independently testable. */
export function stripSuggestionBlocks(text: string): string {
  return text
    // Complete block, anywhere in the message.
    .replace(/<\s*suggestion\b[^>]*>[\s\S]*?<\s*\/\s*suggestion\s*>/gi, "")
    // Opened and never closed (message ends inside the block) — fail closed: everything
    // from the opening tag on is suggestion text, so strip to end of string.
    .replace(/<\s*suggestion\b[^>]*>[\s\S]*$/i, "")
    // Message ends part-way THROUGH the opening tag (`…<sugges`). Nothing genuine can
    // follow it, and leaving the fragment would leak a half-rendered tag — drop it.
    .replace(/<\s*s(?:u(?:g(?:g(?:e(?:s(?:t(?:i(?:o(?:n)?)?)?)?)?)?)?)?)?$/i, "")
    .trim();
}

/** Every path that stores or relays engine assistant text runs this. The two strippers
 *  stay separate above; composing them in one place means no call site can accidentally
 *  apply only one of them. */
export function sanitizeAssistantText(text: string): string {
  return stripSuggestionBlocks(stripReasoningBlocks(text));
}

/**
 * Map a StopFailure payload to an EngineRateLimitInfo in the shape ClaudeEngine
 * produces from `rate_limit_event` JSON, so detectRateLimit() and manager.ts's
 * wait-retry machinery work unchanged. The payload never names the reset, so a rate-limit failure asks the
 * usage source of the account that hit it (FR-071, FR-072); undefined source is the default account.
 */
export async function rateLimitFromStopFailure(payload: HookPayload | undefined, source?: ClaudeResetSource): Promise<EngineRateLimitInfo | null> {
  if (!payload || payload.hook_event_name !== "StopFailure") return null;
  if (payload.error !== "rate_limit") return null;
  const resetsAt = await claudeResetsAtSeconds(Date.now(), source);
  return { status: "rejected", rateLimitType: "interactive_detected", ...(resetsAt === undefined ? {} : { resetsAt }) };
}

/**
 * The prompt is user text, and the claude CLI's parser reads a leading dash as a
 * flag (`error: unknown option '- '`), killing the PTY before the turn starts. So
 * the prompt trails everything behind `--`. That is also the only placement that
 * works: put it earlier and the variadic `--mcp-config` swallows it; put `--`
 * earlier and the flags after it become positionals.
 */
export function buildInteractiveArgs(o: InteractiveArgsOpts): string[] {
  const args: string[] = [];
  if (o.resumeSessionId) args.push("--resume", o.resumeSessionId);

  let prompt = o.prompt;
  if (o.attachments?.length) {
    prompt += buildAttachmentSuffix(o.attachments);
  }

  args.push(...toolFlags(o.quick));
  if (o.effortLevel && o.effortLevel !== "default") args.push("--effort", o.effortLevel);
  if (o.model) args.push("--model", o.model);
  args.push("--dangerously-skip-permissions");
  args.push("--disallowedTools", ...claudeDisallowedTools(o.disableSubagents ?? true));
  args.push("--settings", o.settingsPath);
  if (o.appendSystemPrompt) args.push(o.quick ? "--system-prompt" : "--append-system-prompt", o.appendSystemPrompt);
  if (o.cliFlags?.length) args.push(...o.cliFlags);
  if (o.mcpConfigPath) args.push("--mcp-config", o.mcpConfigPath);
  args.push("--", prompt);
  return args;
}

/**
 * The message a turn hands Claude Code, in argv or pasted. On a fresh session the system
 * prompt is NOT folded in front of it, as buildPromptWithPlatformContext does
 * for engines that have no system-prompt flag: here it already travels in
 * `--append-system-prompt`. Folding it in as well sent the whole context twice
 * on every session's first turn, and put up to the full context budget into
 * the same argument as the message, against the exec's per-argument limit
 * (argv-limit.ts). A resumed session still gets its platform-context refresh.
 *
 * Every turn's message is made here, so this is where everything but the operator's
 * own words becomes plain text (shared/plain-prompt.ts).
 */
export function spawnPrompt(opts: Pick<EngineRunOpts, "prompt" | "typedText" | "resumeSessionId" | "platformContextRefresh">): string {
  return plainPrompt(
    buildPromptWithPlatformContext({ prompt: opts.prompt, resumeSessionId: opts.resumeSessionId, platformContextRefresh: opts.platformContextRefresh }),
    opts.typedText,
  );
}

/** A signal aborted once `turn` is settled (stopped, killed or refused): what ends work still being done for it. */
function stoppedSignal(turn: Pick<ActiveTurn, "resolver"> | undefined): AbortSignal {
  const stopped = new AbortController();
  if (turn?.resolver.isSettled) stopped.abort();
  else void turn?.resolver.promise.then(() => stopped.abort());
  return stopped.signal;
}

/** A turn on this host, not a held one, whose message waits for the gateway's server to hand its tools over: they are all it has. */
function waitsForTools(opts: EngineRunOpts): boolean {
  return !opts.held && !isRemoteTarget(opts) && announcesTools(opts.resolvedMcp);
}

/** What an argument of {@link buildInteractiveArgs}'s output is, for an error
 *  that names the one that was too long. */
export function describeInteractiveArgument(args: readonly string[], index: number): string {
  if (index === args.length - 1 && args[index - 1] === "--") return "the message (with its attachment list)";
  if (args[index - 1] === "--append-system-prompt" || args[index - 1] === "--system-prompt") return "the system prompt";
  return `command-line argument ${index + 1}`;
}

/**
 * The hook that ends a tool call. A call that succeeds fires PostToolUse; one that fails (a Bash that
 * exits non-zero, a Read of a missing file) fires PostToolUseFailure and no PostToolUse (verified on
 * Claude Code 2.1.330). The failure hook is registered only for a build that knows the event (see
 * claude-hook-support.ts), so on an older one only PostToolUse ever arrives.
 */
export function endsToolCall(event: unknown): boolean {
  return event === "PostToolUse" || event === "PostToolUseFailure";
}

/** Where a turn stands between two calls: one call ended, or every call of the model's message did (PostToolBatch). */
function atCallBoundary(event: unknown): boolean {
  return endsToolCall(event) || event === "PostToolBatch";
}

/**
 * Translate one tool hook into StreamDeltas.
 *  - PostToolUse → `tool_result` (the completion marker; the SSE stream has none).
 *  - PreToolUse  → `tool_use`. On a local session the SSE proxy has usually
 *    reported the same call already and the turn drops the repeat by tool id;
 *    the hook is the only report of a call made inside a sub-agent (whose
 *    stream the proxy does not tee) or on a session with no proxy at all (a
 *    remote one, or one whose proxy failed to bind). A sub-agent's hooks carry
 *    `agent_id`, which marks the call as a sidechain.
 */
export function claudeHookToDeltas(h: Record<string, unknown>): StreamDelta[] {
  if (h.hook_event_name === "PreToolUse") return claudePreToolUseToDeltas(h);
  if (!endsToolCall(h.hook_event_name)) return [];
  const failed = h.hook_event_name === "PostToolUseFailure";
  const toolName = typeof h.tool_name === "string" ? h.tool_name : undefined;
  const response = h.tool_response;
  const responseRecord = response && typeof response === "object" && !Array.isArray(response)
    ? response as Record<string, unknown>
    : undefined;
  const responseText = Array.isArray(responseRecord?.content)
    ? (responseRecord.content as unknown[])
        .find((entry) => entry && typeof entry === "object" && (entry as Record<string, unknown>).type === "text")
    : undefined;
  const receiptSource = responseText && typeof responseText === "object"
    ? (responseText as Record<string, unknown>).text
    : response;
  const isError = failed || h.is_error === true || responseRecord?.isError === true || responseRecord?.is_error === true;
  const activityReceiptId = extractActivityReceiptId(receiptSource, { isError });
  const toolId = typeof h.tool_use_id === "string" && h.tool_use_id ? h.tool_use_id : undefined;
  // A background Agent/Task launch answers with its sub-agent's id; persisting it on the
  // tool row is what lets the chat's Agent card open that sub-agent's transcript later —
  // the rows the waiting-on popup showed before the sub-agent ended. That popup is fed by
  // `launchedBackgroundTask`, which drops a launch carrying `agent_id`: a sub-agent's own
  // background work is its own, not the session's, and was never a row to restore.
  const agentId = (toolName === "Agent" || toolName === "Task") && typeof h.agent_id !== "string"
    ? launchedSubagentId(responseRecord)
    : undefined;
  // A failure answers with an `error` string rather than a response.
  const toolParts = toolEndParts({ input: h.tool_input, output: failed ? h.error : response, isError });
  const toolImages = failed ? [] : extractToolImages(response);
  return [{
    type: "tool_result",
    content: String(h.tool_name ?? ""),
    toolName,
    ...(toolId ? { toolId } : {}),
    ...(toolImages.length > 0 ? { toolImages } : {}),
    ...(activityReceiptId ? { activityReceiptId } : {}),
    ...(agentId ? { agentId } : {}),
    ...toolParts,
  }];
}

function claudePreToolUseToDeltas(h: Record<string, unknown>): StreamDelta[] {
  // Without an id the call cannot be matched against the proxy's report of it,
  // and recording it twice is worse than relying on the proxy alone.
  const toolId = typeof h.tool_use_id === "string" && h.tool_use_id ? h.tool_use_id : undefined;
  if (!toolId) return [];
  const toolName = typeof h.tool_name === "string" && h.tool_name ? h.tool_name : "tool";
  const toolParts = toolStartParts(h.tool_input);
  const call: StreamDelta = {
    type: "tool_use",
    content: toolName,
    toolName,
    toolId,
    ...toolParts,
    ...(typeof h.agent_id === "string" ? { sidechain: true } : {}),
  };
  // Set by hook-relay.mjs for a session with no proxy to stream it: what the model wrote just ahead of this call.
  const said = typeof h.preceding_text === "string" ? sanitizeAssistantText(h.preceding_text) : "";
  return said ? [{ type: "text", content: said }, call] : [call];
}

/**
 * Translate one parsed Anthropic SSE `data:` event into StreamDeltas. This is the
 * live streaming source (replacing the old transcript tailer): word-by-word text
 * in true order, tool markers positioned correctly relative to text, and live
 * context tokens from message_start.usage.
 *  - message_start.usage         → `context` (input + cache_read + cache_creation)
 *  - content_block_start tool_use → `tool_use` marker (in-order with text)
 *  - content_block_delta text_delta → incremental `text` (word-by-word)
 * tool_result is NOT in the assistant SSE stream (tools run between messages); the
 * PostToolUse hook supplies that completion marker, and the PreToolUse hook the
 * call's assembled input.
 *  - content_block_delta thinking_delta → `thinking` (the model's reasoning, when the
 *    stream carries it as text; a `signature_delta` or a redacted block has none). ProgressNotes
 *    then turns the blocks that are notes for the user into `text`.
 * input_json_delta deltas are intentionally not surfaced to the chat pane.
 */
export function sseEventToDeltas(e: SseDataEvent): StreamDelta[] {
  switch (e.type) {
    case "message_start": {
      const u = (e as any).message?.usage;
      if (!u) return [];
      const ctx = Number(u.input_tokens ?? 0) + Number(u.cache_read_input_tokens ?? 0) + Number(u.cache_creation_input_tokens ?? 0);
      return ctx > 0 ? [{ type: "context", content: String(ctx) }] : [];
    }
    case "content_block_start": {
      const cb = (e as any).content_block;
      if (cb?.type === "tool_use") {
        return [{ type: "tool_use", content: String(cb.name ?? "tool"), toolName: String(cb.name ?? "tool"), toolId: String(cb.id ?? "") }];
      }
      return [];
    }
    case "content_block_delta": {
      const d = (e as any).delta;
      if (d?.type === "text_delta" && typeof d.text === "string" && d.text.length > 0) {
        return [{ type: "text", content: d.text }];
      }
      if (d?.type === "thinking_delta" && typeof d.thinking === "string" && d.thinking.length > 0) {
        return [{ type: "thinking", content: d.thinking }];
      }
      return [];
    }
    default:
      return [];
  }
}

/** Claude Code runs auto-compaction (and `/compact`) as an ordinary API call through
 *  this same proxy — same tools, same sentinel system prompt — so it passes every
 *  tee gate and its summarizer output used to stream into the chat as one enormous
 *  `<analysis>…</analysis><summary>…</summary>` bubble. The marker is how the message
 *  OPENS: with `<analysis>`, or with `<summary>` straight away (what 2.1.357 writes),
 *  so hold each message's first characters until that is decided and drop the whole
 *  message when it matches. A `/compact` turn's stream is dropped by the turn itself
 *  (sessions/turn/compaction-stream.ts); this is for a compaction inside another turn. */
const COMPACTION_OPENERS = ["<analysis>", "<summary>"];

/** The other engine meta-tag that must never reach a transcript: a suggested next
 *  user turn (issue #102). Unlike a summary this is STRIPPED, not dropped — it is
 *  usually fused to the front of a genuine reply, so dropping the message would lose
 *  real content. The gate only needs the head-of-message case; `last_assistant_message`
 *  is sanitized independently by sanitizeAssistantText, which handles every position. */
const SUGGESTION_TAG = "<suggestion";
const SUGGESTION_OPEN_RE = /^<\s*suggestion\b[^>]*>/i;
const SUGGESTION_CLOSE_RE = /<\s*\/\s*suggestion\s*>/i;

/** True while `s` is still a viable prefix of an opener the gate might act on, so it
 *  must keep holding rather than latch `pass`. Handles an opening tag split across
 *  stream deltas (`<sugg` + `estion>`). */
function couldBeOpener(s: string): boolean {
  if (!s) return true;
  if (COMPACTION_OPENERS.some((opener) => opener.startsWith(s))) return true; // case-sensitive: unchanged behaviour
  const lower = s.toLowerCase();
  if (SUGGESTION_TAG.startsWith(lower)) return true;
  // `<suggestion …` with attributes still arriving — not yet a prefix of any literal.
  if (lower.startsWith(SUGGESTION_TAG) && !lower.includes(">")) return true;
  return false;
}

/** Per-message gate: buffers the opening text of an assistant message just long
 *  enough to tell a real reply from a compaction summary (dropped whole) or a leading
 *  suggested-user-turn block (stripped, remainder kept). Exported for tests. */
export class CompactionStreamGate {
  private held: StreamDelta[] = [];
  private opening = "";
  private verdict: "undecided" | "pass" | "drop" | "stripping" = "undecided";
  /** Text seen since a `<suggestion>` opener, awaiting its close tag. */
  private stripBuf = "";

  /** A new assistant message started — decide again from scratch. */
  reset(): void {
    this.held = [];
    this.opening = "";
    this.stripBuf = "";
    this.verdict = "undecided";
  }

  /** Deltas safe to forward now. Text is briefly held while the opener is undecided. */
  accept(deltas: StreamDelta[]): StreamDelta[] {
    const out: StreamDelta[] = [];
    for (const d of deltas) {
      if (this.verdict === "drop") continue;
      if (this.verdict === "pass") { out.push(d); continue; }
      // Inside a `<suggestion>` block: swallow text until the close tag, then release
      // the genuine reply that follows it (and everything after) untouched. A non-text
      // delta cannot close the block, so it is swallowed too.
      if (this.verdict === "stripping") {
        if (d.type !== "text") continue;
        this.stripBuf += String(d.content ?? "");
        out.push(...this.consumeStripping());
        continue;
      }
      // `context` is the FIRST delta of every message (message_start carries
      // usage), so deciding the verdict on it would latch `pass` before any
      // text arrives and the gate would never drop anything. Forward it and
      // keep deciding.
      if (d.type === "context") { out.push(d); continue; }
      // Thinking comes before the reply and says nothing about it: it waits with the text it precedes,
      // so a message the gate drops (a compaction summary) drops its thinking too.
      if (d.type === "thinking") { this.held.push(d); continue; }
      // Any other non-text delta (a tool call) can never be a compaction summary.
      if (d.type !== "text") { this.verdict = "pass"; out.push(...this.flush(), d); continue; }
      this.opening += String(d.content ?? "");
      this.held.push(d);
      const trimmed = this.opening.trimStart();
      if (COMPACTION_OPENERS.some((opener) => trimmed.startsWith(opener))) { this.verdict = "drop"; this.held = []; continue; }
      const open = SUGGESTION_OPEN_RE.exec(trimmed);
      if (open) {
        // Discard the held opener text; keep scanning for the close tag.
        this.held = [];
        this.verdict = "stripping";
        this.stripBuf = trimmed.slice(open[0].length);
        out.push(...this.consumeStripping());
        continue;
      }
      if (couldBeOpener(trimmed)) continue; // still could be it
      this.verdict = "pass";
      out.push(...this.flush());
    }
    return out;
  }

  /** Message finished — release anything still held (messages shorter than the opener).
   *  An unterminated `<suggestion>` block releases nothing: fail closed. */
  end(): StreamDelta[] {
    const out = this.verdict === "drop" || this.verdict === "stripping" ? [] : this.flush();
    this.reset();
    return out;
  }

  /** Emit the remainder of a suggestion block once its close tag has arrived. */
  private consumeStripping(): StreamDelta[] {
    const close = SUGGESTION_CLOSE_RE.exec(this.stripBuf);
    if (!close) return []; // block still open — keep swallowing
    const rest = this.stripBuf.slice(close.index + close[0].length);
    this.stripBuf = "";
    this.verdict = "pass";
    return rest ? [{ type: "text", content: rest }] : [];
  }

  private flush(): StreamDelta[] {
    const h = this.held;
    this.held = [];
    return h;
  }
}

const STOP_FAILURE_GRACE_MS = 20_000;
/** StopFailure errors that must settle immediately. Rate-limit/billing/auth
 *  need the manager fallback machinery right away; everything else gets a grace
 *  window because Claude Code can keep working after a sub-agent/API failure. */
const IMMEDIATE_STOP_FAILURE_ERRORS = new Set(["rate_limit", "billing_error", "authentication_failed", "max_output_tokens"]);

export interface TurnResolverOpts {
  fallbackSessionId: string | undefined;
  /** When true (warm-PTY reuse / post-idle-spawn), the resolver skips waiting for
   *  SessionStart (it already fired once at process start) and pre-fills the
   *  Claude session id from fallbackSessionId. */
  assumeStarted?: boolean;
  /** Test override for the StopFailure grace window (default 20s). */
  stopFailureGraceMs?: number;
  /** While true, a graced StopFailure keeps waiting instead of settling. */
  shouldDeferStopFailure?: () => boolean;
  /** This turn is a Claude-native local command (see isNativeClaudeCommand). Such
   *  commands produce no new assistant message, so a Stop hook's
   *  last_assistant_message is the PREVIOUS turn's stale text — maybeComplete must
   *  settle empty rather than re-persist it as a duplicate. */
  native?: boolean;
  /** Warm-PTY turns only. The operator can type turns straight into
   *  the TUI. run() waits for such a turn to finish before pasting; what this
   *  gate adds is that a Stop/StopFailure counts only after this turn's own
   *  UserPromptSubmit has arrived live. It does NOT protect a turn pasted behind
   *  one still running: Claude Code fires a queued prompt's UPS at once, so the
   *  running turn's Stop would follow ours. Only the wait prevents that.
   *  Safe to require: the hook relay awaits delivery and Claude Code blocks on a
   *  UserPromptSubmit hook, so a turn's UPS always lands before its Stop. */
  requireLivePromptSubmit?: boolean;
  /** Warm-PTY turns: a background re-invocation (see
   *  isBackgroundReinvocation) was already running when this turn registered,
   *  so the next Stop is its, not ours. */
  backgroundRerunInProgress?: boolean;
  /** Warm-PTY turns: the prompt is pasted after registration, so a prompt
   *  submitted before promptWritten() was typed into the terminal — never ours
   *  (the paste can be held behind a background re-run for
   *  as long as it runs, and the operator may type meanwhile). */
  ownPromptAfterPaste?: boolean;
  /** Receives a Stop that belongs to a turn this resolver does not own, so that
   *  turn still reaches chat. */
  onForeignStop?: (h: HookPayload) => void;
}

/** Hook delivery context. `replayed` marks events the registry buffered before
 *  this turn registered: they happened before our prompt was even written. */
export interface HookDelivery {
  replayed?: boolean;
}

/** Whose turn a hook belongs to, as far as the resolver can tell: "foreign"
 *  hooks come from a turn this resolver does not own, and must not stream into,
 *  acknowledge or settle it. */
export type HookOwner = "own" | "foreign";

/** Claude Code re-invokes the model when a background task finishes, through
 *  a UserPromptSubmit whose prompt is a `<task-notification>` (verified on
 *  2.1.283). Nobody on the gateway asked for that turn, and no run() owns it. */
export function isBackgroundReinvocation(h: HookPayload): boolean {
  return h.hook_event_name === "UserPromptSubmit"
    && typeof h.prompt === "string"
    && h.prompt.trimStart().startsWith("<task-notification>");
}

/** Whether a hook ends the turn it belongs to. A StopFailure the CLI survives
 *  (anything outside IMMEDIATE_STOP_FAILURE_ERRORS) is usually retried, and the
 *  retry's Stop is still that turn's — so it does not end a background
 *  re-invocation either. */
function endsTurn(h: HookPayload): boolean {
  return h.hook_event_name === "Stop"
    || (h.hook_event_name === "StopFailure" && IMMEDIATE_STOP_FAILURE_ERRORS.has(String(h.error ?? "unknown")));
}

/** State machine for one interactive turn: resolves after BOTH SessionStart + Stop, or on StopFailure/interrupt. */
export class TurnResolver {
  readonly promise: Promise<EngineResult>;
  private resolve!: (r: EngineResult) => void;
  private settled = false;
  private claudeSessionId: string | undefined;
  /** The new conversation `claudeSessionId` names has nothing in it yet: Claude
   *  Code announced it at startup, and writes its transcript only once it takes
   *  a prompt. Until then the id cannot be resumed (gateway/claude-conversation-id.ts). */
  private conversationEmpty = false;
  private gotSessionStart = false;
  /** Whether the process now serving this turn has reported SessionStart. A
   *  turn can change process mid-way (redelivery by respawn), and each new one
   *  has to start before a death can count as an interruption. */
  private processStarted = false;
  private stopPayload: HookPayload | undefined;
  private stopFailurePayload: HookPayload | undefined;
  private graceTimer: NodeJS.Timeout | undefined;
  /** A background re-invocation is running ahead of this turn's prompt. */
  private rerunAhead: boolean;
  private rerunEndedAt: number | undefined;
  /** When this turn's own UserPromptSubmit arrived live, if it has. */
  private ownPromptAt: number | undefined;
  /** This turn's prompt is known to be the one Claude Code is running (as
   *  opposed to queued behind a background re-invocation). */
  private ownTurnRunning = false;
  /** Whether a live UserPromptSubmit can be this turn's own yet (see ownPromptAfterPaste). */
  private ownPromptArmed: boolean;

  constructor(private opts: TurnResolverOpts) {
    this.promise = new Promise((res) => { this.resolve = res; });
    if (opts.assumeStarted) {
      this.gotSessionStart = true;
      this.processStarted = true;
      this.claudeSessionId = opts.fallbackSessionId;
    }
    this.rerunAhead = opts.backgroundRerunInProgress === true;
    this.ownPromptArmed = opts.ownPromptAfterPaste !== true;
  }

  /** Our prompt is being written to the PTY now: the next live non-background
   *  UserPromptSubmit is ours. */
  promptWritten(): void { this.ownPromptArmed = true; }

  /**
   * Feed one hook to the turn. Returns "foreign" for a hook that belongs to a
   * turn this resolver does not own.
   *
   * Claude Code re-runs the model on its own when a background task finishes.
   * Verified on 2.1.283:
   *  - The re-run opens with a `<task-notification>` UserPromptSubmit, fired
   *    when it starts, and closes with one Stop. Notifications that finish
   *    together are batched into the same re-run.
   *  - A notification that lands while a turn runs waits for its Stop, or, at
   *    a tool boundary, is folded into it (no Stop of its own).
   *  - A prompt pasted while a re-run is in progress is queued, and its
   *    UserPromptSubmit fires at once: `UPS(bg) UPS(ours) Stop(bg) Stop(ours)`.
   *    If the re-run reaches a tool boundary first, the prompt is folded into
   *    it and there is only one Stop, carrying the re-run's answer.
   * So while a re-run is ahead of our prompt its Stop is not ours, and a Stop
   * replayed from the registry buffer finished before this turn registered.
   * Folding cannot be told apart from queueing until a tool boundary passes; a
   * PostToolUse after our prompt while the re-run is ahead means it was folded,
   * and the one Stop that follows is the only one this turn will get. run()
   * avoids that case by not pasting until a known re-run has finished.
   */
  onHook(h: HookPayload, delivery: HookDelivery = {}): HookOwner {
    if (this.settled) return "own";
    const event = h.hook_event_name;
    // Buffered before this turn spawned its process, so from an earlier one that
    // was ended as it started. Taken for ours, it would make a refused resume or
    // a failed start read as a turn cut off mid-run, which settles in silence and
    // loses the message.
    if (delivery.replayed && event === "SessionStart" && !this.opts.assumeStarted) return "foreign";
    // Whoever's turn it is: any hook of a running turn means a prompt was taken.
    if (event === "SessionStart") this.conversationEmpty = h.source === "startup";
    else if (event !== "Notification") this.conversationEmpty = false;
    if (delivery.replayed && (event === "Stop" || event === "StopFailure" || event === "UserPromptSubmit")) {
      // Happened before our prompt was written. A foreign StopFailure is
      // dropped (its turn is not ours to fail); a foreign Stop goes to the
      // external-turn sync, since registering cancelled the registry's own
      // unclaimed-Stop handoff.
      if (event === "Stop") this.opts.onForeignStop?.(h);
      return "foreign";
    }
    if (event === "UserPromptSubmit") {
      if (isBackgroundReinvocation(h)) {
        // Folded into our running turn: its Stop is still ours.
        if (this.ownTurnRunning) return "own";
        // Otherwise it starts ahead of our prompt, before it was even read or
        // while it waits in Claude Code's queue.
        this.rerunAhead = true;
        return "foreign";
      }
      // Submitted before our paste: typed into the terminal, not ours.
      if (!this.ownPromptArmed) return "foreign";
      if (this.ownPromptAt === undefined) {
        this.ownPromptAt = Date.now();
        if (!this.rerunAhead) this.ownTurnRunning = true;
      }
      return "own";
    }
    // A background Task subagent's tool hooks (they carry agent_id) say nothing
    // about which top-level turn is running: they fire whenever it works.
    const subagentHook = typeof h.agent_id === "string";
    if (this.rerunAhead) {
      if (event === "Stop" || event === "StopFailure") {
        // A retryable StopFailure leaves the re-run running: its retry's Stop
        // is still the re-run's, so it stays ahead of our prompt.
        if (endsTurn(h)) {
          this.rerunAhead = false;
          this.rerunEndedAt = Date.now();
        }
        if (event === "Stop") this.opts.onForeignStop?.(h);
        return "foreign";
      }
      if (atCallBoundary(event) && this.ownPromptAt !== undefined && !subagentHook) {
        // The re-run reached a tool boundary with our prompt queued: Claude
        // Code folds it into the re-run, whose Stop is now the only one we get.
        this.rerunAhead = false;
        this.ownTurnRunning = true;
      }
      if (event === "PreToolUse" || atCallBoundary(event)) return "foreign";
    } else if (this.ownPromptAt !== undefined && !subagentHook && (event === "PreToolUse" || atCallBoundary(event))) {
      // Our queued prompt is the one running now.
      this.ownTurnRunning = true;
    }
    // Before our paste no Stop is ours, a native command's included (it sends no UserPromptSubmit to wait for).
    const beforeOurs = !this.ownPromptArmed || (this.opts.requireLivePromptSubmit && this.ownPromptAt === undefined);
    if (beforeOurs && (event === "Stop" || event === "StopFailure")) {
      // Not ours: a turn typed into the TUI that finished before our queued
      // prompt ran. Settling on it would record the operator's answer as this
      // turn's reply. A foreign StopFailure is dropped (its turn is not ours to
      // fail); a foreign Stop goes to the external-turn sync.
      if (event === "Stop") this.opts.onForeignStop?.(h);
      return "foreign";
    }
    if (event === "SessionStart") {
      this.gotSessionStart = true;
      this.processStarted = true;
      if (typeof h.session_id === "string") this.claudeSessionId = h.session_id;
      this.maybeComplete();
    } else if (h.hook_event_name === "Stop") {
      // A Stop supersedes any pending StopFailure — the CLI retried and finished.
      this.clearGrace();
      this.stopFailurePayload = undefined;
      this.stopPayload = h;
      if (typeof h.session_id === "string" && !this.claudeSessionId) this.claudeSessionId = h.session_id;
      this.maybeComplete();
    } else if (h.hook_event_name === "StopFailure") {
      // API error ended the turn. In interactive mode the CLI survives
      // invalid_request/server_error/unknown and usually retries — hold the
      // failure in a grace window instead of settling: a later Stop supersedes
      // it, activity re-arms it, the PTY-death watchdog still fails fast.
      // Other error types (rate_limit, billing, auth) settle immediately.
      // numTurns:1 keeps isDeadSessionError from false-positiving.
      this.stopFailurePayload = h;
      if (typeof h.session_id === "string" && !this.claudeSessionId) this.claudeSessionId = h.session_id;
      if (!IMMEDIATE_STOP_FAILURE_ERRORS.has(String(h.error ?? "unknown"))) {
        this.armGrace();
      } else {
        this.settleWithFailure();
      }
    } else {
      // PreToolUse/PostToolUse/etc — proof of life while a failure is pending.
      this.noteActivity();
    }
    return "own";
  }

  /** A background re-invocation is running ahead of this turn's prompt. */
  get awaitingBackgroundRerun(): boolean { return this.rerunAhead; }
  /** When the last background re-invocation ahead of this turn ended. */
  get backgroundRerunEndedAt(): number | undefined { return this.rerunEndedAt; }
  /** The re-run ahead is taken to be over without its Stop (run()'s quiet
   *  backstop): the Stop was lost, and the next one is ours. */
  abandonBackgroundRerun(): void {
    if (!this.rerunAhead) return;
    this.rerunAhead = false;
    this.rerunEndedAt = Date.now();
  }

  /** When this turn's own UserPromptSubmit arrived live, if it has. */
  get promptSubmittedAt(): number | undefined { return this.ownPromptAt; }
  /** Claude session id learned so far (for engineSessionId persistence on warm-PTY turns). */
  get sessionId(): string | undefined { return this.claudeSessionId; }
  get isSettled(): boolean { return this.settled; }
  /** The StopFailure payload, if the turn ended in an API error (Task 5.3 maps it to rateLimit). */
  get stopFailure(): HookPayload | undefined { return this.stopFailurePayload; }
  /** transcript_path from whichever hook carried it. */
  get transcriptPath(): string | undefined {
    const p = this.stopPayload?.transcript_path ?? this.stopFailurePayload?.transcript_path;
    return typeof p === "string" ? p : undefined;
  }

  private maybeComplete(): void {
    if (!this.gotSessionStart || !this.stopPayload) return;
    const sid = this.claudeSessionId ?? this.opts.fallbackSessionId;
    if (!sid) {
      this.settle({ sessionId: "", result: "", error: "Interactive turn produced no Claude session id" });
      return;
    }
    // Native local commands (/usage, /limits, …) produce no new assistant
    // message; the Stop hook's last_assistant_message is the prior turn's stale
    // text. Settling with it would persist a duplicate chat echo — settle empty.
    const text = this.opts.native ? "" : sanitizeAssistantText(String(this.stopPayload.last_assistant_message ?? ""));
    this.settle({ sessionId: sid, result: text, error: undefined, numTurns: 1 });
  }

  interrupt(reason: string): void {
    // PTY died while a StopFailure was held in grace — the API error is the
    // real cause; report it instead of the generic "process exited". Other
    // interrupt reasons (user abort, engine switch, preemption) keep their
    // "Interrupted: …" text so the quiet-interrupt handling downstream engages.
    if (this.stopFailurePayload && !this.settled && isProcessExitInterruption(reason)) {
      this.settleWithFailure();
      return;
    }
    // An empty conversation is not reported: the caller files the id for the next
    // turn to resume, and there is nothing under it.
    const minted = this.conversationEmpty ? undefined : this.claudeSessionId;
    this.settle({ sessionId: minted ?? this.opts.fallbackSessionId ?? "", result: "", error: reason });
  }

  /** A new process is about to serve this turn (redelivery by respawn): until
   *  it reports SessionStart, its death is a failed start. */
  newProcess(): void {
    this.processStarted = false;
  }

  /** Whether the process serving this turn has reported SessionStart. */
  get started(): boolean {
    return this.processStarted;
  }

  /**
   * The turn's PTY process exited. Before SessionStart, Claude Code never ran
   * this turn: that is a failed start, reported with what the process printed
   * (processStartFailure), so it is not settled as a quiet interruption that
   * loses the reason. After SessionStart it was cut off mid-run, as before.
   */
  processExited(exit: PtyExit | undefined, output?: string): void {
    if (this.settled) return;
    if (!this.processStarted) {
      this.settle({ sessionId: this.claudeSessionId ?? this.opts.fallbackSessionId ?? "", result: "", error: processStartFailure("claude", exit, output, START_FAILURE_TAIL_CHARS) });
      return;
    }
    this.interrupt(processExitInterruption("claude", exit));
  }

  completeNativeCommand(): void {
    this.settle({ sessionId: this.claudeSessionId ?? this.opts.fallbackSessionId ?? "", result: "", numTurns: 1 });
  }

  /** The process will not run this turn at all (it refused the conversation it
   *  was asked to resume): settle with that reason, and no work done. */
  refuseResume(error: string): void {
    this.settle({ sessionId: this.claudeSessionId ?? this.opts.fallbackSessionId ?? "", result: "", error });
  }

  completeRecovered(text: string, sessionId?: string): void {
    if (sessionId && !this.claudeSessionId) this.claudeSessionId = sessionId;
    this.settle({ sessionId: this.claudeSessionId ?? this.opts.fallbackSessionId ?? "", result: sanitizeAssistantText(text), numTurns: 1 });
  }

  /** Proof of life (SSE delta / tool hook) while a StopFailure is pending —
   *  re-arms the grace window. No-op when no failure is pending. */
  noteActivity(): void {
    if (this.graceTimer) this.armGrace();
  }

  private armGrace(): void {
    this.clearGrace();
    const ms = this.opts.stopFailureGraceMs ?? STOP_FAILURE_GRACE_MS;
    this.graceTimer = setTimeout(() => {
      if (this.opts.shouldDeferStopFailure?.()) {
        this.armGrace();
        return;
      }
      this.settleWithFailure();
    }, ms);
    this.graceTimer.unref?.();
  }

  private clearGrace(): void {
    if (this.graceTimer) {
      clearTimeout(this.graceTimer);
      this.graceTimer = undefined;
    }
  }

  private settleWithFailure(): void {
    this.settle({
      sessionId: this.claudeSessionId ?? this.opts.fallbackSessionId ?? "",
      result: "",
      error: `Interactive turn failed: ${this.stopFailurePayload?.error ?? "unknown"}`,
      numTurns: 1,
    });
  }

  private settle(r: EngineResult): void {
    if (this.settled) return;
    this.settled = true;
    this.clearGrace();
    this.resolve(r);
  }
}

/** How long activeStreams must sit at 0 (post-settle) before the engine reports
 *  the session's background activity as cleared. Background subagents fire
 *  consecutive API requests with small gaps between them — a quiet window keeps
 *  the indicator from flapping null↔active on every inter-request beat. */
const BACKGROUND_CLEAR_QUIET_MS = 10_000;

/** The one argument a remote spawn's message and system prompt travel in. */
const REMOTE_COMMAND_LINE = "the remote command line (the message and the system prompt together)";

/** How long a session's background sub-agents or re-run may go without a sign
 *  of life (a hook, an upstream request) before the engine stops counting them.
 *  Their end is only ever announced (a task notification, the re-run's Stop),
 *  so a lost announcement would otherwise report the session as running until
 *  its PTY died. A sub-agent running one long tool is silent for that long, so
 *  this is generous: the cost of tripping it is the old `idle`, not lost work. */
const BACKGROUND_SILENCE_MS = 30 * 60_000;

/** Task statuses TaskOutput reports for a task that is still going. */
const UNFINISHED_TASK_STATUSES = new Set(["running", "pending"]);

const NATIVE_COMMAND_QUIET_MS = 1800;
const NATIVE_COMMAND_MIN_MS = 3000;
const NATIVE_COMMAND_MAX_MS = 90_000;
/** `/compact` summarizes the whole transcript in one API call, which on a long
 *  session outlasts NATIVE_COMMAND_MAX_MS. It settles on PostCompact instead
 *  (see nativeCommandSettles); this is only the bound if that hook is lost. */
const COMPACT_COMMAND_MAX_MS = 15 * 60_000;
/** How long a `/compact` turn's terminal must be silent, with nothing in flight,
 *  to be taken as over without PostCompact. Far longer than other commands': a
 *  cold process still loading its conversation is just as silent. */
const COMPACT_COMMAND_QUIET_MS = 30_000;

/**
 * Whether a native command's turn is over, by the quiet-window rule every
 * native command uses: a short minimum, then PTY output quiet for a beat.
 *
 * `/compact` adds three things. It is over at once when Claude Code reports
 * PostCompact (verified on 2.1.283: `/compact <instructions>` fires PreCompact,
 * SessionStart{source:"compact"}, PostCompact{trigger:"manual"}, and no Stop) —
 * handled by the hook listener, not here. A quiet PTY is not enough while the
 * summarizing request is still in flight through the proxy: a turn settled then
 * would let the next queued prompt (a self-compaction's resume) be pasted into a
 * TUI that is still compacting. Nor is it enough before that request is sent,
 * where only time tells a slow start from a command that did nothing ("No
 * messages to compact" fires no hook), so the silence asked for is much longer.
 */
export function nativeCommandSettles(o: {
  compact: boolean;
  elapsedMs: number;
  quietForMs: number;
  upstreamActive: boolean;
}): boolean {
  if (o.elapsedMs >= (o.compact ? COMPACT_COMMAND_MAX_MS : NATIVE_COMMAND_MAX_MS)) return true;
  const quietMs = o.compact ? COMPACT_COMMAND_QUIET_MS : NATIVE_COMMAND_QUIET_MS;
  if (o.elapsedMs < NATIVE_COMMAND_MIN_MS || o.quietForMs < quietMs) return false;
  return !(o.compact && o.upstreamActive);
}
const LOST_STOP_RECOVERY_QUIET_MS = 60_000;
const LOST_STOP_RECOVERY_MIN_MS = 5 * 60_000;
const LATE_RECOVERY_WINDOW_MS = 10 * 60 * 1000;
/**
 * Terminal backstop for a turn that produced no Stop hook AND cannot be
 * recovered from a transcript. Transcript recovery needs a Claude session id
 * (`resolver.sessionId ?? opts.resumeSessionId`); on a FRESH spawn ("resume:
 * none") whose SessionStart hook was also lost, both are undefined, so the
 * recovery interval can only ever return early. Without this the turn never
 * settles: the session is pinned at "running" forever and its queued messages
 * never dispatch. Deliberately far above the recovery thresholds so genuine
 * recovery always gets first refusal.
 */
const TURN_STALL_TIMEOUT_MS = 15 * 60_000;
const TURN_STALL_QUIET_MS = 5 * 60_000;
/** background re-invocation wait (see waitForBackgroundRerun). */
const BACKGROUND_RERUN_POLL_MS = 250;
const BACKGROUND_RERUN_SETTLE_MS = 750;
const BACKGROUND_RERUN_QUIET_MS = 15_000;

/** Stall predicate, split out so it is testable without a live PTY. Both bounds
 *  must hold: a long turn that is still streaming is healthy, and a brief quiet
 *  gap early in a turn is normal. Exported for tests. */
export function shouldSettleStalledTurn(elapsedMs: number, quietMs: number): boolean {
  return elapsedMs >= TURN_STALL_TIMEOUT_MS && quietMs >= TURN_STALL_QUIET_MS;
}

/**
 * Earliest transcript time lost-Stop recovery may take assistant text from.
 * Under the warm-PTY prompt gate that is our own UserPromptSubmit: before it,
 * transcript text belongs to a turn typed into the terminal, and with
 * no live UPS at all nothing in the transcript is ours. Exported for tests.
 */
export function recoveryFloorMs(
  gateOnPromptSubmit: boolean,
  turnStartedAt: number,
  promptSubmittedAt: number | undefined,
): number | undefined {
  return gateOnPromptSubmit ? promptSubmittedAt : turnStartedAt;
}

/** A turn typed into the terminal is over once the TUI has been silent this
 *  long with no upstream request in flight, unless a safety prompt is sitting
 *  at the bottom of the screen. Claude Code redraws its spinner and elapsed
 *  counter continuously while it works, tools included, so silence already
 *  means "not working"; the one silent-but-unfinished state is a dialog waiting
 *  on the operator. This is the backstop for the cases with no closing hook: a
 *  prompt Claude Code folded into the running turn (one Stop for two prompts),
 *  and a turn the operator interrupted with Esc (no Stop). Exported for tests. */
export const TERMINAL_TURN_QUIET_MS = 4_000;

/** The same silence, as a stop reads it. Longer, because the stop cannot read
 *  the screen to confirm and a starved host can hold a redraw back for seconds:
 *  taking a dead turn for a live one only means stopping again later. */
export const TYPED_TURN_STOP_QUIET_MS = 30_000;
const TERMINAL_TURN_POLL_MS = 250;
const TERMINAL_TURN_LOG_EVERY_MS = 5 * 60_000;
/**
 * There is deliberately no time limit on the wait (COO decision): a
 * gateway turn settled with the operator's typed answer is the bug this exists
 * to prevent. That is safe because the wait is reachable only after the
 * operator types a turn in the terminal (see isBackgroundReinvocation), it is
 * shown in the UI (`session:terminal-wait`, `turnProgress.waitingForTerminalTurn`),
 * and the operator's stop, a new message or "send now" end it at any time.
 */

/** Claude Code's input box line ("❯ " + draft) — not a "❯ 1. Yes" option. */
const CLAUDE_INPUT_LINE = /^\s*❯(?!\s*\d+\.)(\s|$)/;
const PROMPT_QUESTION = /^\s*Do you want to proceed\?\s*$/;
const PROMPT_OPTION = /^\s*(❯)?\s*\d+\.\s+\S/;

/** Claude Code's Esc Esc Rewind flow (JIN-3 / ). Two screens own the
 *  composer in turn, and both must be recognised before the gateway sends a CR:
 *
 *  1. the rewind list (a point picked with arrows), whose header and footer are
 *     the menu's own words and whose rewind points are free text; and
 *  2. the restore-confirm dialog shown after Enter, whose default highlight is
 *     the destructive "Restore conversation" / "Restore code and conversation".
 *
 *  Matching is prefix-anchored because the CLI wraps these labels at narrow
 *  widths: at 50 columns the description becomes "Restore the code and/or
 *  conversation to the" / "point before…", and at 30 the stage-2 label wraps to
 *  "Confirm you want to" / "restore to the point…". Detection is captured and
 *  verified down to 30 columns, the narrowest width the QA probes cover for both
 *  stages; below that the labels keep wrapping and the floor is untested.
 *  Captured on claude 2.1.284; the JIN-3 2.1.283 stage-1 shape is unchanged —
 *  see jin3-evidence/probes/out-escesc.txt and the QA frames (f30.json/f50.json/f140.json). */
const REWIND_TITLE = /^\s*Rewind\s*$/;
const REWIND_DESCRIPTION = /^\s*Restore the code\b/;
const REWIND_CONFIRM = /^\s*Confirm you want to\b/;
const REWIND_FOOTER = /^\s*Enter to continue\b/;

/** Index of the last row matching `test` at or after `from`, or -1. */
function lastMatchingRow(viewport: readonly string[], test: RegExp, from = 0): number {
  for (let row = viewport.length - 1; row >= from; row -= 1) {
    if (test.test(viewport[row])) return row;
  }
  return -1;
}

/**
 * Whether the viewport shows one of Claude Code's safety dialogs LIVE, as
 * opposed to conversation text that quotes one. A live dialog replaces the
 * input box, so no input line follows its options; a quoted dialog has the
 * idle input box below it. Deliberately fails CLOSED: the dialog's footer is
 * not required, because its wording is only verified on 2.1.220, and a missed
 * dialog is the dangerous direction — the gateway's paste would end in a CR,
 * which confirms the highlighted option ("1. Yes") of a prompt the operator
 * never saw answered. Exported for tests.
 */
export function viewportShowsLiveSafetyPrompt(viewport: readonly string[]): boolean {
  if (parsePermissionPrompt(viewport) === null) return false;
  let questionRow = -1;
  for (let row = viewport.length - 1; row >= 0; row -= 1) {
    if (PROMPT_QUESTION.test(viewport[row])) { questionRow = row; break; }
  }
  if (questionRow === -1) return false;
  let lastOptionRow = questionRow;
  for (let row = questionRow + 1; row < viewport.length; row += 1) {
    if (PROMPT_OPTION.test(viewport[row])) lastOptionRow = row;
    else if (viewport[row].trim() !== "" && lastOptionRow > questionRow) break;
  }
  return !viewport.slice(lastOptionRow + 1).some((line) => CLAUDE_INPUT_LINE.test(line));
}

/**
 * Stage 1: the rewind list. Its rewind points are free text, so it has no hard
 * edge of its own — the menu's footer closes the block. Live when no composer
 * line has come back below that footer (a transcript quoting the menu leaves
 * the idle composer visible below it).
 */
function rewindListIsLive(viewport: readonly string[], titleRow: number): boolean {
  const descriptionRow = viewport.findIndex((line, row) => row > titleRow && line.trim() !== "");
  if (descriptionRow === -1 || !REWIND_DESCRIPTION.test(viewport[descriptionRow])) return false;
  const footerRow = lastMatchingRow(viewport, REWIND_FOOTER, titleRow + 1);
  if (footerRow === -1) return false;
  return !viewport.slice(footerRow + 1).some((line) => CLAUDE_INPUT_LINE.test(line));
}

/**
 * Stage 2: the restore-confirm dialog. This one is the safety-prompt shape — a
 * question, then numbered ❯ options — so it uses the same last-option-plus-no-
 * composer edge, and its default highlight is the destructive option.
 */
function rewindConfirmIsLive(viewport: readonly string[], titleRow: number): boolean {
  let confirmRow = -1;
  for (let row = viewport.length - 1; row > titleRow; row -= 1) {
    if (REWIND_CONFIRM.test(viewport[row])) { confirmRow = row; break; }
  }
  if (confirmRow === -1) return false;
  let lastOptionRow = confirmRow;
  for (let row = confirmRow + 1; row < viewport.length; row += 1) {
    if (PROMPT_OPTION.test(viewport[row])) lastOptionRow = row;
    else if (viewport[row].trim() !== "" && lastOptionRow > confirmRow) break;
  }
  if (lastOptionRow === confirmRow) return false;
  return !viewport.slice(lastOptionRow + 1).some((line) => CLAUDE_INPUT_LINE.test(line));
}

/**
 * Whether Claude Code's Rewind flow is open on the viewport.
 *
 * With either screen up the composer is not accepting input: Claude Code drops
 * a bracketed paste whole and takes a submit CR as "Enter to continue" (stage 1)
 * or as the highlighted destructive default (stage 2), confirming the rewind —
 * and any restore that follows — while the gateway's message is lost (JIN-3,
 * ). Captured stage-1 shape (2.1.283/2.1.284):
 *
 *     Rewind
 *     Restore the code and/or conversation to the point before…
 *       <a rewind point>
 *       No code changes
 *     ❯ (current)
 *     Enter to continue · Esc to cancel
 *
 * and the stage-2 dialog that Enter opens:
 *
 *     Rewind
 *     Confirm you want to restore to the point before you sent this message:
 *     │ <the message>
 *     The conversation will be forked.
 *     The code will be unchanged.
 *     ❯ 1. Restore conversation
 *       2. Summarize from here
 *       3. Summarize up to here
 *       4. Never mind
 *
 * "Live", as opposed to transcript text that merely quotes a screen, is the
 * safety-prompt test: no composer line appears below the block. Exported for
 * tests.
 */
export function viewportShowsRewindMenu(viewport: readonly string[]): boolean {
  const titleRow = lastMatchingRow(viewport, REWIND_TITLE);
  if (titleRow === -1) return false;
  return rewindListIsLive(viewport, titleRow) || rewindConfirmIsLive(viewport, titleRow);
}

/** The account dialog's title, prefix-anchored because it wraps below ~42 columns. */
const ACCOUNT_DIALOG_TITLE = /^\s*This session belongs to\b/;
/** Its first option, the default highlight. */
const ACCOUNT_DIALOG_EXIT = /^\s*(❯\s*)?Exit Claude Code\s*$/;
/** Any of its options, highlighted or not: these rows carry a ❯ that is not the composer's. */
const ACCOUNT_DIALOG_OPTION = /^\s*(❯\s*)?(Exit Claude Code|Change login|Copy to\b)/;

/**
 * Whether Claude Code's "This session belongs to another account" dialog is
 * live on the viewport. Claude Code (verified on 2.1.346) shows it instead of
 * running a `--resume` of a conversation that was started while signed in to
 * another account, after SessionStart{resume} has already fired:
 *
 *     This session belongs to another account
 *
 *     Started as    another account
 *     Logged in as  <login> (<organization>)
 *
 *     ❯ Exit Claude Code
 *       Change login
 *       Copy to <login> (<organization>) and continue
 *
 *     enter to confirm · esc to exit
 *
 * Its default highlight is "Exit Claude Code": a CR exits the process (code 0)
 * and whatever the gateway was delivering is lost. "Copy to … and continue"
 * opens a second dialog asking to share the conversation's history with the
 * other account, which is never the gateway's to answer. Live, as opposed to
 * conversation text that quotes it, means no composer line below its options
 * (an option row's own ❯ is the highlight, not the composer). Exported for tests.
 */
export function viewportShowsAccountDialog(viewport: readonly string[]): boolean {
  const titleRow = lastMatchingRow(viewport, ACCOUNT_DIALOG_TITLE);
  if (titleRow === -1) return false;
  const exitRow = lastMatchingRow(viewport, ACCOUNT_DIALOG_EXIT, titleRow + 1);
  if (exitRow === -1) return false;
  return !viewport.slice(exitRow + 1).some((line) => CLAUDE_INPUT_LINE.test(line) && !ACCOUNT_DIALOG_OPTION.test(line));
}

/** How often a resumed turn looks for the account dialog until its prompt is running. */
const ACCOUNT_DIALOG_POLL_MS = 500;
/** Interrupts that come from the operator acting on this message: the stop
 *  button, a new message, "send now". Landing on a gateway turn still waiting
 *  behind a turn typed in the terminal, they end the wait and leave the PTY —
 *  and the operator's turn in it — alone. Every other kill reason (reset,
 *  delete, fork, engine switch, restart, shutdown, workflow stop) tears the PTY
 *  down as it always did. */
const WAIT_ONLY_INTERRUPTS = new Set([USER_STOP_INTERRUPTION_REASON, USER_MESSAGE_INTERRUPTION_REASON]);

/**
 * Whether real work is in flight, and so missing-Stop recovery must hold off.
 *
 * A turn blocked on a safety prompt is the one case where a non-zero tool count
 * does NOT mean work is happening: PreToolUse fires, THEN the CLI sits on a
 * dialog nobody is there to answer. Counting that as busy suppressed the stall
 * backstop forever — sessions pinned at status:"running" for hours (one observed
 * at 9h26m) instead of failing after 15 minutes. Exported for tests.
 */
export function recoveryBlockedByWork(
  activeTools: number,
  blockedOnPermission: boolean,
  upstreamActive: boolean,
): boolean {
  return (activeTools > 0 && !blockedOnPermission) || upstreamActive;
}

/** Warm-PTY submit confirmation. The CR that submits a bracketed paste is not
 *  guaranteed to land — the TUI discards keypresses while it is busy, and
 *  backticking attachment paths only removes the one trigger we characterised
 *  (image auto-attach). When the CR is lost the text strands in the composer and
 *  the turn never starts. UserPromptSubmit is the CLI's acknowledgement; until it
 *  arrives, re-send the CR.
 *
 *  Retrying is the whole value here: a CR re-sent a second or two later succeeds
 *  where the fixed 150ms one failed. Deciding the prompt is dead is NOT part of
 *  the job — shouldSettleStalledTurn owns that, and a premature verdict would
 *  kill live work. So the window is generous and the outcome is a log line. */
const SUBMIT_CONFIRM_INTERVAL_MS = 1500;
const SUBMIT_CONFIRM_ATTEMPTS = 12;
/** Hooks that prove the pasted prompt is running. SessionStart is excluded on
 *  purpose: the idle spawn that warmed this PTY fires it before the paste. */
export const SUBMIT_ACK_HOOKS = new Set(["UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "StopFailure"]);

/** How long to let the TUI settle before reading the screen back. The prompt is
 *  already drawn when Notification fires, so this only absorbs redraw jitter. */
const PERMISSION_PROMPT_SETTLE_MS = 400;
/** Re-read after answering to confirm the dialog actually cleared. */
const PERMISSION_PROMPT_VERIFY_MS = 1500;
/** Attempts before giving up and leaving the turn to the stall backstop. A
 *  prompt we cannot answer twice is one we do not understand; keystroke spam at
 *  an unrecognised dialog is exactly the failure mode worth avoiding. */
const PERMISSION_PROMPT_MAX_ATTEMPTS = 3;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => { const t = setTimeout(resolve, ms); t.unref?.(); });
}

/** True for the Notification hook that means "the CLI is blocked on a permission
 *  dialog". Verified against claude 2.1.220: notification_type is
 *  "permission_prompt" and it fires ~6s after the PreToolUse for the gated tool.
 *  Other Notification types (idle nudges) must not trip this. */
export function isPermissionPromptNotification(h: HookPayload | Record<string, unknown>): boolean {
  const payload = h as Record<string, unknown>;
  return payload.hook_event_name === "Notification"
    && payload.notification_type === "permission_prompt";
}

/** Moved to shared/skill-commands.ts so the turn preflight can ask it too; re-exported for callers here. */
export { isNativeClaudeCommand };

/** Per-session bookkeeping for the turn currently in flight. Everything here is
 *  in-memory and lives exactly as long as run() is pending, which is also exactly
 *  the window in which the gateway's 5s heartbeat is asserting status:"running".
 *  turnProgress() reads it so that assertion can be checked instead of trusted. */
interface ActiveTurn {
  resolver: TurnResolver;
  /** A hook of this turn's own other than SessionStart has arrived: the process
   *  is running the turn, so it is past any dialog it could have opened at start. */
  runningOwnTurn?: boolean;
  /** The process serving the turn was started by it (a cold spawn or a
   *  respawn), so it may still open a start-up dialog. A warm PTY was checked
   *  for one before the paste, and cannot open one now. */
  startedByTurn?: boolean;
  onStream?: (d: StreamDelta) => void;
  boundProc?: pty.IPty;
  /** Suppresses auto-compaction summaries from leaking into the chat stream. */
  gate?: CompactionStreamGate;
  notes?: ProgressNotes;
  /** Text reached this turn through its hooks, not a stream: the session has no proxy. */
  saidByHook?: boolean;
  /** Tool ids this turn has already reported as `tool_use`. A main-agent call
   *  is reported twice — by the SSE proxy and by its PreToolUse hook, in
   *  either order — and must be streamed (and recorded) once. */
  reportedToolIds?: Set<string>;
  /** Local tool calls in flight (PreToolUse seen, neither PostToolUse nor PostToolUseFailure yet). A long
   *  tool is real work, so a quiet PTY with tools running is NOT a stall. */
  activeTools: number;
  /** Set when the CLI reports it is blocked on one of Claude Code's hardcoded
   *  safety prompts (see claude-permission-prompt.ts). Load-bearing for the
   *  stall backstop: PreToolUse fires BEFORE the prompt, so activeTools is
   *  non-zero and a blocked turn is otherwise indistinguishable from a
   *  long-running tool — which is exactly why these hung forever instead of
   *  settling after 15 minutes. */
  blockedOnPermissionAt?: number;
  /** Guards the auto-approve retry loop against re-entry from a repeated hook. */
  approvingPermission?: boolean;
  startedAt: number;
  /** Last hook of any kind — proof of life independent of PTY redraw noise. */
  lastHookAt: number;
  /** Set once the CLI acknowledges the prompt. False forever = swallowed submit. */
  promptSubmitted: boolean;
  /** Warm-PTY turn under the UserPromptSubmit gate (see TurnResolverOpts). */
  gated?: boolean;
  /** Claude-native command: fires no UserPromptSubmit of its own. */
  native?: boolean;
  /** UserPromptSubmit hooks seen live while this turn ran. The first one of a
   *  non-native turn is its own (argv and pasted prompts both fire one —
   *  verified on 2.1.283); any other is somebody typing in the terminal. */
  promptSubmitsSeen?: number;
  /** Someone typed a prompt into the terminal while this turn ran. Claude Code
   *  queues it behind this turn (or folds it in), so after this turn settles a
   *  terminal turn may be starting. */
  terminalPromptQueued?: boolean;
  /** The paste is held behind a background re-invocation. */
  holdingPaste?: boolean;
  /** A held session's turn: its process takes the one message it was started with, so it takes no steer. */
  held?: boolean;
  /** Stops the submit-confirmation retry loop; called when the turn settles. */
  cancelSubmitConfirm?: () => void;
  /** This turn's transcript, as any of its hooks reports it. */
  transcriptPath?: string;
  /** The session runs on another host: its transcript is not readable here. */
  remote?: boolean;
  /** The tool calls this turn has running in the foreground. */
  foreground: ForegroundCalls;
  /** Foreground calls Claude Code moved to the background, by tool call id: what a soft interrupt reports. */
  movedToBackground: Map<string, BackgroundedWork>;
  /** Lines the turn's prompt takes in the composer, for emptying it should Esc put the prompt back there. */
  promptLines: number;
  /** What the turn's result tells the operator: attachments a remote host was not given. */
  notices?: string[];
  /** Inputs handed to this turn with steer() whose fate is not yet known. */
  steers?: SteerInFlight[];
  /** Inputs waiting for the turn to be between two tool calls (steer with `betweenCalls`). */
  waitingInputs?: WaitingInput[];
  /** Such an input is being typed in, with the hook of the call that just ended held until Claude Code has it. */
  handingOver?: boolean;
  /** The calls of the message the model wrote last. */
  callsInMessage: CallsInMessage;
  /** Watches this turn's transcript for the entries that show it took a steered input in. */
  steerWatch?: { offset: number; taken: string[]; timer: NodeJS.Timeout };
  /** The model has written something of this turn that Esc would keep: streamed text, a tool call, or a tool result.
   *  Before that, Esc takes the turn's own prompt back out of the conversation (verified on 2.1.331: cut during the
   *  first second or two, the resumed session no longer knows it), so no cut is made. Set only by the turn's own
   *  events, never by a background re-invocation's or a held paste's. */
  producedOutput?: boolean;
  /** Callers of interruptAtToolBoundary waiting for the turn to have no call running; each is run after every hook and when the turn ends. */
  boundaryWatchers?: Set<() => void>;
}

/** An input that is typed in once no tool call of the turn is running. */
interface WaitingInput {
  prompt: string;
  stillWanted: () => boolean;
  finish: (outcome: SteerOutcome | Promise<SteerOutcome>) => void;
}

/** How long the hook of the call that just ended is held for an input to be typed in and accepted. Claude Code gives
 *  a hook 60 s. Past this the turn goes on, and the input is settled like any other (settleSteers). */
const HAND_OVER_HOLD_MS = 10_000;

/** One input handed to a running turn (see InteractiveClaudeEngine.steer). */
interface SteerInFlight {
  /** promptFingerprint of the pasted text: what its UserPromptSubmit and its transcript entry are matched by. */
  needle: string;
  /** The text typed in. */
  text: string;
  /** Lines the composer holds while the text is unsent, for clearing it. */
  lines: number;
  /** Claude Code accepted the message: its UserPromptSubmit fired. It fires when the message is sent
   *  and queued, not when the model reads it. */
  acknowledged: boolean;
  /** The submit CR has been written: the message may be in even if its UserPromptSubmit has not arrived. */
  submitted: boolean;
  /** How many taken-in prompts the transcript watch had seen when this input was sent: only later ones are its. */
  takenFrom: number;
  /** Typed in between two tool calls, with the ended call's hook held. */
  betweenCalls: boolean;
  cancelSubmit: () => void;
  /** Ends the hand-over with its outcome, once. */
  finish: (outcome: SteerOutcome) => void;
  done: boolean;
}

/** How long, after a turn ends, a message whose submit was written is waited for to be acknowledged. */
const STEER_ACK_GRACE_MS = 1500;

/** How often a handed-over input is looked for in the turn's transcript. */
const STEER_FOLD_POLL_MS = 400;

/** Optional submit acknowledgement probe for pasteAndSubmit. Supplied by the
 *  gateway-driven warm-PTY path, where an unsubmitted prompt is an invisible hang;
 *  omitted for raw WS input, where a human is at the keyboard and can press Enter. */
export interface SubmitConfirmation {
  /** True once the CLI acknowledged the prompt (UserPromptSubmit or any in-turn hook). */
  submitted: () => boolean;
  /** True while the CLI is demonstrably doing real work — an upstream request in
   *  flight or a local tool running.
   *
   *  Both the retry and the give-up must pause on this. Claude Code QUEUES a
   *  pasted prompt behind a turn already running (a human typing in the CLI/xterm
   *  view, say). On 2.1.283 a queued prompt's UserPromptSubmit fires at once, but
   *  a busy TUI can also drop the CR, and while work is in flight the two are
   *  hard to tell apart: without this gate we would spray CRs at a busy TUI and
   *  then report a healthy turn as lost. */
  busy?: () => boolean;
  /** Consulted immediately before the first CR and before every re-sent one.
   *  Return true to write that CR nowhere and hand off to `onUnconfirmed`: the
   *  screen is in a state where a CR confirms something other than the prompt —
   *  Claude Code's Esc Esc Rewind menu, which takes Enter as "confirm rewind"
   *. Async because the reader takes the PTY snapshot's write queue,
   *  and it may open in the 150ms after the paste or between retries, so it has
   *  to be re-read each time. Omitted where no screen can claim the composer. */
  abortSubmit?: () => Promise<boolean>;
  /** Called before each re-sent CR. */
  onRetry?: (attempt: number) => void;
  /** Called when the retries are exhausted and the prompt is still unacknowledged.
   *  Never settles the turn (that verdict is shouldSettleStalledTurn's): run()
   *  uses it to redeliver the prompt by respawning (JIN-3). */
  onUnconfirmed?: (attempts: number) => void;
  /** Test overrides. */
  intervalMs?: number;
  attempts?: number;
}

/** Bracketed-paste `text` into a PTY then submit with CR after a 150ms beat.
 *  Phase 0 finding: bracketed-paste does NOT neutralize a leading /, @, or ! —
 *  they still trigger the slash-command / mention / bash-mode handlers and the
 *  turn is never submitted. neutralizeForPaste() prepends a space for mentions,
 *  bash-mode, and hundredfold-skill slash commands, while letting engine-native commands
 *  (/compact, /clear, /model, …) pass through raw so the TUI actually runs them.
 *  Shared by injectPrompt() (warm-PTY first turn) and writeStdin() (raw WS input).
 *
 *  Pass `confirm` to make the submit verified rather than assumed: the CR is
 *  re-sent until the CLI acknowledges the prompt, and `onUnconfirmed` fires if it
 *  never does. Backticking attachment paths (below) removes the known trigger for
 *  a swallowed CR; this covers the ones we have not characterised — a large paste
 *  into a TUI mid-redraw, or one near auto-compact. Returns a cancel function —
 *  the caller MUST call it when the turn settles (see the cancellation note). */
/**
 * Compose the "Attached files:" suffix, with every path wrapped in backticks.
 *
 * The backticks are load-bearing, not cosmetic. Claude Code's TUI scans
 * bracketed-paste text for tokens resolving to an existing IMAGE file and, on a
 * hit, enters an async "Pasting…" state while it reads and base64-encodes the
 * file into an `[Image #N]` chip. Keypresses are discarded while that state is
 * active — including pasteAndSubmit's submit CR, which fires on a fixed 150ms
 * timer. Any real screenshot takes longer than 150ms to encode, so the CR is
 * swallowed and the turn hangs forever: text sits in the input box, no spinner,
 * no error, no Stop hook.
 *
 * Verified against a live PTY (claude 2.1.220): a 5.8MB PNG hangs at 150ms and
 * submits at 400ms; the same path in backticks submits at 150ms every time.
 * Newlines are irrelevant — a zero-newline prompt with a real image path hangs,
 * and a three-newline prompt with a non-existent path submits.
 *
 * Backticks stop the path from being auto-attached, so there is no async state
 * to race. The model resolves the path with Read (which renders images), which
 * is already how the cold/argv path behaves — argv prompts never traverse the
 * TUI paste handler, so warm and cold now agree.
 */
export function buildAttachmentSuffix(attachments: readonly string[]): string {
  return "\n\nAttached files:\n" + attachments.map((a) => `- \`${a}\``).join("\n");
}

/** Keep bare image paths out of Claude Code's async paste-to-attachment path. */
export function neutralizeImagePathsForPaste(text: string): string {
  return text.replace(
    /(^|[\s(\[])(~?\/[^\s`'"]+\.(?:png|jpe?g|gif|webp|bmp|svg))(?=$|[\s)\]])/gi,
    (_match, prefix: string, imagePath: string) => `${prefix}\`${imagePath}\``,
  );
}

export function pasteAndSubmit(
  proc: Pick<pty.IPty, "write">,
  text: string,
  confirm?: SubmitConfirmation,
): () => void {
  const payload = neutralizeForPaste(withoutControls(text));
  proc.write(`\x1b[200~${payload}\x1b[201~`);
  let retryTimer: NodeJS.Timeout | undefined;
  let cancelled = false;
  const stopRetries = () => {
    if (retryTimer) clearInterval(retryTimer);
    retryTimer = undefined;
  };
  const startRetries = () => {
    if (!confirm || cancelled) return;
    const maxAttempts = confirm.attempts ?? SUBMIT_CONFIRM_ATTEMPTS;
    const intervalMs = confirm.intervalMs ?? SUBMIT_CONFIRM_INTERVAL_MS;
    let attempt = 0;
    const sendCr = () => {
      if (cancelled) return;
      attempt += 1;
      confirm.onRetry?.(attempt);
      proc.write("\r");
    };
    const tick = () => {
      if (cancelled) return;
      if (confirm.submitted()) { stopRetries(); return; }
      // Real work in flight: the prompt is queued, not lost. Hold the loop open
      // without spending an attempt — neither retrying nor reporting is correct
      // while the CLI is demonstrably busy.
      if (confirm.busy?.()) return;
      if (attempt >= maxAttempts) { stopRetries(); confirm.onUnconfirmed?.(attempt); return; }
      if (!confirm.abortSubmit) { sendCr(); return; }
      // Reading the screen is async, and the interval must not fire a CR while
      // the read is in flight (that CR is the thing being guarded against). Stop
      // the fixed cadence, check, then resume it. A skipped tick is harmless:
      // the loop is already inside its generous retry window.
      stopRetries();
      const resume = () => {
        if (cancelled) return;
        retryTimer = setInterval(tick, intervalMs);
        retryTimer.unref?.();
      };
      void confirm.abortSubmit().then((blocked) => {
        if (cancelled) return;
        if (blocked) { stopRetries(); confirm.onUnconfirmed?.(attempt); return; }
        // State can move during the read: a UserPromptSubmit that lands now
        // means the prompt is already in, and `busy` means real work is in
        // flight. Sending the CR either way types into a composer that may hold
        // the operator's own text, so re-check before writing.
        if (confirm.submitted()) { stopRetries(); return; }
        if (confirm.busy?.()) { resume(); return; }
        sendCr();
        resume();
      }).catch(() => {
        // The probe fails open itself (screenMatches swallows a read error), so
        // this is a contract backstop, not a second policy. Fall back to the
        // normal path rather than respawning on a screen we did not misread.
        if (cancelled) return;
        sendCr();
        resume();
      });
    };
    retryTimer = setInterval(tick, intervalMs);
    retryTimer.unref?.();
  };
  const submitTimer = setTimeout(() => {
    if (cancelled) return;
    // Re-check between the paste and the first CR: the menu can open in this
    // 150ms beat, and a CR at it confirms the rewind instead of the message.
    if (!confirm?.abortSubmit) {
      proc.write("\r");
      startRetries();
      return;
    }
    void confirm.abortSubmit().then((blocked) => {
      if (cancelled) return;
      if (blocked) { confirm.onUnconfirmed?.(0); return; }
      proc.write("\r");
      startRetries();
    }).catch(() => {
      // Same contract backstop as the retry tick: fail open, normal path.
      if (cancelled) return;
      proc.write("\r");
      startRetries();
    });
  }, 150);
  // Cancellation is not optional: a turn that settles for any other reason (user
  // interrupt, PTY death, engine switch) must stop this loop, or it would keep
  // writing CRs into a PTY that now belongs to a DIFFERENT turn — submitting
  // whatever that turn's composer happens to hold.
  return () => {
    cancelled = true;
    clearTimeout(submitTimer);
    stopRetries();
  };
}

/** The Claude Code a local session runs, for what its build is asked; none for a remote session, which builds its own settings on its host. */
function localClaudeBin(opts: Pick<EngineRunOpts, "bin"> & Parameters<typeof isRemoteTarget>[0]): string | undefined {
  return isRemoteTarget(opts) ? undefined : resolveBin("claude", opts.bin);
}

export class InteractiveClaudeEngine implements InterruptibleEngine, BoundaryInterruptibleEngine, SteerableEngine, SoftInterruptibleEngine, PtyViewEngine, BackgroundTasksSource {
  readonly supportsQuick = true;
  name = "claude" as const;
  /** Active turn resolvers keyed by Hundredfold session id. `boundProc` is the specific
   *  PTY serving this turn (captured at spawn / warm-reuse). A PTY's onExit only
   *  interrupts the active resolver when it IS that bound proc — so a stale PTY
   *  released by a kill->respawn race can't poison the freshly-started turn.
   *  `onStream` is the current turn's delta callback; the per-PTY SSE proxy routes
   *  parsed events here (a PTY outlives its turn, so the proxy looks this up live). */
  private active = new Map<string, ActiveTurn>();
  /** Sessions with an in-flight async idle-spawn (proxy.start awaited) — prevents
   *  a second ensureIdleSpawn from racing in a duplicate PTY during that gap. */
  private idleSpawning = new Set<string>();
  /** Per-session PTY output streams (scrollback ring buffer + live subscribers).
   *  Survives PTY respawn. */
  private streams: PtyStreamManager;
  /** Each PTY's newest raw output, kept for a start failure's message. */
  private readonly outputTails = new WeakMap<pty.IPty, { text: string }>();
  /** Last terminal geometry reported by the client per session. Used to spawn
   *  follow-up PTYs at the correct dimensions when a turn comes in after the
   *  warm PTY was reaped — otherwise spawn() falls back to 120×40 and the TUI
   *  text body is locked in at the wrong width. Intentionally survives PTY
   *  release (its job is to size the NEXT spawn); growth is bounded by setCapped. */
  private lastGeom = new Map<string, { cols: number; rows: number }>();
  private lastOutputAt = new Map<string, number>();
  /** Counts what a session spends with no turn running. */
  private betweenTurns: BetweenTurns;
  private ledger?: SpendLedger;
  /** Per session, where its Claude Code last ran and the transcript its hooks last
   *  named. Outlives the PTY, whose last spend is counted after it has gone.
   *  Growth is bounded by setCapped. */
  private spendSources = new Map<string, Partial<Pick<SpendSource, "launch" | "transcriptPath">>>();
  /** sessions where Claude Code is running a background re-invocation
   *  that started while no gateway turn owned the session. Opened by its
   *  `<task-notification>` UserPromptSubmit, closed by the next Stop/StopFailure.
   *  While a turn runs, its resolver tracks this instead. */
  private backgroundReruns = new Set<string>();
  /** sessions with a turn typed into the terminal in progress, keyed to
   *  when it was seen starting. Opened by a UserPromptSubmit no gateway turn
   *  owns, closed by its Stop/StopFailure or by TERMINAL_TURN_QUIET_MS silence. */
  private terminalTurns = new Map<string, number>();
  /** Inputs handed to a turn that ended before their submit was acknowledged, by session: their
   *  acknowledgement may still arrive (see settleSteers). */
  private lateSteers = new Map<string, SteerInFlight[]>();
  /** Soft interrupts in progress, so a second call joins the first instead of sending Esc twice (Esc Esc opens Rewind). */
  private softInterrupts = new Map<string, Promise<SoftInterruptOutcome>>();
  /** Gateway turns waiting for a terminal turn to finish; calling it aborts. */
  private terminalWaits = new Map<string, (reason: string) => void>();
  /** Sessions whose daemon-held background session is being stopped before the
   *  turn runs again. No turn is active then, so kill() records the interrupt here. */
  private backgroundStops = new Map<string, { reason?: string }>();
  private terminalWaitStartedAt = new Map<string, number>();
  private terminalWaitCb?: (sessionId: string, waiting: boolean) => void;
  /** Model/effort the live PTY was spawned with, per session. `--model`/`--effort`
   *  apply only at spawn, so a mid-chat switch must cold-respawn rather than reuse
   *  the warm PTY (which would keep running the old model). So does the Claude
   *  profile (`profileKey`: a local profile's key, or a remote launch's directory on its host): a session moved onto another
   *  account and back must not keep answering in the other account's process. */
  private spawnParams = new Map<string, { model?: string; effortLevel?: string; appendApplied?: boolean; profileKey?: string | null; companyTools?: boolean }>();
  /** Sessions with a post-failure recovery listener armed (turn settled as an
   *  API error, but the CLI may still finish — a late Stop supersedes). */
  private lateRecovery = new Map<string, { timer: NodeJS.Timeout }>();
  /** Post-settle background work per session: the CLI's SSE proxy still has
   *  upstream requests in flight, or a background Bash monitor, background
   *  sub-agent or background re-run is open, after the Stop hook settled the
   *  turn. `emitted` tracks whether the gateway was told, so a cleared (null)
   *  notification is only sent when there's something to clear. */
  private bgActivity = new Map<string, {
    info: UpstreamActivityInfo;
    clearTimer?: NodeJS.Timeout;
    emitted: boolean;
    /** The last emission reported background sub-agents or a re-run. */
    emittedDiscreteWork?: boolean;
  }>();
  /** Background tasks per session, by task id: background Bash and Monitors (`activeMonitors`) and
   *  sub-agents launched by a top-level Agent/Task call that returned async (`backgroundAgents`).
   *  Each ends with the task notification announcing it, a TaskStop, a TaskOutput that found it
   *  finished, or (a Monitor) its timeout notice or, failing that, its deadline, which re-emits. */
  private taskStore = new BackgroundTaskStore((hundredfoldSessionId) => this.publishBackgroundState(hundredfoldSessionId));
  private backgroundSilenceTimers = new Map<string, NodeJS.Timeout>();
  private backgroundActivityCb?: (hundredfoldSessionId: string, info: UpstreamActivityInfo | null) => void;
  private lostBackgroundTasksCb?: (hundredfoldSessionId: string, tasks: BackgroundTaskWait[], cause: LostBackgroundCause) => void;
  /** Sessions whose PTY kill() is releasing, and why: stopped on purpose, or moved to another account
   *  or engine. The background tasks that die with it are reported with that cause. Held only for the release. */
  private deliberateReleases = new Map<string, Exclude<LostBackgroundCause, "ended">>();
  /** killAll ran: the gateway is shutting down, and the restart record owns what dies with it. */
  private shuttingDown = false;
  /** Test override for the post-settle clear quiet window (default 10s). */
  backgroundClearQuietMs = BACKGROUND_CLEAR_QUIET_MS;
  /** Test override for the background silence backstop (default 30m). */
  backgroundSilenceMs = BACKGROUND_SILENCE_MS;

  /** Answer Claude Code's hardcoded safety prompts automatically. On by default:
   *  a gateway PTY has no keyboard, so the alternative is a wedged session. Set
   *  `engines.claude.autoApproveSafetyPrompts: false` to leave them for a human
   *  in the CLI/xterm view instead — the turn then fails via the stall backstop
   *  rather than hanging, which is the other half of this fix. */
  readonly autoApproveSafetyPrompts: boolean;

  /** Live readers rather than captured values: config.yaml hot-reloads, and a
   *  remote block edited while the daemon runs must take effect on the next
   *  spawn rather than at the next restart. */
  private readRemoteConfig: () => RemoteExecutionConfig | undefined;
  private readGatewayPort: () => number;
  /** `engines.claude.thinkingSummaries`, read live: whether a local session asks Claude Code for readable thinking, which the chat shows. */
  private readThinkingSummaries: () => boolean;
  /** `engines.claude.disableSubagents`, read live on every spawn. Absent means on. */
  private readDisableSubagents: () => boolean;

  constructor(
    private lifecycle: PtyLifecycleManager,
    private hookRegistry: HookRegistry,
    opts: {
      autoApproveSafetyPrompts?: boolean;
      remote?: () => RemoteExecutionConfig | undefined;
      gatewayPort?: () => number;
      thinkingSummaries?: () => boolean;
      disableSubagents?: () => boolean;
      ledger?: SpendLedger;
    } = {},
  ) {
    this.ledger = opts.ledger;
    this.betweenTurns = new BetweenTurns({
      busy: (id) => this.hasUnsettledWork(id),
      settle: (source, since) => this.countBetweenTurns(source, since),
    });
    this.autoApproveSafetyPrompts = opts.autoApproveSafetyPrompts ?? true;
    this.readRemoteConfig = opts.remote ?? (() => undefined);
    this.readGatewayPort = opts.gatewayPort ?? (() => 0);
    this.readThinkingSummaries = opts.thinkingSummaries ?? (() => true);
    this.readDisableSubagents = opts.disableSubagents ?? (() => true);
    this.streams = new PtyStreamManager("PTY", (id) => this.lifecycle.getWarm(id) !== undefined);
    // Purge per-PTY bookkeeping whenever the session's PTY is released (kill,
    // LRU eviction, sweep reap, cold respawn) so these maps don't grow forever
    // in a long-running daemon. Both are meaningful only while a PTY is live and
    // are repopulated on the next spawn. lastGeom is NOT purged here — see above.
    // Every hook, claimed or not: notices turns typed into the terminal,
    // background re-invocations and the background tasks a turn launches.
    this.hookRegistry.tap?.((id, h) => this.observeSpend(id, h));
    this.hookRegistry.tap?.((id, h) => this.observeHook(id, h));
    this.hookRegistry.tap?.((id, h) => this.observeBackgroundWork(id, h));
    this.lifecycle.onRelease((id) => {
      this.lastOutputAt.delete(id);
      this.terminalTurns.delete(id);
      this.backgroundReruns.delete(id);
      this.spawnParams.delete(id);
      // The PTY (and its SSE proxy) died — any in-flight counts are moot, and
      // the background tasks it was running died with it.
      this.reportLostBackgroundTasks(id);
      this.clearBackground(id);
      this.betweenTurns.wake(id);
    });
  }

  /** Single-registration callback for post-settle background activity. `info` is
   *  the live in-flight snapshot; `null` means cleared (quiet for
   *  backgroundClearQuietMs, or the session's PTY was released). Never fires
   *  while a run() is in flight for the session — the turn is already "running";
   *  only post-settle activity matters. */
  onBackgroundActivity(cb: (hundredfoldSessionId: string, info: UpstreamActivityInfo | null) => void): void {
    this.backgroundActivityCb = cb;
  }

  /**
   * Read the pending safety dialog off the terminal and answer it.
   *
   * Reading the screen (rather than trusting the hook) is the point: the
   * Notification payload says only "Claude needs your permission" — not which
   * dialog, nor what its options are. The parser refuses anything it does not
   * fully recognise, so an unfamiliar dialog stalls the turn instead of being
   * answered blind. `blockedOnPermissionAt` stays set on every failure path, so
   * whatever we decline to answer still reaches the stall backstop.
   */
  private async answerPermissionPrompt(sessionId: string, entry: ActiveTurn, attempt = 1): Promise<void> {
    if (!this.autoApproveSafetyPrompts) {
      logger.warn(
        `InteractiveClaudeEngine: ${sessionId} is blocked on a Claude Code safety prompt and `
        + `autoApproveSafetyPrompts is off — answer it in the CLI/xterm view or the turn will fail on the stall backstop.`,
      );
      return;
    }
    if (entry.approvingPermission && attempt === 1) return; // a retry owns the loop
    entry.approvingPermission = true;
    try {
      await delay(attempt === 1 ? PERMISSION_PROMPT_SETTLE_MS : PERMISSION_PROMPT_VERIFY_MS);
      if (entry.resolver.isSettled) return;

      const viewport = await this.streams.viewport(sessionId);
      if (!viewport) return;
      const prompt = parsePermissionPrompt(viewport);
      if (!prompt) {
        // Nothing recognisable on screen. Either it cleared (a human answered,
        // or the CLI withdrew it) or we caught a redraw — retry, then stop.
        if (attempt >= PERMISSION_PROMPT_MAX_ATTEMPTS) return;
        return await this.answerPermissionPrompt(sessionId, entry, attempt + 1);
      }

      const target = chooseApproval(prompt);
      if (!target) {
        logger.warn(
          `InteractiveClaudeEngine: ${sessionId} is blocked on a safety prompt with no unambiguous approval `
          + `option (${prompt.options.map((o) => o.label).join(" / ")}) — leaving it for a human.`,
        );
        return;
      }

      const proc = entry.boundProc;
      if (!proc) return;
      logger.warn(
        `InteractiveClaudeEngine: auto-approving Claude Code safety prompt for ${sessionId} `
        + `(attempt ${attempt}, reason: ${prompt.reason ?? "unstated"}, answering "${target.label}")`,
      );
      for (const key of keystrokesToSelect(prompt.selectedPosition, target.position)) proc.write(key);

      // Verify rather than assume. If the dialog is still up the keystrokes did
      // not land (TUI busy, mid-redraw) and the next attempt re-sends them.
      if (attempt < PERMISSION_PROMPT_MAX_ATTEMPTS) {
        return await this.answerPermissionPrompt(sessionId, entry, attempt + 1);
      }
      logger.warn(
        `InteractiveClaudeEngine: safety prompt for ${sessionId} still on screen after `
        + `${PERMISSION_PROMPT_MAX_ATTEMPTS} attempts — leaving it to the stall backstop.`,
      );
    } catch (err) {
      logger.warn(
        `InteractiveClaudeEngine: failed to auto-approve safety prompt for ${sessionId}: `
        + `${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      if (attempt === 1) entry.approvingPermission = false;
    }
  }

  onRuntimeActivity(cb: (hundredfoldSessionId: string, info: UpstreamActivityInfo | null) => void): void {
    this.onBackgroundActivity(cb);
  }

  /** Single registration: a session's Claude Code process ended (it exited, was
   *  evicted as idle, or was respawned) while background tasks it launched were
   *  still running. Claude Code never announces those tasks' ends, so nothing
   *  would re-invoke the model; the gateway asks the session to carry on, or
   *  keeps the tasks for its next turn. `cause`: `stopped` (a kill, or the gateway
   *  shutting down) and `moved` (a kill that handed the session to another account or
   *  engine) are not woken but not forgotten; `ended` is any other release. */
  onLostBackgroundTasks(cb: (hundredfoldSessionId: string, tasks: BackgroundTaskWait[], cause: LostBackgroundCause) => void): void {
    this.lostBackgroundTasksCb = cb;
  }

  /** The session's PTY is being released: report the background tasks still
   *  open, which die with it. */
  private reportLostBackgroundTasks(hundredfoldSessionId: string): void {
    const tasks = this.taskStore.list(hundredfoldSessionId);
    if (tasks.length === 0) return;
    const cause: LostBackgroundCause = this.shuttingDown ? "stopped" : this.deliberateReleases.get(hundredfoldSessionId) ?? "ended";
    logger.warn(
      `InteractiveClaudeEngine: ${hundredfoldSessionId}'s Claude Code process ended with ${tasks.length} background task(s) `
      + `still running (${tasks.map((task) => task.id).join(", ")}): `
      + (cause === "ended" ? "reporting them so the session can be asked to carry on" : `it was ${cause === "moved" ? "moved to another account or engine" : "stopped on purpose"}, so the session is not asked to carry on`),
    );
    this.lostBackgroundTasksCb?.(hundredfoldSessionId, tasks, cause);
  }

  /** Per-PTY SSE proxy reported an in-flight change. Always record it (counts
   *  must stay truthful across the run boundary); emission is gated downstream. */
  private handleUpstreamActivity(hundredfoldSessionId: string, info: UpstreamActivityInfo): void {
    const st = this.bgActivity.get(hundredfoldSessionId);
    // A hook may have moved lastActivityAt past the proxy's own clock.
    const merged = { ...info, lastActivityAt: Math.max(info.lastActivityAt, st?.info.lastActivityAt ?? 0) };
    if (!st) this.bgActivity.set(hundredfoldSessionId, { info: merged, emitted: false });
    else st.info = merged;
    // Only requests with tools: those without are Claude Code's own asides, which no transcript records.
    if ((info.activeAgents ?? 0) > 0) this.noteBetweenTurns(hundredfoldSessionId);
    this.maybeEmitBackground(hundredfoldSessionId);
  }

  /** Track the installed Claude CLI's observed background-task lifecycle. A
   *  top-level PostToolUse Bash returns backgroundTaskId when launch succeeds,
   *  and a top-level Agent/Task call run in the background returns
   *  `status: "async_launched"` with its agentId (verified on 2.1.283). TaskStop
   *  PostToolUse carries the stopped id in tool_input when termination
   *  succeeds; TaskOutput reports a task's status when it is read. Background
   *  calls made inside Task subagents carry agent_id: the subagent waits on
   *  them itself, so they are not the session's. */
  private handleBackgroundMonitorHook(hundredfoldSessionId: string, hook: HookPayload): void {
    if (hook.hook_event_name !== "PostToolUse") return;
    const input = hook.tool_input && typeof hook.tool_input === "object" && !Array.isArray(hook.tool_input)
      ? hook.tool_input as Record<string, unknown>
      : undefined;
    const response = hook.tool_response && typeof hook.tool_response === "object" && !Array.isArray(hook.tool_response)
      ? hook.tool_response as Record<string, unknown>
      : undefined;
    const launched = launchedBackgroundTask(hook, Date.now());

    if (launched) {
      if (this.taskStore.add(hundredfoldSessionId, launched)) this.publishBackgroundState(hundredfoldSessionId);
    } else if (hook.tool_name === "TaskStop" && typeof input?.task_id === "string") {
      this.dropBackgroundMonitors(hundredfoldSessionId, [input.task_id]);
    } else if (hook.tool_name === "TaskOutput") {
      // A task read to completion may never be announced by a notification.
      const task = response?.task && typeof response.task === "object" ? response.task as Record<string, unknown> : undefined;
      if (typeof task?.task_id === "string" && typeof task.status === "string" && !UNFINISHED_TASK_STATUSES.has(task.status)) {
        this.dropBackgroundMonitors(hundredfoldSessionId, [task.task_id]);
      }
    }
  }

  /** Forget background tasks that ended — stopped with TaskStop, or finished on
   *  their own and announced by a task-notification. Covers background Bash
   *  tasks, Monitors and background sub-agents alike; unknown ids (tasks a
   *  subagent launched) are ignored. */
  private dropBackgroundMonitors(hundredfoldSessionId: string, taskIds: string[]): void {
    if (this.taskStore.drop(hundredfoldSessionId, taskIds)) this.publishBackgroundState(hundredfoldSessionId);
  }

  /** What the session is waiting on in the background, for the "waiting on" view. */
  backgroundTasks(hundredfoldSessionId: string): BackgroundTasksReport {
    return {
      tasks: this.taskStore.list(hundredfoldSessionId),
      ...(this.backgroundReruns.has(hundredfoldSessionId) ? { rerun: { startedAt: null } } : {}),
    };
  }

  /** A background-work fact changed (a task started or ended, a re-run opened
   *  or closed, a background hook arrived): record it as activity and re-emit. */
  private publishBackgroundState(hundredfoldSessionId: string): void {
    const st = this.bgActivity.get(hundredfoldSessionId);
    if (!st) {
      this.bgActivity.set(hundredfoldSessionId, { info: { activeStreams: 0, activeAgents: 0, lastActivityAt: Date.now() }, emitted: false });
    } else {
      st.info = { ...st.info, lastActivityAt: Date.now() };
    }
    this.maybeEmitBackground(hundredfoldSessionId);
  }

  /** The session's background state as reported: the proxy's in-flight counts
   *  plus what the hook stream says is still open. */
  private backgroundSnapshot(hundredfoldSessionId: string, info: UpstreamActivityInfo): UpstreamActivityInfo {
    return {
      ...info,
      activeMonitors: this.taskStore.count(hundredfoldSessionId, "process", "monitor"),
      backgroundAgents: this.taskStore.count(hundredfoldSessionId, "subagent"),
      backgroundRerun: this.backgroundReruns.has(hundredfoldSessionId),
    };
  }

  /** Emit the session's background state if it's post-settle and changed:
   *  any activity emits immediately (cancelling any pending clear); zero
   *  activity arms a quiet-window timer that emits `null` once, only if
   *  activity was previously reported. Suppressed while a run() is in flight. */
  private maybeEmitBackground(hundredfoldSessionId: string): void {
    const st = this.bgActivity.get(hundredfoldSessionId);
    if (!st) return;
    const info = this.backgroundSnapshot(hundredfoldSessionId, st.info);
    const discreteWork = (info.backgroundAgents ?? 0) > 0 || info.backgroundRerun === true;
    // An open sub-agent or re-run keeps the PTY from being reaped as idle, as
    // an upstream request in flight does: either is work that dies with it.
    this.lifecycle.setRuntimeActive(hundredfoldSessionId, info.activeStreams > 0 || discreteWork);
    // A background Bash or Monitor dies with it too, but may run for days, so it
    // only puts the PTY at the back of the idle cap's queue.
    this.lifecycle.setHoldsBackgroundTasks(hundredfoldSessionId, (info.activeMonitors ?? 0) > 0 || (info.backgroundAgents ?? 0) > 0);
    this.armBackgroundSilence(hundredfoldSessionId, discreteWork);
    if (this.active.has(hundredfoldSessionId)) return; // in-flight turn — already "running"
    if (info.activeStreams > 0 || (info.activeMonitors ?? 0) > 0 || discreteWork) {
      if (st.clearTimer) { clearTimeout(st.clearTimer); st.clearTimer = undefined; }
      st.emitted = true;
      st.emittedDiscreteWork = discreteWork;
      this.backgroundActivityCb?.(hundredfoldSessionId, info);
      return;
    }
    if (!st.emitted) {
      // Reached 0 without ever being reported post-settle — nothing to clear.
      this.bgActivity.delete(hundredfoldSessionId);
      return;
    }
    if (st.emittedDiscreteWork) {
      // The sub-agents and the re-run they woke are done. Say so now, not at
      // the end of the quiet window: a parent woken by the re-run's reply reads
      // this session next, and must not find it still running.
      st.emittedDiscreteWork = false;
      this.backgroundActivityCb?.(hundredfoldSessionId, info);
    }
    if (st.clearTimer) return; // quiet window already armed
    st.clearTimer = setTimeout(() => {
      const cur = this.bgActivity.get(hundredfoldSessionId);
      if (cur !== st) return; // state was recreated/cleared since arming
      cur.clearTimer = undefined;
      const now = this.backgroundSnapshot(hundredfoldSessionId, cur.info);
      if (now.activeStreams > 0 || (now.activeMonitors ?? 0) > 0 || (now.backgroundAgents ?? 0) > 0 || now.backgroundRerun) return;
      this.bgActivity.delete(hundredfoldSessionId);
      this.backgroundActivityCb?.(hundredfoldSessionId, null);
    }, this.backgroundClearQuietMs);
    st.clearTimer.unref?.();
  }

  /** (Re)arm the silence backstop while sub-agents or a re-run are open; every
   *  sign of life passes through maybeEmitBackground and pushes it back. */
  private armBackgroundSilence(hundredfoldSessionId: string, discreteWork: boolean): void {
    const prior = this.backgroundSilenceTimers.get(hundredfoldSessionId);
    if (prior) clearTimeout(prior);
    this.backgroundSilenceTimers.delete(hundredfoldSessionId);
    if (!discreteWork) return;
    const timer = setTimeout(() => {
      this.backgroundSilenceTimers.delete(hundredfoldSessionId);
      if (this.active.has(hundredfoldSessionId)) return; // the turn's end re-arms it
      const st = this.bgActivity.get(hundredfoldSessionId);
      if (st && st.info.activeStreams > 0) {
        this.armBackgroundSilence(hundredfoldSessionId, true); // a request in flight is a sign of life
        return;
      }
      logger.warn(
        `InteractiveClaudeEngine: ${hundredfoldSessionId} background work (${this.taskStore.count(hundredfoldSessionId, "subagent")} sub-agent(s)`
        + `${this.backgroundReruns.has(hundredfoldSessionId) ? ", a re-run" : ""}) silent for ${Math.round(this.backgroundSilenceMs / 60_000)}m `
        + `with no end reported — no longer counting it as running`,
      );
      this.taskStore.clear(hundredfoldSessionId, "subagent");
      this.backgroundReruns.delete(hundredfoldSessionId);
      this.publishBackgroundState(hundredfoldSessionId);
    }, this.backgroundSilenceMs);
    timer.unref?.();
    this.backgroundSilenceTimers.set(hundredfoldSessionId, timer);
  }

  /** A new run() is taking the session: retract any reported background state
   *  (the session is about to be "running") but KEEP the live counts — the proxy
   *  persists across turns, and run()'s finally re-checks them post-settle. */
  private suppressBackground(hundredfoldSessionId: string): void {
    const st = this.bgActivity.get(hundredfoldSessionId);
    if (!st) return;
    if (st.clearTimer) { clearTimeout(st.clearTimer); st.clearTimer = undefined; }
    const wasEmitted = st.emitted;
    st.emitted = false;
    st.emittedDiscreteWork = false;
    if (wasEmitted) this.backgroundActivityCb?.(hundredfoldSessionId, null);
  }

  /** Drop all background state for a session (PTY released / killed), emitting
   *  the cleared notification if activity had been reported. */
  private clearBackground(hundredfoldSessionId: string): void {
    this.lifecycle.setRuntimeActive(hundredfoldSessionId, false);
    this.taskStore.clear(hundredfoldSessionId);
    const silence = this.backgroundSilenceTimers.get(hundredfoldSessionId);
    if (silence) clearTimeout(silence);
    this.backgroundSilenceTimers.delete(hundredfoldSessionId);
    const st = this.bgActivity.get(hundredfoldSessionId);
    if (!st) return;
    if (st.clearTimer) clearTimeout(st.clearTimer);
    this.bgActivity.delete(hundredfoldSessionId);
    if (st.emitted) this.backgroundActivityCb?.(hundredfoldSessionId, null);
  }

  /** Notice from the hook stream that Claude Code is at work with no turn running,
   *  and which transcript it is writing. */
  private observeSpend(hundredfoldSessionId: string, h: HookPayload): void {
    if (typeof h.transcript_path === "string" && h.transcript_path) {
      setCapped(this.spendSources, hundredfoldSessionId, { ...this.spendSources.get(hundredfoldSessionId), transcriptPath: h.transcript_path });
    }
    if (h.hook_event_name !== "SessionStart" && h.hook_event_name !== "Notification") this.noteBetweenTurns(hundredfoldSessionId);
  }

  /** Where the session is spending now, as far as that is known. */
  private spendSource(hundredfoldSessionId: string): SpendSource | undefined {
    const { launch, transcriptPath } = this.spendSources.get(hundredfoldSessionId) ?? {};
    return launch && transcriptPath ? { sessionId: hundredfoldSessionId, launch, transcriptPath } : undefined;
  }

  private noteBetweenTurns(hundredfoldSessionId: string): void {
    const source = this.active.has(hundredfoldSessionId) ? undefined : this.spendSource(hundredfoldSessionId);
    if (source) this.betweenTurns.note(source);
  }

  private noteLaunch(hundredfoldSessionId: string, opts: SessionRemoteTarget & { model?: string; claudeProfile?: ClaudeProfile }): void {
    const { model, remoteHost, remoteUser } = opts;
    const { launch, transcriptPath } = this.spendSources.get(hundredfoldSessionId) ?? {};
    // On another host the path would name nothing, until a hook from there names its own.
    const moved = launch !== undefined && (launch.remoteHost !== remoteHost || launch.remoteUser !== remoteUser);
    setCapped(this.spendSources, hundredfoldSessionId, { launch: { model, remoteHost, remoteUser, account: launchAccount(opts) }, ...(moved ? {} : { transcriptPath }) });
  }

  /** Whether a session with no turn of its own running has more to spend, or a turn whose cost is yet to be recorded. */
  private hasUnsettledWork(hundredfoldSessionId: string): boolean {
    return this.hasActiveUpstream(hundredfoldSessionId)
      || this.hasDiscreteWork(hundredfoldSessionId)
      || this.typedTurnIsWorking(hundredfoldSessionId)
      || this.ledger?.turnOpen(hundredfoldSessionId) === true;
  }

  /** Background work with an announced end: a sub-agent, or the re-run a finished task woke. */
  private hasDiscreteWork(hundredfoldSessionId: string): boolean {
    return this.backgroundReruns.has(hundredfoldSessionId) || this.taskStore.count(hundredfoldSessionId, "subagent") > 0;
  }

  /** Record what a conversation spent since its cost was last counted, or since `since` when it never was. A local one's is
   *  recorded before this returns, so that shutdown can wait for it. Returns whether that is all of it. */
  private countBetweenTurns({ sessionId, launch, transcriptPath }: SpendSource, since: number): Promise<boolean> | boolean {
    const { ledger } = this;
    if (!ledger) return true;
    const conversation = conversationOf(transcriptPath);
    const stored = ledger.mark(sessionId, conversation);
    const from = stored?.mark.from ?? since;
    const record = (read: TurnTranscriptsRead) => {
      const ended = !this.lifecycle.getWarm(sessionId) || this.spendSources.get(sessionId)?.transcriptPath !== transcriptPath;
      const { cost, inFlight } = betweenTurnsCost(read, launch.model, { turnFrom: since, conversation, stored, ended });
      if (cost && !ledger.record(sessionId, { ...cost, ...(launch.model ? { model: launch.model } : {}), ...(launch.account ? { account: launch.account } : {}) })) throw new Error("part of it was counted meanwhile");
      return !inFlight;
    };
    if (isRemoteTarget(launch)) return this.readRemoteTranscripts(launch, transcriptPath, from, () => true).then(record);
    // Most of what Claude Code sends after a turn reaches no transcript, and reading one can take a second.
    return !writtenSince(transcriptPath, since) || record(readTurnTranscripts(transcriptPath, from));
  }

  private hasActiveUpstream(hundredfoldSessionId: string): boolean {
    return (this.bgActivity.get(hundredfoldSessionId)?.info.activeStreams ?? 0) > 0;
  }

  /** Track background work from the hook stream: background tasks launched
   *  and ended at any time, and — while no gateway turn owns the session (a
   *  running turn's resolver does this for itself) — background
   *  re-invocations. A hook from a sub-agent or from an open re-run is a sign
   *  the session is working, so it counts as activity. */
  private observeBackgroundWork(hundredfoldSessionId: string, h: HookPayload): void {
    this.handleBackgroundMonitorHook(hundredfoldSessionId, h);
    // The re-run a notification opens is the announcement that its tasks ended.
    if (isBackgroundReinvocation(h)) {
      const prompt = String(h.prompt);
      // A Monitor's timeout notice ends it, like a status does.
      this.dropBackgroundMonitors(hundredfoldSessionId, [...finishedTaskNotificationIds(prompt), ...this.taskStore.noteMonitorEvents(hundredfoldSessionId, prompt, Date.now())]);
    }
    if (this.active.has(hundredfoldSessionId)) return;
    const rerunWasOpen = this.backgroundReruns.has(hundredfoldSessionId);
    // A notification folded into a typed turn is taken for a re-run too: a
    // typed prompt that is only queued also counts as "open" (its
    // UserPromptSubmit fires at once), so being open does not show it is the
    // one running. The cost is that turn's Stop being read as the re-run's,
    // and the next gateway turn waiting out the quiet backstop (F6).
    if (isBackgroundReinvocation(h)) this.backgroundReruns.add(hundredfoldSessionId);
    else if (endsTurn(h)) this.backgroundReruns.delete(hundredfoldSessionId);
    if (rerunWasOpen || this.backgroundReruns.has(hundredfoldSessionId) || typeof h.agent_id === "string") {
      this.publishBackgroundState(hundredfoldSessionId);
    }
  }

  /**
   * Hold a warm-PTY turn's paste behind a background re-invocation, then
   * behind any turn the operator typed into the terminal meanwhile (observeHook
   * tracks those while the paste is held); either can start while the other is
   * waited out. Stop, a new message or "send now" during
   * the typed-turn wait end only that wait (see kill()).
   */
  private async holdPaste(hundredfoldSessionId: string, handle: PtyHandle, entry: ActiveTurn): Promise<void> {
    const { resolver } = entry;
    entry.holdingPaste = true;
    try {
      while (!resolver.isSettled) {
        if (resolver.awaitingBackgroundRerun) {
          await this.waitForBackgroundRerun(hundredfoldSessionId, handle, entry);
          continue;
        }
        if (!this.terminalTurns.has(hundredfoldSessionId)) return;
        const waitAbort = await this.waitForTerminalTurn(hundredfoldSessionId, resolver);
        if (waitAbort !== undefined && !resolver.isSettled) {
          resolver.interrupt(waitAbort.startsWith("Interrupted") ? waitAbort : `Interrupted: ${waitAbort}`);
        }
      }
    } finally {
      entry.holdingPaste = false;
    }
  }

  /**
   * Hold a warm-PTY turn's paste until the background re-invocation running
   * ahead of it has finished. A prompt pasted into a re-run is queued
   * behind it, or folded into it at the next tool boundary; folded, it gets no
   * reply of its own, only the re-run's. The resolver attributes the re-run's
   * Stop either way; waiting is what keeps the prompt a turn of its own.
   *
   * Ends when the re-run's Stop has arrived and BACKGROUND_RERUN_SETTLE_MS have
   * passed without another starting (Claude Code dequeues a further
   * notification tens of ms after a Stop), when the turn settles (an
   * interrupt), when the PTY is gone, or, if the Stop was lost, once Claude
   * Code has been quiet for BACKGROUND_RERUN_QUIET_MS with nothing in flight.
   * A re-run that goes silent mid-work (a tool left running, a dialog) meets
   * the same stall verdict a running turn would.
   */
  private waitForBackgroundRerun(hundredfoldSessionId: string, handle: PtyHandle, entry: ActiveTurn): Promise<void> {
    const { resolver } = entry;
    logger.info(`InteractiveClaudeEngine: ${hundredfoldSessionId} is running a background re-invocation — holding the gateway turn's prompt until it finishes`);
    const startedAt = Date.now();
    return new Promise((resolve) => {
      const timer = setInterval(() => {
        const now = Date.now();
        if (resolver.isSettled || this.lifecycle.getWarm(hundredfoldSessionId) !== handle) return done();
        if (!resolver.awaitingBackgroundRerun) {
          if (now - (resolver.backgroundRerunEndedAt ?? 0) >= BACKGROUND_RERUN_SETTLE_MS) done();
          return;
        }
        const quietFor = now - Math.max(startedAt, entry.lastHookAt, this.lastOutputAt.get(hundredfoldSessionId) ?? 0);
        if (quietFor >= BACKGROUND_RERUN_QUIET_MS && entry.activeTools === 0 && !this.hasActiveUpstream(hundredfoldSessionId)) {
          logger.warn(`InteractiveClaudeEngine: background re-invocation for ${hundredfoldSessionId} went quiet without a Stop — taking it as finished`);
          resolver.abandonBackgroundRerun();
          return done();
        }
        if (shouldSettleStalledTurn(now - startedAt, quietFor)) {
          resolver.interrupt("Turn stalled: a background re-invocation the prompt was waiting behind never finished");
          return done();
        }
      }, BACKGROUND_RERUN_POLL_MS);
      timer.unref?.();
      // An interrupt ends the wait at once, not on the next poll.
      void resolver.promise.then(done);
      function done() {
        clearInterval(timer);
        resolve();
      }
    });
  }

  /**
   * Deliver a pasted prompt that the warm PTY never took, by respawning the
   * session with it in argv (JIN-3).
   *
   * This is the cold path run() already takes when a warm PTY cannot serve a
   * turn (a model switch, a PTY born without the persona): `--resume` keeps the
   * conversation, and a prompt in argv is submitted by construction, whatever
   * state the old TUI was left in. It is also what an operator's resend did —
   * interrupting the stuck turn got the message through.
   *
   * Only for a prompt that provably never arrived: no UserPromptSubmit of ours,
   * and, where the transcript is on this machine, no copy of the prompt in it
   * since the paste. A prompt that did arrive with its hook lost would otherwise
   * run twice. A turn stopped while this runs spawns and stages nothing.
   */
  private async redeliverByRespawn(
    hundredfoldSessionId: string,
    entry: ActiveTurn,
    opts: EngineRunOpts,
    pastedAt: number,
    registerTurnHooks: () => void,
  ): Promise<void> {
    const { resolver } = entry;
    if (resolver.isSettled || resolver.promptSubmittedAt !== undefined) return;
    if (!isRemoteTarget(opts)) {
      const sid = resolver.sessionId ?? opts.resumeSessionId;
      const transcript = sid ? findSessionTranscript(sid, opts.claudeProfile, opts.cwd) : undefined;
      if (transcript && transcriptHasPromptSince(transcript, pastedAt, opts.prompt)) {
        logger.warn(`InteractiveClaudeEngine: ${hundredfoldSessionId}'s transcript has the prompt though no hook said so — not respawning, which would run it twice. Leaving the turn to the stall backstop.`);
        return;
      }
    }
    // A remote transcript is on the other host, so there the hook is the only
    // evidence: a remote prompt whose UserPromptSubmit hook was lost in transit
    // would run twice. Accepted — a lost hook already breaks that turn's Stop.

    // Unbind first: the old PTY's exit must not interrupt the turn the new one
    // is about to serve (wireProcToStream's identity guard, and the watchdog).
    entry.boundProc = undefined;
    // Its cleanup deletes the settings and MCP files and drops the turn's hook
    // registration; all three are restored below before anything can fire.
    this.lifecycle.releaseSession(hundredfoldSessionId);
    registerTurnHooks();

    let handle: PtyHandle | undefined;
    try {
      const settingsPath = writeClaudeSessionSettings(hundredfoldSessionId, opts.claudeProfile, localClaudeBin(opts), this.readThinkingSummaries() && !isRemoteTarget(opts), !!opts.held);
      if (opts.resolvedMcp && !isRemoteTarget(opts)) {
        opts.mcpConfigPath = writeMcpConfigFile(opts.resolvedMcp, hundredfoldSessionId);
      }
      // Stopped while this ran: spawn nothing — above all, stage nothing on a
      // remote host, where staging repoints the session's hook relay at a
      // tunnel only this spawn would open (see prepareRemote). The lifecycle
      // may already hold the next turn's PTY.
      // Before the spawn, so a SessionStart from the new process cannot land
      // ahead of it: the old process's start says nothing about this one's.
      resolver.newProcess();
      entry.startedByTurn = true;
      entry.runningOwnTurn = false;
      handle = await this.spawn(hundredfoldSessionId, opts, settingsPath, () => resolver.isSettled);
    } catch (err) {
      // Not "Interrupted:" — that reads as a quiet stop downstream, and an
      // undelivered message has to surface.
      resolver.interrupt(`Prompt not delivered: Claude Code did not take it, and respawning failed (${err instanceof Error ? err.message : String(err)})`);
      return;
    }
    if (!handle) return;
    if (resolver.isSettled) {
      // Settled between the spawn and here. Kill only our own PTY.
      handle.kill("SIGTERM");
      return;
    }
    this.lifecycle.adopt(hundredfoldSessionId, handle, { turnRunning: true, hostKey: ptyHostKey(opts) });
    this.lifecycle.turnStarted(hundredfoldSessionId);
    entry.boundProc = (handle as any)._proc as pty.IPty | undefined;
    entry.promptSubmitted = true;
  }

  /** Track turns typed into the terminal from the hook stream. */
  private observeHook(hundredfoldSessionId: string, h: HookPayload): void {
    if (isBackgroundReinvocation(h)) return;
    const event = h.hook_event_name;
    const entry = this.active.get(hundredfoldSessionId);
    // No gateway turn, or one whose paste is still held: a prompt
    // submitted now was typed into the terminal.
    if (!entry || entry.holdingPaste) {
      if (event === "UserPromptSubmit") {
        // The late acknowledgement of an input handed to the turn that just ended:
        // Claude Code runs it as a turn of its own, which the next gateway turn waits for.
        const sent = steerFingerprint(String(h.prompt ?? ""));
        const late = this.lateSteers.get(hundredfoldSessionId)?.filter((s) => !s.acknowledged && sent.includes(s.needle));
        for (const steer of late ?? []) steer.acknowledged = true;
        this.terminalTurns.set(hundredfoldSessionId, Date.now());
        for (const steer of late ?? []) steer.finish("next-turn");
      }
      else if (event === "Stop" || event === "StopFailure") {
        // A background re-run's Stop ends the re-run, not a typed turn queued
        // behind it. Taps run before the turn's listener, so both checks still
        // see the re-run as open when its own Stop arrives.
        const rerunOpen = entry ? entry.resolver.awaitingBackgroundRerun : this.backgroundReruns.has(hundredfoldSessionId);
        if (!rerunOpen) this.terminalTurns.delete(hundredfoldSessionId);
      }
      return;
    }
    // A gateway turn owns the session: every UserPromptSubmit beyond its own is
    // somebody typing in the terminal — cold spawn, warm paste or native
    // command alike.
    if (event === "UserPromptSubmit") {
      // An input the gateway handed to this turn: Claude Code queued it, and it
      // is no terminal turn to wait for (see steer).
      // Claude Code merges messages sent before it submits the first, and an
      // operator's unsent text in the composer: the one prompt then holds each input.
      const sent = steerFingerprint(String(h.prompt ?? ""));
      const steers = entry.steers?.filter((s) => !s.acknowledged && sent.includes(s.needle));
      if (steers?.length) {
        for (const steer of steers) steer.acknowledged = true;
        for (const steer of steers.filter((s) => s.betweenCalls && entry.handingOver)) void this.finishOnceQueued(hundredfoldSessionId, entry, steer);
        return;
      }
      entry.promptSubmitsSeen = (entry.promptSubmitsSeen ?? 0) + 1;
      if (entry.promptSubmitsSeen > (entry.native ? 0 : 1)) entry.terminalPromptQueued = true;
    }
  }

  /** True while one of Claude Code's safety prompts sits at the bottom of the
   *  screen waiting on the operator: silent, but the turn is not over — and it
   *  is not the gateway's to answer or paste into. Conversation text that
   *  merely quotes a dialog does not count (viewportShowsLiveSafetyPrompt). */
  private async screenShowsSafetyPrompt(hundredfoldSessionId: string): Promise<boolean> {
    return this.screenMatches(hundredfoldSessionId, viewportShowsLiveSafetyPrompt);
  }

  /** True while Claude Code's Esc Esc Rewind flow owns the screen — either the
   *  rewind list or the restore-confirm dialog Enter opens. The gateway must not
   *  paste into it, or a CR would confirm the rewind (*  viewportShowsRewindMenu). */
  private async screenShowsRewindMenu(hundredfoldSessionId: string): Promise<boolean> {
    return this.screenMatches(hundredfoldSessionId, viewportShowsRewindMenu);
  }

  /** Read the session's visible rows and run a dialog detector over them. Fails
   *  OPEN: false when there is no snapshot or the read throws, so the caller's
   *  normal path runs. That is deliberate for the Rewind guard too — a warm turn
   *  with no snapshot must still send its prompt; the cost of a missed menu is
   *  carried by the pre-paste and per-CR re-checks, not by respawning every
   *  snapshotless turn. */
  private async screenMatches(
    hundredfoldSessionId: string,
    detect: (viewport: readonly string[]) => boolean,
  ): Promise<boolean> {
    try {
      const viewport = await this.streams.viewport(hundredfoldSessionId);
      return viewport ? detect(viewport) : false;
    } catch {
      return false;
    }
  }

  /**
   * Hold a gateway turn until a turn typed into the terminal has finished.
   *
   * Claude Code queues a prompt pasted while a turn runs, and fires that
   * prompt's UserPromptSubmit at once rather than when it runs (verified on
   * 2.1.283). So once pasted, nothing in the hook stream says which Stop is
   * whose: the gateway turn would record the operator's answer as its reply. At
   * a tool boundary Claude Code instead folds the queued prompt into the running
   * turn, merging two turns into one. Waiting until the terminal turn is over
   * avoids both, and keeps the operator's turn separate so the external-turn
   * sync records it. Returns an abort reason if the turn was interrupted.
   */
  private waitForTerminalTurn(hundredfoldSessionId: string, resolver?: TurnResolver): Promise<string | undefined> {
    if (!this.terminalTurns.has(hundredfoldSessionId)) return Promise.resolve(undefined);
    logger.info(`InteractiveClaudeEngine: ${hundredfoldSessionId} has a turn typed in the terminal in progress — holding the gateway turn until it finishes`);
    const startedAt = Date.now();
    let nextLogAt = startedAt + TERMINAL_TURN_LOG_EVERY_MS;
    let checking = false;
    return new Promise((resolve) => {
      let done = false;
      const finish = (reason?: string) => {
        if (done) return;
        done = true;
        clearInterval(timer);
        this.terminalWaits.delete(hundredfoldSessionId);
        this.terminalWaitStartedAt.delete(hundredfoldSessionId);
        this.terminalWaitCb?.(hundredfoldSessionId, false);
        resolve(reason);
      };
      const timer = setInterval(() => {
        if (done || checking) return;
        const openedAt = this.terminalTurns.get(hundredfoldSessionId);
        if (openedAt === undefined) return finish();
        if (!this.lifecycle.getWarm(hundredfoldSessionId)) {
          this.terminalTurns.delete(hundredfoldSessionId);
          return finish();
        }
        const now = Date.now();
        if (now >= nextLogAt) {
          nextLogAt = now + TERMINAL_TURN_LOG_EVERY_MS;
          logger.info(`InteractiveClaudeEngine: ${hundredfoldSessionId} still waiting for the terminal turn (${Math.round((now - startedAt) / 60_000)}m)`);
        }
        const lastSign = Math.max(openedAt, this.lastOutputAt.get(hundredfoldSessionId) ?? 0);
        if (now - lastSign < TERMINAL_TURN_QUIET_MS) return;
        if (this.hasActiveUpstream(hundredfoldSessionId)) return;
        // Silent and no request in flight: confirm on screen before calling it over.
        checking = true;
        void this.screenShowsSafetyPrompt(hundredfoldSessionId).then((working) => {
          checking = false;
          if (done || working) return;
          if (this.terminalTurns.get(hundredfoldSessionId) !== openedAt) return; // a new turn started meanwhile
          this.terminalTurns.delete(hundredfoldSessionId);
          finish();
        });
      }, TERMINAL_TURN_POLL_MS);
      timer.unref?.();
      this.terminalWaits.set(hundredfoldSessionId, (reason) => finish(reason));
      this.terminalWaitStartedAt.set(hundredfoldSessionId, startedAt);
      this.terminalWaitCb?.(hundredfoldSessionId, true);
      // A registered turn held behind the terminal turn can also be
      // settled from elsewhere (a teardown, the PTY dying).
      void resolver?.promise.then(() => finish());
    });
  }

  /**
   * Run a turn; if Claude Code refuses to resume the session because its daemon
   * still holds it as a background session, stop that background session and
   * run the turn once more.
   *
   * A turn that starts work Claude Code backgrounds (a long Monitor, a forked
   * sub-agent) can leave `claude daemon` hosting the session after the
   * foreground process has gone. `--resume` then exits at once with "… is
   * running in the background", and without this the message it carried is
   * never seen. The gateway keeps no live process for the session at this
   * point, so nothing it can reach is lost by stopping the daemon's.
   *
   * Not when Claude Code says the prompt reached that session (saved for it,
   * sent to it, possibly delivered): running the turn again would deliver it
   * twice. That failure stands, with Claude Code's account of the prompt.
   */
  async run(opts: EngineRunOpts): Promise<EngineResult> {
    const sessionId = opts.sessionId ?? "";
    // A held session's turn is given the hold by whoever calls (sessions/held/central.ts); a call that was not is refused.
    if (!opts.held && sessionId && isHeldSession(sessionId)) return { sessionId: opts.resumeSessionId ?? "", result: "", error: "held: this turn was not given the hold" };
    this.betweenTurns.turnStarted(sessionId);
    try {
      return await this.runUnlessHeld(opts);
    } finally {
      if (this.hasActiveUpstream(sessionId) || this.hasDiscreteWork(sessionId)) this.noteBetweenTurns(sessionId);
      this.betweenTurns.turnEnded(sessionId);
    }
  }

  /** Run the turn, taking its conversation back first when Claude Code's daemon holds it in the background. */
  private async runUnlessHeld(opts: EngineRunOpts): Promise<EngineResult> {
    const result = await this.runTurn(opts);
    const resumed = opts.resumeSessionId?.toLowerCase();
    const heldId = resumed ? backgroundHeldSessionId(result.error) : undefined;
    if (!heldId || !resumed?.startsWith(heldId.toLowerCase()) || backgroundSessionMayHoldPrompt(result.error)) return result;
    logger.warn(`InteractiveClaudeEngine: Claude Code session ${heldId} is held in the background by its daemon; stopping it and running ${opts.sessionId}'s turn again`);
    const sessionId = opts.sessionId!;
    const stop: { reason?: string } = {};
    this.backgroundStops.set(sessionId, stop);
    try {
      await this.stopBackgroundSession(opts, heldId);
    } finally {
      this.backgroundStops.delete(sessionId);
    }
    // A stop or shutdown that arrived while `claude stop` ran found no turn to interrupt.
    if (stop.reason) return { sessionId: opts.resumeSessionId ?? "", result: "", error: stop.reason };
    return await this.runTurn(opts);
  }

  /** `claude stop <id>`, as the session's own Claude profile, on the host the
   *  session runs on. Never throws: a stop that did not work shows as the
   *  second attempt failing the same way, with Claude Code's own words. */
  private async stopBackgroundSession(opts: EngineRunOpts, id: string): Promise<void> {
    try {
      let bin: string;
      let args: string[];
      let options: { env?: NodeJS.ProcessEnv; cwd?: string };
      if (isRemoteTarget(opts)) {
        const remote = this.readRemoteConfig();
        const destination = sshDestination(opts);
        const facts = cachedRemoteFacts(destination);
        if (!facts) throw new Error(`host ${destination} has not been staged this gateway boot`);
        const claudeConfigDir = resolveRemoteClaudeConfigDir(opts, remote);
        bin = resolveBin("ssh");
        args = buildSshSpawnArgs({
          destination,
          tunnelPort: 0,
          gatewayPort: 0,
          reverseTunnel: false,
          allocateTty: false,
          remoteCwd: opts.remoteCwd!,
          sessionId: null,
          remoteEnv: claudeConfigDir ? { CLAUDE_CONFIG_DIR: claudeConfigDir } : {},
          unsetRemoteEnv: InteractiveClaudeEngine.remoteEnvDeny(claudeConfigDir),
          pathPrepend: [remoteNodeDir(facts)],
          bin: requireRemoteEngineBin(destination, facts, "claude"),
          args: ["stop", id],
        });
        options = { env: this.buildPtyEnv(opts.sessionId, { sshClient: true }) };
      } else {
        bin = resolveBin("claude", opts.bin);
        args = ["stop", id];
        options = { env: this.buildPtyEnv(opts.sessionId, { claudeProfile: opts.claudeProfile }), cwd: opts.cwd || HUNDREDFOLD_HOME };
      }
      await new Promise<void>((resolve, reject) => {
        execFile(bin, args, { ...options, timeout: BACKGROUND_STOP_TIMEOUT_MS }, (err, stdout, stderr) => {
          if (err) reject(Object.assign(err, { output: `${stdout}${stderr}`.trim() }));
          else resolve();
        });
      });
    } catch (err) {
      const output = (err as { output?: string }).output;
      logger.warn(`InteractiveClaudeEngine: could not stop background Claude Code session ${id}: ${err instanceof Error ? err.message : String(err)}${output ? ` (${output.slice(-300)})` : ""}`);
    }
  }

  private async runTurn(opts: EngineRunOpts): Promise<EngineResult> {
    const hundredfoldSessionId = opts.sessionId;
    if (!hundredfoldSessionId) throw new Error("InteractiveClaudeEngine.run requires opts.sessionId");

    // Guard: refuse a second concurrent turn for the same session (one still
    // waiting behind a terminal turn counts).
    if (this.active.has(hundredfoldSessionId) || this.terminalWaits.has(hundredfoldSessionId)) {
      return { sessionId: opts.resumeSessionId ?? "", result: "", error: "Interactive engine: a turn is already running for this session" };
    }

    // Before anything that could touch the PTY — including the cold respawn
    // below, which would kill the operator's turn outright. Awaited only when
    // there is something to wait for, so a session nobody typed into runs
    // exactly as before, without even a microtask of delay.
    if (this.terminalTurns.has(hundredfoldSessionId)) {
      const waitAbort = await this.waitForTerminalTurn(hundredfoldSessionId);
      if (waitAbort !== undefined) {
        // An interrupt keeps its "Interrupted…" reason; the wait's own timeout
        // is a real, visible error.
        const error = waitAbort.startsWith("Interrupted") ? waitAbort : `Interrupted: ${waitAbort}`;
        return { sessionId: opts.resumeSessionId ?? "", result: "", error };
      }
    }
    const turnStartedAt = Date.now();
    this.noteLaunch(hundredfoldSessionId, opts);

    if (this.active.has(hundredfoldSessionId)) {
      return { sessionId: opts.resumeSessionId ?? "", result: "", error: "Interactive engine: a turn is already running for this session" };
    }

    // A previous turn may have left a late-recovery listener armed; this new
    // turn owns the session (and the hook registration) now.
    this.cancelLateRecovery(hundredfoldSessionId);
    // Retract any reported post-settle background activity — the session is
    // about to be "running", which supersedes the background indicator.
    this.suppressBackground(hundredfoldSessionId);

    let warm = this.lifecycle.getWarm(hundredfoldSessionId);
    // A held session's message starts a process of its own, which ends with the turn.
    const held = opts.held;
    if (held) {
      assertHeldClaudeTurn(opts);
      if (warm) {
        this.lifecycle.releaseSession(hundredfoldSessionId);
        warm = undefined;
      }
    }
    // Mid-chat model/effort switch: `--model`/`--effort` bind at spawn, so a warm
    // PTY would silently keep the OLD model. If the request differs from what this
    // PTY was spawned with, drop the warm PTY and cold-respawn (--resume keeps the
    // conversation) so the new model/effort actually takes effect.
    if (warm) {
      const prev = this.spawnParams.get(hundredfoldSessionId);
      const norm = (v?: string) => (!v || v === "default" ? "" : v);
      const modelOrEffortChanged =
        !!prev && (norm(opts.model) !== norm(prev.model) || norm(opts.effortLevel) !== norm(prev.effortLevel));
      // Idle-spawned PTYs (terminal view) are born WITHOUT --append-system-prompt, so
      // they carry neither the persona/org context nor the main-agent sentinel. Force a
      // cold respawn on the first real turn so it runs on-persona AND streams to the
      // chat pane (the sentinel is what makes the SSE proxy tee). --resume preserves
      // the conversation.
      const missingPrompt = !prev || prev.appendApplied !== true;
      const profileChanged = warmProfileChanged(prev, launchProfileKey(opts, this.readRemoteConfig()));
      // MCP servers bind at spawn too: a PTY started while the gateway could not attach
      // its toolset would keep running without it. Only a gain respawns.
      const toolsGained = prev?.companyTools === false && hasCompanyTools(opts);
      if (modelOrEffortChanged || missingPrompt || profileChanged || toolsGained) {
        const why = profileChanged ? "Claude profile changed" : modelOrEffortChanged ? "model/effort changed"
          : toolsGained ? "warm PTY started without the Hundredfold toolset" : "warm PTY missing --append-system-prompt";
        logger.info(`InteractiveClaudeEngine: cold respawn for ${hundredfoldSessionId} (${why})`);
        this.lifecycle.releaseSession(hundredfoldSessionId);
        warm = undefined;
      }
    }
    // A warm PTY sitting on the account dialog is a process that never ran its
    // conversation: the paste's CR would confirm "Exit Claude Code" and the
    // message would go with it. Start a process of this turn's own instead,
    // which meets the dialog (if it still applies) at its own start, below.
    if (warm && (await this.screenMatches(hundredfoldSessionId, viewportShowsAccountDialog))) {
      logger.warn(`InteractiveClaudeEngine: ${hundredfoldSessionId}'s warm PTY is on Claude Code's "belongs to another account" dialog; not pasting into it, starting a new process for the turn`);
      this.lifecycle.releaseSession(hundredfoldSessionId);
      warm = undefined;
    }

    // Write the per-turn --settings file AFTER any cold-respawn release above:
    // releaseSession() fires onCleanup → cleanupSessionSettings(), which DELETES this
    // exact file. Writing it earlier meant the model/effort cold-respawn spawned
    // `claude --settings <file>` against a file we'd just unlinked → the CLI/xterm
    // view showed "Settings file not found". The settings file carries HOOKS only; the
    // system prompt + main-agent sentinel go via the --append-system-prompt CLI flag at
    // spawn() (the settings-file appendSystemPrompt KEY is ignored by claude ≥2.1.x).
    const settingsPath = writeClaudeSessionSettings(hundredfoldSessionId, opts.claudeProfile, localClaudeBin(opts), this.readThinkingSummaries() && !isRemoteTarget(opts), !!held);
    // The per-session MCP file is written here, at the boundary where Claude will
    // read it (after any cold-respawn release, which deletes it). A remote session gets its MCP config staged on the other host instead
    // (remapped for that install's node and entrypoints), so materializing the
    // gateway-local file here would only write a config naming paths the remote
    // claude cannot open — and it would carry any MCP server API keys with it.
    if (!warm && opts.resolvedMcp && !isRemoteTarget(opts)) {
      opts.mcpConfigPath = writeMcpConfigFile(opts.resolvedMcp, hundredfoldSessionId);
    }
    const nativeCommand = isNativeClaudeCommand(opts.prompt);
    const compactCommand = nativeCommand && isCompactCommand(opts.prompt);
    // A warm PTY is one the operator may be typing into: our pasted
    // prompt can queue behind a turn of theirs. Native commands fire no
    // UserPromptSubmit, and a cold spawn carries the prompt in argv into a
    // process nobody has touched, so neither needs the gate.
    const gateOnPromptSubmit = !!warm && !nativeCommand;
    // A background re-invocation Claude Code started on its own is running in
    // this PTY: its Stop is not ours. The resolver tracks it from here.
    const backgroundRerunInProgress = !!warm && this.backgroundReruns.has(hundredfoldSessionId);
    this.backgroundReruns.delete(hundredfoldSessionId);
    const resolver = new TurnResolver({
      fallbackSessionId: opts.resumeSessionId,
      assumeStarted: !!warm, // warm PTY = SessionStart already fired (turn 1 or idle spawn)
      native: nativeCommand,
      shouldDeferStopFailure: () => this.hasActiveUpstream(hundredfoldSessionId),
      requireLivePromptSubmit: gateOnPromptSubmit,
      backgroundRerunInProgress,
      ownPromptAfterPaste: !!warm,
      onForeignStop: (h) => {
        logger.info(`InteractiveClaudeEngine: Stop for ${hundredfoldSessionId} belongs to a turn the gateway turn does not own (typed in the terminal, or a background re-invocation) — syncing it as an external turn`);
        this.hookRegistry.consumeAsUnclaimed?.(hundredfoldSessionId, h);
      },
    });
    const entry: ActiveTurn = {
      resolver,
      onStream: opts.onStream,
      activeTools: 0,
      startedAt: turnStartedAt,
      lastHookAt: turnStartedAt,
      foreground: new ForegroundCalls(),
      callsInMessage: new CallsInMessage(),
      movedToBackground: new Map(),
      promptLines: neutralizeForPaste(spawnPrompt(opts)).split("\n").length,
      gated: gateOnPromptSubmit,
      native: nativeCommand,
      remote: isRemoteTarget(opts),
      // Only the warm-PTY paste has to earn this flag. The cold-spawn path carries
      // the prompt in argv, so it is submitted by construction; native commands are
      // exempt because no acknowledgement is expected for them (see injectPrompt
      // below) and awaitingSubmit must not mean "waiting for a signal we never want".
      promptSubmitted: !warm || nativeCommand,
      ...(held ? { held: true } : {}),
    };
    let turnMarkedStarted = false;
    // Transcript text before this is not this turn's: it moves to the paste into
    // a warm PTY, past whatever the turn waited for.
    let promptWrittenAt = turnStartedAt;
    let watchdog: NodeJS.Timeout | undefined;
    let nativeCommandTimer: NodeJS.Timeout | undefined;
    /** The PostCompact that ended a `/compact` turn: proof it compacted. */
    let compactedBy: HookPayload | undefined;
    let lostStopRecoveryTimer: NodeJS.Timeout | undefined;
    let accountDialogTimer: NodeJS.Timeout | undefined;
    /** Why the turn's process must not be kept warm once it settles, if it must not. */
    let releaseAfter: string | undefined = held ? "a held session runs one process for each message" : undefined;
    /** A turn whose only tools are the gateway's: it is refused rather than run without them. */
    const confined = waitsForTools(opts);
    /** This turn was refused (a request, or the hook that waits for the gateway's tools): see sessions/held/failure.ts. */
    let heldViolation: Pick<HeldViolation, "kind" | "reason"> | undefined;
    let stopListening: (() => void) | undefined;

    let result!: EngineResult;
    this.active.set(hundredfoldSessionId, entry);
    try {
      // Register BEFORE spawning so a fast SessionStart is buffered+drained, not lost.
      // register() drains the buffer synchronously, so everything delivered
      // while `replaying` is true predates this turn.
      let replaying = true;
      const onTurnHook = (h: HookPayload) => {
        // A foreign hook belongs to a background re-invocation: it
        // must not acknowledge, stream into or settle this turn.
        const foreign = resolver.onHook(h, { replayed: replaying }) === "foreign";
        // `/compact` is done when Claude Code says so. A replayed PostCompact
        // predates this turn, and an auto-compaction is not the one asked for.
        if (compactCommand && !replaying && h.hook_event_name === "PostCompact" && h.trigger !== "auto") {
          compactedBy = h;
          resolver.completeNativeCommand();
        }
        entry.lastHookAt = Date.now();
        if (!replaying && !foreign && h.hook_event_name !== "SessionStart") entry.runningOwnTurn = true;
        if (typeof h.transcript_path === "string" && h.transcript_path) entry.transcriptPath = h.transcript_path;
        // Submit acknowledgement. UserPromptSubmit is the direct signal; the in-turn
        // hooks are accepted too because none of them can fire before a prompt is
        // running. SessionStart is deliberately NOT accepted — it can arrive from the
        // idle spawn that preceded this turn and would falsely confirm the submit.
        // Under the warm-PTY gate only our own live UserPromptSubmit counts: a
        // turn typed in the terminal fires the in-turn hooks too, and taking
        // those as our acknowledgement would stop the CR retries for a prompt
        // that is still sitting in the composer.
        // While the paste is held nothing is ours yet: whatever runs is a
        // background re-run or a turn typed into the terminal.
        const held = entry.holdingPaste === true;
        if (!foreign && !held && (gateOnPromptSubmit
          ? h.hook_event_name === "UserPromptSubmit" && !replaying
          : SUBMIT_ACK_HOOKS.has(h.hook_event_name))) {
          entry.promptSubmitted = true;
        }
        // tool_use markers + intermediate text stream from the per-PTY SSE proxy
        // in true order. The hooks supply tool_result (SSE has no local tool
        // completion event because tools execute between assistant messages) and
        // the tool_use of every call the proxy does not see (see claudeHookToDeltas).
        if (h.hook_event_name === "PreToolUse") {
          entry.activeTools += 1;
        }
        // The turn's own tool calls only: a replayed hook predates it, a foreign or held one is another turn's.
        if (!replaying && !foreign && !held) {
          if (h.hook_event_name === "PostToolBatch" && typeof h.agent_id !== "string") this.endUnreportedCalls(entry);
          entry.foreground.onHook(h);
          entry.callsInMessage.onHook(h);
          // A call of the turn's own (a sub-agent's hooks carry an agent_id) means the model has written something.
          if (typeof h.agent_id !== "string" && (h.hook_event_name === "PreToolUse" || h.hook_event_name === "PostToolUse" || h.hook_event_name === "PostToolUseFailure")) entry.producedOutput = true;
          const moved = backgroundedByPostToolUse(h);
          if (moved?.toolUseId) entry.movedToBackground.set(moved.toolUseId, { taskId: moved.taskId, description: moved.description });
        }
        if (endsToolCall(h.hook_event_name)) {
          entry.activeTools = Math.max(0, entry.activeTools - 1);
          // The tool ran (or failed), so whatever prompt was gating it is gone — whether we
          // answered it or a human did in the CLI/xterm view.
          entry.blockedOnPermissionAt = undefined;
        }
        // A replayed PreToolUse predates this turn: its call, if it was ours,
        // was reported by the turn that made it.
        const toolHook = endsToolCall(h.hook_event_name) || (h.hook_event_name === "PreToolUse" && !replaying);
        if (toolHook && !foreign && !held) {
          // Words a hook carries are a remote session's alone: a local one's proxy has streamed them already.
          for (const delta of claudeHookToDeltas(h as Record<string, unknown>).filter((d) => d.type !== "text" || entry.remote)) {
            entry.saidByHook ||= delta.type === "text";
            this.forwardDelta(entry, delta);
          }
        }
        // Only a prompt of this turn's own. A replayed one predates the turn,
        // and before our UserPromptSubmit a gated turn's prompts belong to
        // whoever typed in the terminal — the operator answers those.
        // A background re-invocation's prompts have nobody at the terminal to
        // answer them: while one runs ahead of this turn, answer them.
        // While the paste is held, only a background re-run's: a typed turn's
        // prompts are the operator's to answer. With a typed turn open, a
        // notification folded into it looks exactly like a re-run ahead, so
        // leave the dialog to the operator — they are at the terminal.
        if (isPermissionPromptNotification(h) && !replaying
          && (held
            ? resolver.awaitingBackgroundRerun && !this.terminalTurns.has(hundredfoldSessionId)
            : !gateOnPromptSubmit || resolver.promptSubmittedAt !== undefined || resolver.awaitingBackgroundRerun)) {
          entry.blockedOnPermissionAt = Date.now();
          void this.answerPermissionPrompt(hundredfoldSessionId, entry);
        }
        this.notifyBoundaryWatchers(entry);
        // The relay waits for the gateway's answer, and Claude Code for the relay: until this settles the turn stays between the two calls.
        if (!replaying && !foreign && !held && atCallBoundary(h.hook_event_name) && typeof h.agent_id !== "string") return this.handWaitingInputsOver(hundredfoldSessionId, entry);
      };
      const registerTurnHooks = () => {
        replaying = true;
        this.hookRegistry.register(hundredfoldSessionId, onTurnHook);
        replaying = false;
      };
      registerTurnHooks();
      if (held) beginHandover(hundredfoldSessionId);
      if (held || confined) {
        stopListening = heldEvents.listen(hundredfoldSessionId, (violation) => {
          // A loose finding is not softened by a missing one found before it.
          if (!heldViolation || violation.kind === "loose") heldViolation = violation;
          this.kill(hundredfoldSessionId, held ? "Interrupted: the hold refused this turn" : TOOLS_NOT_ATTACHED);
        });
      }

      if (warm) {
        // Mark the turn started BEFORE injecting so the sweep timer can't
        // theoretically release the PTY mid-paste if its grace window expired
        // between getWarm() above and the proc.write() inside injectPrompt.
        this.lifecycle.turnStarted(hundredfoldSessionId);
        turnMarkedStarted = true;
        entry.boundProc = (warm as any)._proc as pty.IPty | undefined;
        // What is pasted names a remote session's files as it can open them.
        // A respawn starts from `opts` again and delivers them itself.
        const pasted = isRemoteTarget(opts) && opts.attachments?.length ? await this.warmTurnOpts(hundredfoldSessionId, opts, entry) : opts;
        // Either can have started while the files were being copied.
        if (resolver.awaitingBackgroundRerun || this.terminalTurns.has(hundredfoldSessionId)) {
          await this.holdPaste(hundredfoldSessionId, warm, entry);
        }
        // Nothing up to here is this turn's own: a turn can have run, and finished, during the copy or the hold.
        promptWrittenAt = Date.now();
        if (!resolver.isSettled) {
          resolver.promptWritten();
          // Tools and dialogs counted while the paste was held were other
          // turns' (the hold kept them to gate its quiet backstop); a tool the
          // operator interrupted never fires PostToolUse, and would otherwise
          // pin this turn "busy" for good. A late end hook of such a call
          // (PostToolUse, or PostToolUseFailure on a build that registers it)
          // finds the count at zero, which it clamps, and clears a dialog flag that
          // is gone by then anyway.
          entry.activeTools = 0;
          entry.blockedOnPermissionAt = undefined;
        }
        // a live Esc Esc Rewind menu owns the composer. Claude Code
        // drops the paste whole and takes the submit CR as "Enter to continue",
        // confirming the highlighted rewind — and any restore dialog after it —
        // while our message is lost. Deliver by respawn (JIN-3's path) instead,
        // which puts the prompt in argv and never emits a CR at the menu.
        // Checked after promptWritten() so the respawned turn's own
        // UserPromptSubmit is still recognised as ours.
        if (!resolver.isSettled && (await this.screenShowsRewindMenu(hundredfoldSessionId))) {
          logger.warn(
            `InteractiveClaudeEngine: Rewind menu is open for ${hundredfoldSessionId}; `
            + `skipping the warm-PTY paste and respawning to deliver the prompt.`,
          );
          await this.redeliverByRespawn(hundredfoldSessionId, entry, opts, promptWrittenAt, registerTurnHooks);
        } else {
          // Native commands (/compact, /clear, /model) run locally and settle via
          // nativeCommandTimer; they need not emit UserPromptSubmit at all. Their
          // one submit CR is still a CR, though, so it is screen-gated like any
          // other. `submitted` is already true for them, which stops
          // the confirmation loop on its first tick rather than re-sending CRs
          // at a prompt that already did its work — the exclusion the lost-Stop
          // recovery below makes, for the same reason.
          entry.cancelSubmitConfirm = resolver.isSettled ? undefined : this.injectPrompt(warm, pasted, {
            // A settled turn is no longer ours to submit — stop either way. Without
            // this the loop would outlive an early interrupt until run()'s finally.
            submitted: () => nativeCommand || entry.promptSubmitted || resolver.isSettled,
            // Claude Code queues a pasted prompt behind a turn already running
            // (its UserPromptSubmit fires at once on 2.1.283), and a busy TUI can
            // drop the CR. Pause on any evidence of real work rather than
            // re-sending into that ambiguity.
            busy: () => this.hasActiveUpstream(hundredfoldSessionId) || entry.activeTools > 0,
            // The Rewind menu can open after the pre-paste check above — in the
            // 150ms before the first CR, or between retries. Every CR is gated on
            // the screen, so one is never written at the menu.
            abortSubmit: () => this.screenShowsRewindMenu(hundredfoldSessionId),
            onRetry: (attempt) => logger.warn(
              `InteractiveClaudeEngine: prompt submit unacknowledged for ${hundredfoldSessionId} — re-sending CR (attempt ${attempt})`,
            ),
            // Never settle here: the turn is not dead, its prompt just never got
            // in. Claude Code's TUI can swallow a paste whole — the Esc Esc rewind
            // menu takes the CR as "continue" and the text vanishes, and the ctrl+o
            // transcript view and a ctrl+z suspend eat both (JIN-3). The operator
            // saw the message sent and nothing happen. Deliver it the way a cold
            // turn does instead: respawn with the prompt in argv.
            onUnconfirmed: (attempts) => {
              logger.warn(
                `InteractiveClaudeEngine: prompt still unacknowledged for ${hundredfoldSessionId} after ${attempts} re-sent CRs; `
                + `Claude Code never took the paste. Respawning the session to deliver it.`,
              );
              void this.redeliverByRespawn(hundredfoldSessionId, entry, opts, promptWrittenAt, registerTurnHooks);
            },
          });
        }
      } else {
        entry.startedByTurn = true;
        // The prompt travels in argv, and staging a remote host (attachments
        // copied there included) can outlast a stop: a stopped turn spawns nothing.
        // Undefined then, and when Claude Code is signed out: the turn has settled.
        const handle = await this.spawn(hundredfoldSessionId, opts, settingsPath, () => resolver.isSettled).catch((err: unknown) => {
          if (!(err instanceof ClaudeSignedOutError)) throw err;
          // A result, as a refusal from the API is: that is what the login watch reads.
          resolver.interrupt(err.message);
          return undefined;
        });
        if (handle) {
          this.lifecycle.adopt(hundredfoldSessionId, handle, { turnRunning: true, hostKey: ptyHostKey(opts) });
          this.lifecycle.turnStarted(hundredfoldSessionId);
          turnMarkedStarted = true;
          entry.boundProc = (handle as any)._proc as pty.IPty | undefined;
        }
      }

      // Watchdog: if the bound PTY dies without the resolver settling (e.g. the
      // onExit identity-guard didn't match in a kill→respawn race), the turn would
      // hang forever — runWebSession's 5s heartbeat would zombie status:"running"
      // and the completion (session:completed + notifyParentSession parent callback)
      // would never fire. Both the stuck "in progress" badge and lost child-session
      // callbacks trace to this. Force-settle once the proc is provably dead so
      // run() always resolves and the normal completion path runs.
      watchdog = setInterval(() => {
        const p = entry.boundProc as { _exitCode?: number | null } | undefined;
        if (p && p._exitCode != null) {
          resolver.processExited({ exitCode: p._exitCode }, this.outputTails.get(p as pty.IPty)?.text);
        }
      }, 5000);
      watchdog.unref?.();

      // A resumed conversation that was started on another account than the
      // one this process signs in as: Claude Code fires SessionStart, then
      // waits on its "belongs to another account" dialog with our prompt
      // unread. Nothing else would end the turn before the 15-minute stall
      // backstop, and any CR sent meanwhile exits the process. Leave the dialog
      // with Esc (never "Copy to … and continue", which shares the
      // conversation's history with that account) and report the conversation
      // as one this session cannot resume: the turn runner starts a fresh one,
      // handed the session's recent messages, and says so in the chat.
      const resumeId = opts.resumeSessionId;
      if (resumeId) {
        let checking = false;
        accountDialogTimer = setInterval(() => {
          if (resolver.isSettled) {
            clearInterval(accountDialogTimer);
            return;
          }
          // Only a process this turn started, until it runs the turn. A warm
          // PTY was checked before the paste; watching it would risk taking a
          // quoted dialog above a live prompt for the real thing.
          if (checking || !entry.startedByTurn || entry.runningOwnTurn) return;
          checking = true;
          void this.screenMatches(hundredfoldSessionId, viewportShowsAccountDialog).then((shown) => {
            checking = false;
            if (!shown || resolver.isSettled || !entry.startedByTurn || entry.runningOwnTurn) return;
            logger.warn(
              `InteractiveClaudeEngine: claude will not resume conversation ${resumeId} for ${hundredfoldSessionId}: `
              + `it was started on another account than the one its profile signs in as now. Leaving the dialog; the turn starts a fresh conversation.`,
            );
            releaseAfter = "its conversation belongs to another account";
            try { entry.boundProc?.write("\x1b"); } catch { /* the PTY is gone; the release below ends it either way */ }
            resolver.refuseResume(conversationOnAnotherAccountFailure("claude", resumeId));
          });
        }, ACCOUNT_DIALOG_POLL_MS);
        accountDialogTimer.unref?.();
      }

      if (nativeCommand) {
        const startedAt = Date.now();
        let checkingScreen = false;
        nativeCommandTimer = setInterval(() => {
          const now = Date.now();
          if (checkingScreen || !nativeCommandSettles({
            compact: compactCommand,
            elapsedMs: now - startedAt,
            // From the turn's start at the earliest: a cold session's last output is its previous process's.
            quietForMs: now - Math.max(startedAt, this.lastOutputAt.get(hundredfoldSessionId) ?? 0),
            upstreamActive: this.hasActiveUpstream(hundredfoldSessionId),
          })) return;
          // Quiet is also what a process stuck on the account dialog looks like:
          // that is a refusal for the check above to report, not a command done.
          if (!resumeId || !entry.startedByTurn) {
            resolver.completeNativeCommand();
            return;
          }
          checkingScreen = true;
          void this.screenMatches(hundredfoldSessionId, viewportShowsAccountDialog).then((shown) => {
            checkingScreen = false;
            if (!shown) resolver.completeNativeCommand();
          });
        }, 500);
        nativeCommandTimer.unref?.();
      }

      if (!nativeCommand) {
        const startedAt = Date.now();
        lostStopRecoveryTimer = setInterval(() => {
          if (resolver.isSettled) return;
          // A StopFailure is held in the grace window — the turn's fate is the
          // grace timer's call (Stop supersedes / expiry fails). Recovering
          // intermediate transcript text here would fabricate a wrong success.
          if (resolver.stopFailure) return;
          // A background re-invocation is still ahead of our prompt: the
          // transcript's newest text is its, so there is nothing of ours to
          // recover yet. The stall verdict below still applies.
          const recoverable = !resolver.awaitingBackgroundRerun;
          // Missing-Stop recovery is only safe when the model stream and local
          // tool hooks are quiet; otherwise a long-running turn can be mistaken
          // for a completed one just because transcript text exists. A pending
          // safety prompt is the exception — see recoveryBlockedByWork. Auto-
          // approve normally clears it in seconds; this catches what it cannot
          // answer, so an unanswerable dialog fails the turn instead of hanging.
          if (recoveryBlockedByWork(
            entry.activeTools,
            entry.blockedOnPermissionAt !== undefined,
            this.hasActiveUpstream(hundredfoldSessionId),
          )) return;
          const now = Date.now();
          const elapsed = now - startedAt;
          const quietFor = now - (this.lastOutputAt.get(hundredfoldSessionId) ?? startedAt);
          if (elapsed < LOST_STOP_RECOVERY_MIN_MS || quietFor < LOST_STOP_RECOVERY_QUIET_MS) return;
          // Under the warm-PTY gate, transcript text only counts from our own
          // UserPromptSubmit on: before it, the assistant text in the transcript
          // is a turn typed in the terminal. No live UPS = nothing of ours to
          // recover, so fall through to the stall verdict.
          const recoverFrom = recoveryFloorMs(gateOnPromptSubmit, startedAt, resolver.promptSubmittedAt);
          const sid = resolver.sessionId ?? opts.resumeSessionId;
          // Only attempt recovery when we can identify THIS turn's transcript.
          // Transcripts share one project dir keyed by Claude session id, so
          // guessing by mtime could attach another session's answer.
          const transcript = sid ? findSessionTranscript(sid, opts.claudeProfile, opts.cwd) : undefined;
          let transcriptIsFresh = false;
          if (transcript) {
            try { transcriptIsFresh = fs.statSync(transcript).mtimeMs >= startedAt - 1000; } catch { /* unreadable */ }
          }
          if (transcript && transcriptIsFresh && recoverFrom !== undefined && recoverable) {
            const recovered = lastAssistantTextFromTranscript(transcript, Math.max(recoverFrom, resolver.backgroundRerunEndedAt ?? 0));
            if (recovered?.trim()) {
              logger.warn(`InteractiveClaudeEngine: recovered completed turn for ${hundredfoldSessionId} after missing Stop hook`);
              resolver.completeRecovered(recovered, sid);
              return;
            }
          }
          // Nothing recoverable. Settle rather than hang: an unsettled turn pins
          // the session at "running" forever and blocks its message queue. Not
          // prefixed "Interrupted:" on purpose — that triggers quiet-preempt
          // handling downstream, and a stall must surface as a real error.
          if (shouldSettleStalledTurn(elapsed, quietFor)) {
            logger.warn(
              `InteractiveClaudeEngine: turn for ${hundredfoldSessionId} stalled — no Stop hook and no recoverable ` +
              `transcript (claudeSessionId=${sid ?? "unknown"}) after ${Math.round(elapsed / 60_000)}m, ` +
              `${Math.round(quietFor / 60_000)}m quiet. Settling so the session unsticks.`,
            );
            // The process gave no sign of running the turn for 15 minutes: it
            // is stuck (on a dialog nobody answers, or worse). Kept warm, the
            // next message would be pasted into it, and lost with it.
            releaseAfter = "it stalled";
            resolver.interrupt("Turn stalled: the engine produced no completion signal and no recoverable transcript");
          }
        }, 2000);
        lostStopRecoveryTimer.unref?.();
      }

      result = await resolver.promise;
    } finally {
      if (watchdog) clearInterval(watchdog);
      if (nativeCommandTimer) clearInterval(nativeCommandTimer);
      if (lostStopRecoveryTimer) clearInterval(lostStopRecoveryTimer);
      if (accountDialogTimer) clearInterval(accountDialogTimer);
      stopListening?.();
      if (held || confined) endHandover(hundredfoldSessionId);
      // MUST run before the PTY can be handed to another turn — see pasteAndSubmit.
      entry.cancelSubmitConfirm?.();
      this.settleSteers(hundredfoldSessionId, entry);
      this.hookRegistry.unregister(hundredfoldSessionId);
      this.active.delete(hundredfoldSessionId);
      this.notifyBoundaryWatchers(entry);
      // A prompt typed in the terminal during this turn runs next: the next
      // gateway turn must wait for it rather than paste behind it.
      if (entry.terminalPromptQueued) this.terminalTurns.set(hundredfoldSessionId, Date.now());
      // Interrupted with a background re-invocation still running ahead of it:
      // the next turn must not take that re-run's Stop either.
      if (resolver.awaitingBackgroundRerun && this.lifecycle.getWarm(hundredfoldSessionId)) this.backgroundReruns.add(hundredfoldSessionId);
      if (turnMarkedStarted) this.lifecycle.turnEnded(hundredfoldSessionId); // manager decides kill vs keep-warm
      // Both files go with the PTY that reads them (the lifecycle's cleanup). A turn that leaves none, because it
      // was stopped or failed before its process started, removes them itself: the MCP one can hold server keys.
      if (!this.lifecycle.getWarm(hundredfoldSessionId)) {
        cleanupSessionSettings(CLAUDE_SETTINGS_DIR, hundredfoldSessionId);
        cleanupMcpConfigFile(hundredfoldSessionId);
      }
      // Only the process this turn ran on: a respawn may already have replaced it.
      if (releaseAfter && entry.boundProc && (this.lifecycle.getWarm(hundredfoldSessionId) as any)?._proc === entry.boundProc) {
        logger.info(`InteractiveClaudeEngine: releasing ${hundredfoldSessionId}'s PTY rather than keeping it warm (${releaseAfter})`);
        this.lifecycle.releaseSession(hundredfoldSessionId);
      }
      // Turn settled — if the CLI still has upstream requests in flight
      // (background subagents/tasks), report them now; emission was suppressed
      // while this run owned the session.
      this.maybeEmitBackground(hundredfoldSessionId);
    }

    // Turn settled as an API-error failure — the CLI may still be retrying.
    // Keep listening for a late Stop so a wrong "failed" verdict self-corrects.
    // From here, not from the return: the reads below can take seconds, and a
    // Stop nobody listens for meanwhile is taken for a terminal turn's and lost.
    if (result.error && resolver.stopFailure) {
      this.armLateRecovery(hundredfoldSessionId, opts);
    }

    // Reconstruct cost from the transcripts (the Stop hook carries no cost). An
    // interrupted turn has no Stop or StopFailure to name its transcript, but
    // its earlier hooks did.
    const transcriptPath = resolver.transcriptPath ?? entry.transcriptPath;
    const turnTranscriptFrom = turnTranscriptStart(promptWrittenAt, resolver);
    // Before the cost is read: the request behind the summary is logged ahead of the boundary this waits for.
    let compaction: CompactionStats | undefined;
    if (compactedBy && !result.error) {
      const sid = resolver.sessionId ?? opts.resumeSessionId ?? result.sessionId;
      const hookPath = typeof compactedBy.transcript_path === "string" ? compactedBy.transcript_path : undefined;
      const statsPath = hookPath ?? (sid ? findSessionTranscript(sid, opts.claudeProfile, opts.cwd) : undefined);
      compaction = statsPath ? await awaitCompactionStats(statsPath, turnTranscriptFrom) : {};
    }
    if (transcriptPath) {
      // After the teardown, not before it: the turn has already settled, so a
      // hook arriving while it waited would be taken as its own and lost — and
      // Claude Code starts a background re-run right after a Stop. A turn typed
      // into the terminal meanwhile may add to this cost; the wait ends as soon
      // as the answer is on disk, usually within a poll or two.
      const answered = !!resolver.transcriptPath && !result.error;
      const answer = answered && !nativeCommand ? result.result ?? "" : "";
      // What the session spent between turns may be on its way into the mark.
      await this.betweenTurns.settled(hundredfoldSessionId);
      const source: SpendSource = { sessionId: hundredfoldSessionId, transcriptPath, launch: { model: opts.model, remoteHost: opts.remoteHost, remoteUser: opts.remoteUser, account: launchAccount(opts) } };
      const conversation = conversationOf(transcriptPath);
      const stored = this.ledger?.mark(hundredfoldSessionId, conversation);
      const since = Math.min(turnStartedAt, this.betweenTurns.since(source) ?? turnStartedAt);
      const readAt = Date.now();
      const read = await this.readTranscripts(opts, transcriptPath, {
        turnFrom: turnTranscriptFrom, since: stored?.mark.from ?? since, answer, compacted: !!compactedBy,
      });
      // Context-meter: most recent turn's input context (input + cache), mirroring
      // headless claude.ts so interactive/CLI-view turns also populate the meter.
      // (A confirmed /compact replaces the figure below.)
      if (answered && typeof read === "object") {
        const ctx = lastTurnContextTokens(read.main, turnTranscriptFrom + read.clockOffsetMs);
        if (ctx) result.contextTokens = ctx;
      }
      // Only what no cost has counted yet: the transcript is cumulative and the
      // caller adds result.cost to the session total.
      const ended = !this.lifecycle.getWarm(hundredfoldSessionId);
      const all = applyTurnCost(result, read, opts.model, { turnFrom: turnTranscriptFrom, since, conversation, stored, ended }, answer.trim() !== "");
      if (result.costMark) {
        this.betweenTurns.countedByTurn(source, turnStartedAt, {
          to: readAt, recorded: () => (this.ledger?.mark(hundredfoldSessionId, conversation)?.revision ?? 0) > (stored?.revision ?? 0),
        });
      }
      if (!all) this.betweenTurns.note(source, turnStartedAt);
    }
    // A `/compact` that Claude Code confirmed. The context meter takes the size
    // after it; the pre-compaction reading streamed during the summary is stale.
    if (compaction) {
      result.compaction = compaction;
      if (result.compaction.postTokens) result.contextTokens = result.compaction.postTokens;
      else delete result.contextTokens;
    }
    // Recover lost result text: if the turn settled with no text and no API-level
    // failure, the Stop hook (which carries last_assistant_message) was dropped —
    // a gateway restart deleted gateway.json mid-turn so hook-relay.mjs couldn't
    // POST it, or the PTY died / SSE proxy dropped before it landed. The real final
    // message is still on disk in the transcript; backfill it so the parent-session
    // callback shows real output instead of "(no output)". stopFailure turns are a
    // genuine no-output API error — leave those alone.
    if (!nativeCommand && !result.error && !result.result?.trim() && !resolver.stopFailure) {
      const sid = resolver.sessionId ?? opts.resumeSessionId ?? result.sessionId;
      const recoveryPath = sid ? findSessionTranscript(sid, opts.claudeProfile, opts.cwd) : undefined;
      // Same floor as lost-Stop recovery: under the warm-PTY gate, transcript
      // text before our own UserPromptSubmit is a turn typed in the terminal,
      // and text before a background re-invocation's Stop is that re-run's.
      const floor = recoveryFloorMs(gateOnPromptSubmit, turnTranscriptFrom, resolver.promptSubmittedAt);
      const recovered = recoveryPath && floor !== undefined
        ? lastAssistantTextFromTranscript(recoveryPath, Math.max(floor, resolver.backgroundRerunEndedAt ?? 0))
        : undefined;
      if (recovered) {
        logger.info(`Recovered ${recovered.length} chars of lost turn text for session ${hundredfoldSessionId} from transcript (Stop hook missing)`);
        result.result = sanitizeAssistantText(recovered);
      }
    }
    // Map a StopFailure rate-limit into result.rateLimit so manager.ts's
    // wait/retry/fallback machinery engages exactly as it does for `claude -p`.
    const rl = await rateLimitFromStopFailure(resolver.stopFailure, claudeResetSource(opts));
    if (entry.notices?.length) result.notices = [...(result.notices ?? []), ...entry.notices];
    // A request the gateway refused reaches the engine as an error of its own sign-in or of its limits: it is neither, and
    // what the engine says of it is not kept.
    if (held && heldViolation) {
      const { error: _error, rateLimit: _limit, ...kept } = result;
      return { ...kept, result: "", held: { ...heldViolation, engine: "claude", version: held.version } };
    }
    if (confined && heldViolation) {
      logger.warn(`InteractiveClaudeEngine: ${hundredfoldSessionId}'s turn was stopped: ${heldViolation.reason}`);
      const { rateLimit: _limit, ...kept } = result;
      // Nothing is wrong with the conversation: the next turn resumes it, or, when this was the first and none was
      // begun, starts one that is told what was said (sessions/turn/first-turn.ts).
      return { ...kept, result: "", error: TOOLS_NOT_ATTACHED, conversationIntact: true };
    }
    if (rl) result.rateLimit = rl;
    // Voice speaks a settled result only for a turn that streamed no text, so one that streamed some streams its answer too.
    if (entry.saidByHook && !result.error && result.result) entry.onStream?.({ type: "text", content: result.result });
    return result;
  }

  /** The transcripts a settled turn wrote, from wherever it ran, and what is in
   *  them from `since` on. `answer` is what the turn's Stop reported, and is
   *  waited for: Claude Code fires Stop before it has written the turn's last
   *  entries. Empty when there is none to wait for. A remote turn that compacted
   *  is waited for the same way; a local one's caller has waited already. */
  private async readTranscripts(
    opts: EngineRunOpts, transcriptPath: string, wanted: { turnFrom: number; since: number; answer: string; compacted: boolean },
  ): Promise<TurnTranscriptsRead> {
    const { turnFrom, since, answer, compacted } = wanted;
    if (isRemoteTarget(opts)) {
      return await this.readRemoteTranscripts(opts, transcriptPath, since, (read) =>
        (!answer.trim() || holdsTurnAnswer(read.main, turnFrom + read.clockOffsetMs, answer))
        && (!compacted || holdsCompaction(read.main, turnFrom + read.clockOffsetMs)));
    }
    if (answer.trim()) await awaitTurnAnswerInTranscript(transcriptPath, turnFrom, answer);
    return readTurnTranscripts(transcriptPath, since);
  }

  private async readRemoteTranscripts(
    target: SessionRemoteTarget & { remoteHost: string }, transcriptPath: string, since: number, answered: (read: TurnTranscripts) => boolean,
  ): Promise<TurnTranscriptsRead> {
    const destination = sshDestination(target);
    // At shutdown the gateway has seconds left: an ssh round trip could outlive it, and the turn's record with it.
    if (this.shuttingDown) return "unreadable";
    return await readRemoteTurnTranscripts({
      destination, transcriptPath, since,
      // Known since the spawn, unless another session on the host has had its facts read again.
      nodeBin: async (timeoutMs) => (await gatherFacts(destination, timeoutMs)).nodeBin,
      answered,
    });
  }

  /** Build the env passed to the claude PTY: inherits process.env but strips
   *  CLAUDECODE / CLAUDE_CODE_* so the child doesn't think it's nested, then
   *  enables fullscreen rendering. Shared by spawn() and ensureIdleSpawn().
   *  When `proxyPort` is given, points ANTHROPIC_BASE_URL at the per-PTY SSE
   *  forward proxy on 127.0.0.1 — subscription OAuth token is passed separately
   *  by claude, so this stays cc_entrypoint=cli / subsidy-safe (verified Item A).
   *  A department-scoped session's local claude inherits only the scoped
   *  allow-list (`shared/child-env.ts`); the ssh client of a remote one
   *  (`sshClient`) keeps the gateway's env, which never crosses to the host. */
  private buildPtyEnv(sessionId: string | undefined, opts: { proxyPort?: number; claudeProfile?: ClaudeProfile; sshClient?: boolean; held?: boolean } = {}): Record<string, string> {
    const { proxyPort, claudeProfile } = opts;
    const env = buildEngineChildEnv(process.env, {
      claudeProfile,
      scrubClaudeCode: true,
      scopedSession: !opts.sshClient && isScopedSession(sessionId),
      // Belt-and-suspenders: a stray API key/token would flip the child to metered
      // API billing instead of the Max subscription. Strip both so the PTY session
      // always resolves to subscription auth (cc_entrypoint=cli).
      // ANTHROPIC_BASE_URL is set below from our own proxy port. An inherited one
      // (gateway launched from inside another hundredfold claude PTY) would point the
      // child at a dead loopback proxy and, worse, fail claude's first-party host
      // check without the assertion below — silently halving its context window.
      denyExact: CLAUDE_ALTERNATE_AUTH_ENV,
    });
    // Use claude's main-screen renderer (NOT the alt-screen fullscreen one).
    // xterm.js's `scrollback` ring only applies to the main buffer — the alt
    // screen has no scrollback at all, so wheel-scroll in our CLI view is
    // impossible while NO_FLICKER is on. Trading mild flicker for usable scroll.
    env.CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN = "1";
    env.CLAUDE_CODE_RESUME_TOKEN_THRESHOLD = "999999999"; // suppress "resume from summary?" picker — always full-resume
    // Auto-compact at the model's real ceiling instead of claude's default budget.
    env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = claudeAutoCompactWindow();
    // A held session takes nothing from its employee's file but name, persona, engine and model: not its environment either.
    if (sessionId) Object.assign(env, sessionIdentityEnv(sessionId, { held: opts.held }), departmentSessionEnv(sessionId), opts.held ? {} : employeeSessionEnv(sessionId));
    if (opts.held) applyHeldClaudeEnv(env, sessionId ? currentProcessToken(sessionId) : undefined);
    if (proxyPort) {
      env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${proxyPort}`;
      // The proxy forwards every request UNCHANGED to api.anthropic.com, so this
      // still IS a first-party session. But claude decides "first party" by
      // string-matching the base-URL host: `Yd()` -> `T1e()` accepts only
      // `api.anthropic.com`. A 127.0.0.1 host fails that test, which makes the
      // 1M-context gate `OH()` return false and drops the model's context ceiling
      // to claude's 200K fallback -- even on models declaring `native_1m`. Since
      // `aY()` clamps with `min(modelWindow, requested)`, that also silently
      // neuters CLAUDE_CODE_AUTO_COMPACT_WINDOW above, so long sessions compact
      // ~5x more often than the model requires. This flag re-asserts what is
      // already true and restores the real 1M ceiling.
      env._CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL = "1";
    }
    return env;
  }

  /** Translate parsed SSE events from a PTY's proxy into StreamDeltas and route
   *  them to the active turn's onStream. A PTY outlives its turn, so we look up
   *  the live active entry here rather than capturing onStream at spawn.
   *  Any SSE event is also proof of life for a pending StopFailure grace window. */
  private handleSseEvent(hundredfoldSessionId: string, e: SseDataEvent): void {
    const entry = this.active.get(hundredfoldSessionId);
    if (!entry) return; // idle PTY / no turn in flight — nothing to stream
    entry.resolver.noteActivity();
    // A background re-invocation running ahead of this turn's prompt is not
    // this turn's reply.
    if (entry.resolver.awaitingBackgroundRerun || entry.holdingPaste) return;
    entry.callsInMessage.onEvent(e);
    const notes = entry.notes ?? (entry.notes = new ProgressNotes());
    const deltas = notes.take(e, sseEventToDeltas(e));
    if (!entry.producedOutput && deltas.some((d) => d.type === "text" || d.type === "tool_use")) {
      entry.producedOutput = true;
      this.notifyBoundaryWatchers(entry);
    }
    if (!entry.onStream) return;
    // Only the main agent's events reach here (the proxy suppresses sub-agent and
    // auxiliary streams) — but compaction shares those credentials, so deltas pass
    // through the gate before reaching the transcript.
    const gate = entry.gate ?? (entry.gate = new CompactionStreamGate());
    if (e.type === "message_start") gate.reset();
    for (const d of gate.accept(deltas)) this.forwardDelta(entry, d);
    if (e.type === "message_stop") for (const d of gate.end()) this.forwardDelta(entry, d);
  }

  /** Stream one delta to the turn, dropping a `tool_use` already reported. */
  private forwardDelta(entry: ActiveTurn, d: StreamDelta): void {
    if (d.type === "tool_use" && d.toolId) {
      const reported = entry.reportedToolIds ?? (entry.reportedToolIds = new Set());
      if (reported.has(d.toolId)) {
        // The proxy announced this call before its input was assembled; the hook, fired
        // as the tool starts, has it. Pass the input on as an update to the call's card.
        if (d.toolDetail) entry.onStream?.({ type: "tool_update", content: d.content, toolName: d.toolName, toolId: d.toolId, toolDetail: d.toolDetail, ...(d.toolFull ? { toolFull: d.toolFull } : {}), ...(d.sidechain ? { sidechain: true } : {}) });
        return;
      }
      reported.add(d.toolId);
    }
    entry.onStream?.(d);
  }

  /** Allocate + start a per-PTY SSE forward proxy. Returns the proxy and its port,
   *  or {port:0} if it failed to bind — in which case the PTY is spawned WITHOUT
   *  ANTHROPIC_BASE_URL (direct to Anthropic): the turn still works, only live
   *  word-by-word streaming degrades. */
  private async startProxy(hundredfoldSessionId: string, held?: HeldTurn, confined = false): Promise<{ proxy: SsePtyProxy; port: number }> {
    const proxy = new SsePtyProxy(hundredfoldSessionId, (e) => this.handleSseEvent(hundredfoldSessionId, e), {
      // A held session's requests are checked on their way to the model, before anything can run.
      ...(held ? { heldCheck: heldRequestCheck(held), onHeldRefusal: (violation) => heldEvents.violation(hundredfoldSessionId, violation) } : {}),
      ...(confined ? { heldCheck: firstRequestHasTools(), onHeldRefusal: (violation) => heldEvents.violation(hundredfoldSessionId, violation) } : {}),
      // ALL requests (main + subagent + background tasks) count here — this is
      // how the gateway knows the CLI is still working after the turn settled.
      onUpstreamActivity: (info) => this.handleUpstreamActivity(hundredfoldSessionId, info),
      // A background task's only end-of-life signal: the notification the CLI
      // sends the model. Without it a finished task would count as live until
      // the PTY dies, and a restart would nudge the session over it.
      onTaskNotifications: (taskIds) => this.dropBackgroundMonitors(hundredfoldSessionId, taskIds),
    });
    try {
      const port = await proxy.start();
      return { proxy, port };
    } catch (err) {
      logger.warn(`SSE proxy failed to start for session ${hundredfoldSessionId} (streaming degraded): ${err instanceof Error ? err.message : String(err)}`);
      proxy.stop();
      return { proxy, port: 0 };
    }
  }

  /** Wrap a freshly-spawned pty.IPty in a PtyHandle and wire its output into
   *  the session's scrollback ring buffer + live subscribers. On PTY exit, if this
   *  proc is the one bound to the active turn, the resolver settles it: as failed
   *  with the process's last output when it never started its session, else as
   *  interrupted (a crash with no Stop hook). A stale proc replaced by a respawn
   *  is treated as benign.
   *  `proxy` (the per-PTY SSE forward proxy) is torn down when this PTY exits. */
  private wireProcToStream(hundredfoldSessionId: string, proc: pty.IPty, proxy?: SsePtyProxy): PtyHandle {
    const handle = createPtyHandle(proc);
    const tail = this.streams.attachWithOutputTail(
      hundredfoldSessionId,
      proc,
      () => {
        const e = this.active.get(hundredfoldSessionId);
        return !!(e && e.boundProc === proc && e.resolver.started);
      },
      () => { this.lastOutputAt.set(hundredfoldSessionId, Date.now()); },
    );
    this.outputTails.set(proc, tail);
    proc.onExit((event) => {
      // Session-level cleanup MUST be identity-gated. In a kill->respawn race the
      // lifecycle/stream entries already point at the NEW PTY by the time THIS
      // (old, killed) PTY's exit fires. releaseSession is keyed by sessionId, so an
      // unguarded call here would kill the freshly-adopted PTY — whose own onExit
      // then fires the spurious second "claude process exited". Only this PTY being
      // the session's CURRENT warm handle means the cleanup is ours to do.
      const isCurrent = this.lifecycle.getWarm(hundredfoldSessionId) === handle;
      if (isCurrent) {
        this.streams.onPtyExit(hundredfoldSessionId, event ?? { exitCode: 0, signal: 0 });
        // Release the lifecycle entry so the dead handle isn't picked up by a future
        // run() as "warm" — that would inject into a corpse.
        this.lifecycle.releaseSession(hundredfoldSessionId);
      }
      // Tear down THIS PTY's SSE forward proxy (one proxy per PTY) regardless.
      proxy?.stop();
      // PTY exited without a Stop hook (crash / early exit) — settle the active turn
      // as interrupted so run()'s promise doesn't hang. BUT only if this dying proc is
      // the one bound to the active turn: after a kill->respawn race the active entry
      // holds the NEW turn's resolver+proc, and this (old, released) proc must not
      // poison it. Identity mismatch => benign cleanup, no interrupt.
      const e = this.active.get(hundredfoldSessionId);
      if (e && e.boundProc === proc) {
        e.resolver.processExited(event, tail.text);
      }
    });
    return handle;
  }

  /** Variables the remote login environment must NOT carry into `claude`.
   *  Mirrors `buildPtyEnv`'s `denyExact` plus the CLAUDECODE markers that
   *  `scrubClaudeCode` strips locally — an inherited API key would silently
   *  move the session off Max-subscription billing onto metered API billing,
   *  which is the one thing the PTY architecture exists to prevent. */
  private static readonly REMOTE_ENV_DENY = [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_BASE_URL",
    "CLAUDECODE",
    "CLAUDE_CODE_ENTRYPOINT",
  ];

  /** The deny list for one spawn. When no profile is configured,
   *  `CLAUDE_CONFIG_DIR` joins it: an inherited value would otherwise pick a
   *  profile — and so a set of credentials and a trust state — that nothing in
   *  the config asked for, silently. Which profile a session runs as is always
   *  either explicit or the remote user's default, never accidental. */
  private static remoteEnvDeny(claudeConfigDir: string | undefined): string[] {
    return claudeConfigDir
      ? InteractiveClaudeEngine.REMOTE_ENV_DENY
      : [...InteractiveClaudeEngine.REMOTE_ENV_DENY, "CLAUDE_CONFIG_DIR"];
  }

  /** Environment for the REMOTE claude process. The session's identity is not here: it is in the staged env file.
   *
   *  `env` handed to `pty.spawn` reaches only the local ssh client — it never
   *  crosses to the other host — so everything the engine needs there is
   *  inlined into the remote command instead. This is the same set
   *  {@link buildPtyEnv} builds, minus the SSE proxy pair (no proxy runs for a
   *  remote session) and minus the inherited process env (the remote user's
   *  login environment plays that role). */
  private buildRemoteEnv(
    staging: RemoteClaudeStaging,
    claudeConfigDir: string | undefined,
  ): Record<string, string> {
    return {
      // Which Claude Code profile the session runs as. Set here rather than by
      // calling a profile-manager wrapper: those unset every CLAUDE_* variable
      // before exec, which would strip the three below — and losing
      // RESUME_TOKEN_THRESHOLD lets the "resume from summary?" picker appear in
      // front of a PTY with nobody at the keyboard. The folder-trust seed is run
      // with this same value; the two disagreeing is a guaranteed first-turn hang.
      ...(claudeConfigDir ? { CLAUDE_CONFIG_DIR: claudeConfigDir } : {}),
      // Points hook-relay.mjs and the built-in MCP server at THIS SESSION's
      // staged home — its own symlink farm and its own gateway.json — rather
      // than at a `~/.hundredfold` that may not exist there, or at a home shared with
      // another session whose tunnel port is not this one's.
      HUNDREDFOLD_HOME: staging.sessionHome,
      // No proxy streams this session's words, so hook-relay.mjs sends them with the tool calls they precede.
      HUNDREDFOLD_RELAY_SAID: "1",
      CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN: "1",
      CLAUDE_CODE_RESUME_TOKEN_THRESHOLD: "999999999",
      CLAUDE_CODE_AUTO_COMPACT_WINDOW: claudeAutoCompactWindow(),
    };
  }

  /**
   * Everything that has to be true, and true again, before a remote session is
   * spawned: the host is up, its hundredfold matches, and the gateway's HUNDREDFOLD_HOME
   * is genuinely mounted there.
   *
   * `allowWake` is false on both spawn paths. The turn runner has already woken
   * the host and waited for it by the time it gets here, and the dashboard's
   * idle PTY must never boot someone's desktop just because a tab was opened.
   * What this call is really for is the mount sentinel, which is deliberately
   * re-checked at every spawn rather than cached — it is the one fact that can
   * go stale while the gateway keeps running.
   */
  private async prepareRemote(
    hundredfoldSessionId: string,
    target: RemoteTarget,
    resolvedMcp: ResolvedMcpConfig | undefined,
    beforeStage?: () => boolean,
  ): Promise<{ facts: RemoteFacts; staging: RemoteClaudeStaging; remote: RemoteExecutionConfig } | undefined> {
    const remote = this.readRemoteConfig();
    assertRemoteTarget(target, remote);
    // Without a real gateway port the reverse forward would be built as
    // `-R <n>:127.0.0.1:0`, and the session would run with hooks and MCP calls
    // going nowhere — the silent-hang failure this design works hardest to
    // avoid. Refuse instead of spawning something that cannot report back.
    if (!this.readGatewayPort()) {
      throw new Error("remote spawn needs the gateway's port for the reverse tunnel, and none was provided");
    }
    const readiness = await ensureRemoteReady(target, remote, { engine: "claude", allowWake: false });
    if (!readiness.ready) {
      const message = `remote host not ready: ${readiness.reason}`;
      throw readiness.profile ? new RemoteProfileNotReadyError(message) : new Error(message);
    }
    // Last chance to stand down without having written anything. Staging
    // rewrites this session's gateway.json with a freshly probed tunnel port,
    // and the hook relay reads that file on every hook — so a caller that
    // stages and THEN discovers a turn owns the session has already repointed
    // that turn's relay at a port it will never open a tunnel on. The relay
    // swallows a failed POST by design, so that turn would run to completion
    // with no Stop, no PreToolUse policy, and nothing reported anywhere.
    if (beforeStage?.()) return undefined;
    const staging = await prepareRemoteSession({
      target,
      remote: remote!,
      facts: readiness.facts,
      engine: "claude",
      hundredfoldSessionId,
      gatewayPort: this.readGatewayPort(),
      ...(resolvedMcp ? { resolvedMcp } : {}),
      // A confined session runs on the gateway today (its employee's remote fields are stripped); this keeps it confined if one ever runs elsewhere.
      ...(isConfinedClaudeSession(hundredfoldSessionId) ? { confined: true } : {}),
    });
    return { facts: readiness.facts, staging, remote: remote! };
  }

  /** The remote counterpart of {@link spawn}. Same PTY contract — the object
   *  node-pty owns here is the LOCAL ssh client, whose stream carries the
   *  remote TUI, so scrollback, resize, kill and the safety-prompt parser all
   *  work against it unchanged. */
  private async spawnRemote(hundredfoldSessionId: string, opts: EngineRunOpts, standDown: () => boolean): Promise<PtyHandle | undefined> {
    // Any turn's spawn can outlive its turn — stopped during the seconds staging
    // takes — and must then write nothing: staging repoints this session's
    // gateway.json at a tunnel only this spawn would open.
    // Staging repoints this session's hook relay at a fresh tunnel port, so a
    // turn that cannot start is refused before it stages anything. The message
    // and system prompt only grow once quoted into the command line, so if
    // together they are already too long it surely is; the exact check below
    // covers the rest, once the staged paths are known.
    assertArgumentsFit("Claude Code", [spawnPrompt(opts) + (opts.systemPrompt ?? "")], () => REMOTE_COMMAND_LINE);
    const prepared = await this.prepareRemote(hundredfoldSessionId, opts, opts.resolvedMcp, standDown);
    if (!prepared) return undefined;
    // Staged, but a stopped turn still must not attach to the session's stream
    // or record its model as the live PTY's.
    if (standDown()) return undefined;
    const { facts, staging, remote } = prepared;
    const claudeConfigDir = resolveRemoteClaudeConfigDir(opts, remote);
    // The attachments as the remote session can open them: the gateway's own
    // paths name nothing on another host.
    const turn = opts.attachments?.length
      ? await this.deliverAttachments(hundredfoldSessionId, opts, { destination: staging.destination, sessionHome: staging.sessionHome })
      : opts;
    if (standDown()) return undefined;

    const args = buildInteractiveArgs({
      prompt: spawnPrompt(turn),
      attachments: turn.attachments,
      // The REMOTE staged paths, not the gateway's.
      settingsPath: staging.settingsPath,
      ...(staging.mcpConfigPath ? { mcpConfigPath: staging.mcpConfigPath } : {}),
      resumeSessionId: opts.resumeSessionId,
      model: opts.model,
      effortLevel: opts.effortLevel,
      cliFlags: opts.cliFlags,
      quick: opts.quick,
      disableSubagents: this.readDisableSubagents(),
      appendSystemPrompt: opts.systemPrompt
        ? `${opts.systemPrompt}\n\n${MAIN_AGENT_SENTINEL}`
        : MAIN_AGENT_SENTINEL,
    });

    const sshArgs = buildSshSpawnArgs({
      destination: staging.destination,
      tunnelPort: staging.tunnelPort,
      gatewayPort: this.readGatewayPort(),
      remoteCwd: opts.remoteCwd!,
      sessionId: hundredfoldSessionId,
      remoteEnv: this.buildRemoteEnv(staging, claudeConfigDir),
      envFile: staging.envFilePath,
      unsetRemoteEnv: InteractiveClaudeEngine.remoteEnvDeny(claudeConfigDir),
      // Claude Code runs every hook as bare `node`; without the resolved node
      // directory on PATH the relay cannot start, no Stop ever arrives, and the
      // turn hangs forever with nothing reported anywhere.
      // The node directory first (hooks run as bare `node`), then the
      // instance's own bin/ so `mem` and its neighbours resolve by name.
      pathPrepend: [remoteNodeDir(facts), remoteSessionBinDir(staging.sessionHome)],
      bin: requireRemoteEngineBin(staging.destination, facts, "claude"),
      args,
    });
    // The whole remote command line is one argument, to ssh here and to the
    // remote shell there, so the message and the system prompt share one limit.
    assertArgumentsFit("Claude Code", sshArgs, (index) => index === sshArgs.length - 1 ? REMOTE_COMMAND_LINE : `ssh argument ${index + 1}`);

    const geom = this.lastGeom.get(hundredfoldSessionId);
    logger.info(
      `InteractiveClaudeEngine spawning REMOTE session on ${staging.destination}:${opts.remoteCwd} `
      + `(resume: ${opts.resumeSessionId || "none"}, tunnel: ${staging.tunnelPort}→${this.readGatewayPort()}, `
      + `mcp: ${staging.mcpConfigPath ? "on" : "off"}, sseProxy: off)`,
    );
    const proc = pty.spawn(resolveBin("ssh"), sshArgs, {
      name: "xterm-256color",
      cols: geom?.cols ?? 120,
      rows: geom?.rows ?? 40,
      // The LOCAL cwd of the ssh client — irrelevant to the session, whose
      // working directory is set by the `cd` inside the remote command.
      cwd: HUNDREDFOLD_HOME,
      env: this.buildPtyEnv(hundredfoldSessionId, { sshClient: true }),
    });
    this.spawnParams.set(hundredfoldSessionId, { model: opts.model, effortLevel: opts.effortLevel, appendApplied: true, profileKey: launchProfileKey(opts, remote), companyTools: hasCompanyTools(opts) });
    // No proxy argument: a remote session runs without the SSE forward proxy, so
    // there is nothing to tear down when the PTY exits.
    return this.wireProcToStream(hundredfoldSessionId, proc);
  }

  /** node-pty spawn of the genuine claude binary (no -p → cc_entrypoint=cli).
   *  Allocates a per-PTY SSE forward proxy first and points the child at it.
   *  Resolves undefined, having spawned nothing, if `standDown` turns true
   *  before the process starts: the turn was stopped meanwhile. */
  private async spawn(hundredfoldSessionId: string, opts: EngineRunOpts, settingsPath: string, standDown: () => boolean): Promise<PtyHandle | undefined> {
    // A remote employee never spawns claude on the gateway — not even as a
    // fallback. Every path that could quietly relocate the session back here is
    // closed on purpose; this is the last of them.
    if (isRemoteTarget(opts)) return await this.spawnRemote(hundredfoldSessionId, opts, standDown);
    const args = buildInteractiveArgs({
      prompt: spawnPrompt(opts),
      settingsPath,
      resumeSessionId: opts.resumeSessionId,
      model: opts.model,
      effortLevel: opts.effortLevel,
      mcpConfigPath: opts.mcpConfigPath,
      cliFlags: opts.cliFlags,
      quick: opts.quick,
      disableSubagents: this.readDisableSubagents(),
      attachments: opts.attachments,
      // Persona/org context + main-agent sentinel via the CLI flag (the settings-file
      // appendSystemPrompt KEY is ignored by claude ≥2.1.x). The sentinel lets the SSE
      // proxy tee this turn's stream to the chat pane; sub-agents have no sentinel.
      appendSystemPrompt: opts.systemPrompt
        ? `${opts.systemPrompt}\n\n${MAIN_AGENT_SENTINEL}`
        : MAIN_AGENT_SENTINEL,
    });
    // Before anything is allocated: an argument the exec will refuse fails the
    // turn here, with its size, instead of as a process that died at birth.
    if (argumentLimitApplies(false)) assertArgumentsFit("Claude Code", args, (index) => describeInteractiveArgument(args, index));
    assertClaudeProfileDirExists(opts.claudeProfile);
    const bin = resolveBin("claude", opts.bin);
    await assertClaudeSignedIn(bin, { env: this.buildPtyEnv(hundredfoldSessionId, { claudeProfile: opts.claudeProfile, held: !!opts.held }), cwd: opts.cwd || HUNDREDFOLD_HOME, cliFlags: [...toolFlags(opts.quick), ...(opts.cliFlags ?? [])] });
    if (standDown()) return undefined;
    const confined = waitsForTools(opts);
    const { proxy, port } = await this.startProxy(hundredfoldSessionId, opts.held, confined);
    // Where the gateway cannot see the requests, a held turn does not start.
    if (opts.held && !port) {
      proxy.stop();
      throw new Error("held: the gateway cannot see the engine's requests, so the turn does not start");
    }
    if (standDown()) {
      proxy.stop();
      return undefined;
    }
    const env = this.buildPtyEnv(hundredfoldSessionId, { proxyPort: port || undefined, claudeProfile: opts.claudeProfile, held: !!opts.held });
    if (opts.held) ensureHeldFolderTrust(opts.claudeProfile, opts.cwd);
    else ensureClaudeProfileTrust(opts.claudeProfile, opts.cwd || HUNDREDFOLD_HOME);
    const geom = this.lastGeom.get(hundredfoldSessionId);
    // The prompt is in argv and Claude Code does not wait for an MCP server before it sends it. A session with other
    // tools catches up (tool search); one confined to the gateway's is held at its UserPromptSubmit hook until it has them.
    if (confined) beginHandover(hundredfoldSessionId);
    logger.info(`InteractiveClaudeEngine spawning ${bin} (resume: ${opts.resumeSessionId || "none"}, geom: ${geom ? `${geom.cols}×${geom.rows}` : "default"}, sseProxy: ${port || "off"}, mcp: ${opts.mcpConfigPath ? "on" : "off"})`);
    const launched = sessionLaunch(bin, args, hundredfoldSessionId, env);
    const proc = pty.spawn(launched.bin, launched.args, {
      name: "xterm-256color",
      cols: geom?.cols ?? 120,
      rows: geom?.rows ?? 40,
      cwd: opts.cwd || HUNDREDFOLD_HOME,
      env,
    });
    this.spawnParams.set(hundredfoldSessionId, { model: opts.model, effortLevel: opts.effortLevel, appendApplied: true, profileKey: launchProfileKey(opts, this.readRemoteConfig()), companyTools: hasCompanyTools(opts) });
    return this.wireProcToStream(hundredfoldSessionId, proc, port ? proxy : undefined);
  }

  /** Spawn an idle PTY for the CLI/xterm view. If an engineSessionId is provided,
   *  resumes that session; otherwise spawns a fresh `claude` so a brand-new CLI-mode
   *  session shows the TUI before the user types anything.
   *  Does NOTHING if a warm PTY already exists or a turn is starting.
   *  Fire-and-forget (void): allocating the per-PTY SSE proxy is async, so the
   *  actual spawn happens after a microtask; `idleSpawning` guards re-entrancy. */
  ensureIdleSpawn(hundredfoldSessionId: string, opts: PtyIdleSpawnOpts): void {
    // No process of a held session lives between its turns, and none is made for a terminal view.
    if (isHeldSession(hundredfoldSessionId)) return;
    if (this.active.has(hundredfoldSessionId)) return; // a turn is starting/running — let run() spawn
    if (this.lifecycle.getWarm(hundredfoldSessionId)) {
      // A warm PTY on another Claude profile is the other account's conversation;
      // attaching to it would put the operator in front of the wrong login. One
      // the operator is typing a turn into is left alone, as run() leaves it.
      if (this.terminalTurns.has(hundredfoldSessionId) || !warmProfileChanged(this.spawnParams.get(hundredfoldSessionId), launchProfileKey(opts, this.readRemoteConfig()))) return;
      logger.info(`InteractiveClaudeEngine: dropping ${hundredfoldSessionId}'s idle PTY before attach (Claude profile changed)`);
      this.lifecycle.releaseSession(hundredfoldSessionId);
    }
    if (this.idleSpawning.has(hundredfoldSessionId)) return; // an idle spawn is already in flight
    this.noteLaunch(hundredfoldSessionId, opts);
    this.idleSpawning.add(hundredfoldSessionId);

    const remoteTarget = isRemoteTarget(opts) ? opts : undefined;
    // A local settings file is written even for a remote session: the cold-spawn
    // cleanup path (`cleanupSessionSettings`) is keyed on it, and leaving a
    // dangling entry there would be a second, subtler divergence. The REMOTE
    // path is what actually reaches `--settings`.
    const settingsPath = writeClaudeSessionSettings(hundredfoldSessionId, opts.claudeProfile, localClaudeBin(opts), this.readThinkingSummaries() && !isRemoteTarget(opts));
    const baseArgs = (settings: string): string[] => {
      const args: string[] = [
        "--chrome",
        "--dangerously-skip-permissions",
        "--disallowedTools", ...claudeDisallowedTools(this.readDisableSubagents()),
        "--settings", settings,
      ];
      if (opts.engineSessionId) args.unshift("--resume", opts.engineSessionId);
      if (opts.model) args.push("--model", opts.model);
      return args;
    };
    const args = baseArgs(settingsPath);
    const bin = resolveBin("claude", opts.bin);
    // Caller (pty-ws) passes the client's current cols/rows. Cache them so a
    // future cold spawn through run() picks up the right geometry too.
    const cols = opts.cols ?? this.lastGeom.get(hundredfoldSessionId)?.cols ?? 120;
    const rows = opts.rows ?? this.lastGeom.get(hundredfoldSessionId)?.rows ?? 40;
    if (opts.cols && opts.rows) setCapped(this.lastGeom, hundredfoldSessionId, { cols: opts.cols, rows: opts.rows });

    void (async () => {
      try {
        if (remoteTarget) {
          // Full parity: the dashboard's idle PTY goes over SSH too. Spawning
          // claude locally here — which is what happens if this branch is
          // missing — would `--resume` an engine session id the gateway's own
          // ~/.claude has never seen, AND get adopted as the warm PTY, so the
          // next real turn would paste its prompt into a local process and the
          // employee would quietly be running on the gateway after all.
          // The claim is re-checked INSIDE prepareRemote, after the host is
          // known good but before anything is written — see `beforeStage`. The
          // guards at the top of this method are synchronous and cannot cover
          // the multi-second staging window, during which a real turn may claim
          // the session; discovering that only afterwards is too late, because
          // this session's gateway.json would already name a tunnel port that
          // only this (now abandoned) spawn was ever going to open.
          const claimed = () => Boolean(this.lifecycle.getWarm(hundredfoldSessionId)) || this.active.has(hundredfoldSessionId);
          const prepared = await this.prepareRemote(hundredfoldSessionId, remoteTarget, undefined, claimed);
          if (!prepared || claimed()) return;
          const { facts, staging, remote } = prepared;
          const claudeConfigDir = resolveRemoteClaudeConfigDir(remoteTarget, remote);
          const sshArgs = buildSshSpawnArgs({
            destination: staging.destination,
            tunnelPort: staging.tunnelPort,
            gatewayPort: this.readGatewayPort(),
            remoteCwd: remoteTarget.remoteCwd!,
            sessionId: hundredfoldSessionId,
            remoteEnv: this.buildRemoteEnv(staging, claudeConfigDir),
            envFile: staging.envFilePath,
            unsetRemoteEnv: InteractiveClaudeEngine.remoteEnvDeny(claudeConfigDir),
            pathPrepend: [remoteNodeDir(facts), remoteSessionBinDir(staging.sessionHome)],
            bin: requireRemoteEngineBin(staging.destination, facts, "claude"),
            args: baseArgs(staging.settingsPath),
          });
          logger.info(
            `InteractiveClaudeEngine ensureIdleSpawn REMOTE for session ${hundredfoldSessionId} on `
            + `${staging.destination} (resume ${opts.engineSessionId || "none — fresh"}, geom ${cols}×${rows})`,
          );
          const proc = pty.spawn(resolveBin("ssh"), sshArgs, {
            name: "xterm-256color", cols, rows, cwd: HUNDREDFOLD_HOME, env: this.buildPtyEnv(hundredfoldSessionId, { sshClient: true }),
          });
          const handle = this.wireProcToStream(hundredfoldSessionId, proc);
          this.spawnParams.set(hundredfoldSessionId, { model: opts.model, effortLevel: undefined, appendApplied: false, profileKey: launchProfileKey(opts, remote) });
          this.lifecycle.adopt(hundredfoldSessionId, handle, { hostKey: ptyHostKey(opts) });
          return;
        }
        assertClaudeProfileDirExists(opts.claudeProfile);
        const { proxy, port } = await this.startProxy(hundredfoldSessionId);
        // Re-check after the async gap: a real turn (run) or another idle spawn may
        // have claimed the session while we awaited the proxy bind. If so, don't
        // adopt a duplicate PTY — drop our proxy and bail.
        if (this.lifecycle.getWarm(hundredfoldSessionId) || this.active.has(hundredfoldSessionId)) {
          proxy.stop();
          return;
        }
        const env = this.buildPtyEnv(hundredfoldSessionId, { proxyPort: port || undefined, claudeProfile: opts.claudeProfile });
        ensureClaudeProfileTrust(opts.claudeProfile, opts.cwd || HUNDREDFOLD_HOME);
        logger.info(`InteractiveClaudeEngine ensureIdleSpawn for session ${hundredfoldSessionId} (resume ${opts.engineSessionId || "none — fresh"}, geom ${cols}×${rows}, sseProxy: ${port || "off"})`);
        const launched = sessionLaunch(bin, args, hundredfoldSessionId, env);
        const proc = pty.spawn(launched.bin, launched.args, {
          name: "xterm-256color",
          cols,
          rows,
          cwd: opts.cwd || HUNDREDFOLD_HOME,
          env,
        });
        const handle = this.wireProcToStream(hundredfoldSessionId, proc, port ? proxy : undefined);
        // Idle spawn carries no --append-system-prompt (the view-only PTY); mark it so
        // the first real turn through run() cold-respawns with the persona + sentinel.
        this.spawnParams.set(hundredfoldSessionId, { model: opts.model, effortLevel: undefined, appendApplied: false, profileKey: launchProfileKey(opts, this.readRemoteConfig()) });
        this.lifecycle.adopt(hundredfoldSessionId, handle, { hostKey: ptyHostKey(opts) });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger.warn(`ensureIdleSpawn failed for session ${hundredfoldSessionId}: ${message}`);
        this.streams.reportError(hundredfoldSessionId, `failed to restore terminal: ${message}`);
      } finally {
        this.idleSpawning.delete(hundredfoldSessionId);
      }
    })();
  }

  /** A remote turn with its attachments where the session can open them; what
   *  could not be delivered is kept for the turn's result. */
  private async deliverAttachments(
    hundredfoldSessionId: string,
    opts: EngineRunOpts,
    host: { destination: string; sessionHome: string },
  ): Promise<EngineRunOpts> {
    // The turn asking, read before the copy: a respawn can outlive it, and by then the map holds the next turn's.
    const entry = this.active.get(hundredfoldSessionId);
    const delivered = await deliverRemoteAttachments(opts, { ...host, sessionId: hundredfoldSessionId, signal: stoppedSignal(entry) });
    if (entry) entry.notices = delivered.notices;
    return delivered.opts;
  }

  /** {@link deliverAttachments} for a warm PTY. It was staged by an earlier spawn,
   *  so its home is recomputed from the host's cached facts rather than asked of
   *  the host again. The paste is held meanwhile: a prompt submitted during the
   *  copy was typed into the terminal, and is tracked as such (observeHook). */
  private async warmTurnOpts(hundredfoldSessionId: string, opts: EngineRunOpts & { remoteHost: string }, entry: ActiveTurn): Promise<EngineRunOpts> {
    const destination = sshDestination(opts);
    const facts = cachedRemoteFacts(destination);
    if (!facts) throw new Error("cannot give attachments to the remote session: the host has not been staged this gateway boot");
    entry.holdingPaste = true;
    try {
      return await this.deliverAttachments(hundredfoldSessionId, opts, { destination, sessionHome: remoteSessionHome(facts, hundredfoldSessionId, "claude") });
    } finally {
      entry.holdingPaste = false;
    }
  }

  /** Inject a follow-up prompt into a warm PTY via bracketed-paste + CR. */
  private injectPrompt(handle: PtyHandle, opts: EngineRunOpts, confirm?: SubmitConfirmation): (() => void) | undefined {
    const proc = (handle as any)._proc as pty.IPty | undefined;
    if (!proc) return undefined;
    let text = spawnPrompt(opts);
    if (opts.attachments?.length) {
      text += buildAttachmentSuffix(opts.attachments);
    }
    return pasteAndSubmit(proc, neutralizeImagePathsForPaste(text), confirm);
  }

  subscribeWithSnapshot(
    sessionId: string,
    cb: (data: Buffer) => void,
    onControl?: (event: PtyControlEvent) => void,
  ): PtySnapshotSubscription {
    return this.streams.subscribeWithSnapshot(sessionId, cb, onControl);
  }

  restartPty(sessionId: string, opts: PtyIdleSpawnOpts): void {
    this.kill(sessionId, "Interrupted: terminal restart requested");
    this.idleSpawning.delete(sessionId);
    this.ensureIdleSpawn(sessionId, opts);
  }

  /** Write raw text to the warm PTY as a bracketed-paste + CR (same /@!-guard as injectPrompt). No-op if no warm PTY. */
  writeStdin(sessionId: string, text: string): void {
    if (isHeldSession(sessionId)) return;
    const handle = this.lifecycle.getWarm(sessionId);
    if (!handle) return;
    const proc = (handle as any)._proc as pty.IPty | undefined;
    if (!proc) return;
    pasteAndSubmit(proc, text);
  }

  writeRaw(sessionId: string, data: string): void {
    if (isHeldSession(sessionId)) return;
    const proc = (this.lifecycle.getWarm(sessionId) as any)?._proc as pty.IPty | undefined;
    if (proc) proc.write(data);
  }

  /** Resize the warm PTY + remember the geometry for the next cold spawn. */
  resizePty(sessionId: string, cols: number, rows: number): void {
    setCapped(this.lastGeom, sessionId, { cols, rows });
    this.streams.resize(sessionId, cols, rows);
    const handle = this.lifecycle.getWarm(sessionId);
    if (!handle) return;
    const proc = (handle as any)._proc as pty.IPty | undefined;
    if (!proc) return;
    try { proc.resize(cols, rows); } catch { /* PTY gone */ }
  }

  kill(sessionId: string, reason = "Interrupted"): void {
    // A gateway turn still waiting behind a turn typed in the terminal has not
    // touched the PTY: interrupting it ends the wait and nothing else. Killing
    // the PTY here would cut off the operator's own turn.
    const abortWait = this.terminalWaits.get(sessionId);
    const held = this.active.get(sessionId)?.holdingPaste === true;
    if (abortWait && (!this.active.has(sessionId) || held)) {
      // A registered turn still holding its paste has not touched
      // the PTY either: run() settles it with this reason.
      abortWait(reason);
      if (WAIT_ONLY_INTERRUPTS.has(reason)) return;
    }
    // Nor does a stop cut off the operator's turn when nothing was waiting behind it.
    if (reason === USER_STOP_INTERRUPTION_REASON && !this.active.has(sessionId) && this.typedTurnIsWorking(sessionId)) return;
    // Nor a stop of a turn still copying its attachments while the operator's runs: that ends the copy alone.
    const copying = held && !abortWait ? this.active.get(sessionId)?.resolver : undefined;
    if (copying && !copying.awaitingBackgroundRerun && WAIT_ONLY_INTERRUPTS.has(reason) && this.typedTurnIsWorking(sessionId)) {
      copying.interrupt(reason.startsWith("Interrupted") ? reason : `Interrupted: ${reason}`);
      return;
    }
    const stopping = this.backgroundStops.get(sessionId);
    if (stopping) stopping.reason = reason.startsWith("Interrupted") ? reason : `Interrupted: ${reason}`;
    this.cancelLateRecovery(sessionId);
    const e = this.active.get(sessionId);
    e?.resolver.interrupt(reason.startsWith("Interrupted") ? reason : `Interrupted: ${reason}`);
    this.deliberateReleases.set(sessionId, reason === ENGINE_SWITCHED_REASON ? "moved" : "stopped");
    try {
      this.lifecycle.releaseSession(sessionId);
    } finally {
      this.deliberateReleases.delete(sessionId);
    }
  }

  killAll(): void {
    this.shuttingDown = true;
    for (const abort of [...this.terminalWaits.values()]) abort("Interrupted: gateway shutting down");
    for (const id of new Set([...this.active.keys(), ...this.backgroundStops.keys()])) this.kill(id, "Interrupted: gateway shutting down");
    this.lifecycle.killAll();
    this.betweenTurns.settleAllNow();
  }

  /** Recycle idle warm PTYs only (org-reload). Never interrupts an in-flight
   *  turn: sessions in `this.active` are skipped, so the turn that wrote the org
   *  file runs to completion on its current persona and the next turn picks up
   *  the new one via cold respawn. */
  killIdle(): void {
    // Nor a PTY with a turn typed in the terminal running, or a gateway turn
    // waiting on one: recycling it would cut off the operator's turn.
    this.lifecycle.releaseIdle((id) => this.active.has(id) || this.terminalWaits.has(id) || this.terminalTurns.has(id));
  }

  /** Whether releasing this session's PTY now would cut a turn off: one the gateway runs, one it waits on behind the
   *  terminal, one typed into the terminal, or a background stop in progress. The predicate `killIdle` spares, plus the
   *  background stop. Separate from `isTurnRunning`, which the reconciler and /stop read. */
  holdsTurn(sessionId: string): boolean {
    return this.isTurnRunning(sessionId) || this.terminalTurns.has(sessionId);
  }

  /**
   * Whether a turn the operator typed into the terminal is working now. Its missing Stop alone does not say so: a turn
   * ended with Esc never sends one, and would otherwise keep a stop from ever ending the process. So a typed turn also
   * has to have shown output, or have a request in flight, within TYPED_TURN_STOP_QUIET_MS.
   */
  private typedTurnIsWorking(sessionId: string): boolean {
    const openedAt = this.terminalTurns.get(sessionId);
    if (openedAt === undefined || !this.lifecycle.getWarm(sessionId)) return false;
    const lastSign = Math.max(openedAt, this.lastOutputAt.get(sessionId) ?? 0);
    return Date.now() - lastSign < TYPED_TURN_STOP_QUIET_MS || this.hasActiveUpstream(sessionId);
  }

  hasOpenTypedTurn(sessionId: string): boolean {
    return this.terminalTurns.has(sessionId) && this.lifecycle.getWarm(sessionId) !== undefined;
  }

  /** True only while a turn is in flight (distinct from "PTY is warm"). */
  isTurnRunning(sessionId: string): boolean {
    // A turn waiting behind one typed in the terminal is still a turn: "send
    // now" and /stop must be able to interrupt it.
    return this.active.has(sessionId) || this.terminalWaits.has(sessionId) || this.backgroundStops.has(sessionId);
  }

  /**
   * Whether a turn that can take a message is running in this session now: its
   * own prompt is the one running (not one waiting behind a background re-run or
   * a turn typed into the terminal), the TUI is not blocked on a dialog, and the
   * transcript that shows a message was taken in is readable here. A message
   * handed over between two calls needs no transcript (see steerBetweenCalls), so
   * a session on another host takes that one too.
   */
  canSteer(sessionId: string, opts?: SteerOptions): boolean {
    const entry = this.active.get(sessionId);
    if (!entry || entry.native || (entry.remote && !opts?.betweenCalls) || entry.held || entry.holdingPaste || !entry.transcriptPath) return false;
    const { resolver } = entry;
    if (resolver.isSettled || resolver.stopFailure || resolver.promptSubmittedAt === undefined || resolver.awaitingBackgroundRerun) return false;
    // Somebody typed into the terminal during this turn: a second queued message
    // would be folded in with theirs, and what became of ours would be unclear.
    if (entry.blockedOnPermissionAt !== undefined || entry.terminalPromptQueued) return false;
    return this.steerTarget(sessionId, entry) !== undefined;
  }

  /** The PTY serving this turn, while it is alive and is the session's warm one. */
  private steerTarget(sessionId: string, entry: ActiveTurn): pty.IPty | undefined {
    const proc = entry.boundProc as (pty.IPty & { _exitCode?: number | null }) | undefined;
    if (!proc || proc._exitCode != null || this.lifecycle.getWarm(sessionId) === undefined) return undefined;
    return proc;
  }

  /**
   * Hand `prompt` to the turn running in this session, as a message typed while
   * it works. Claude Code queues it and gives it to the model at the turn's next
   * tool boundary, in the same turn (verified on 2.1.325):
   * - Taken in at a boundary: the transcript gets a `queued_command` entry and
   *   there is one Stop for the turn and the message ("steered"). Nothing is
   *   cut off, and it has no turn of its own.
   * - The turn ends first: Claude Code dequeues the message right after the
   *   Stop (about 40 ms, so it cannot be taken back) and runs it as a turn of
   *   its own: "next-turn". Running it again would answer it twice. The
   *   engine then holds the session as a terminal turn until it is over, and its
   *   answer reaches chat through the external-turn sync, like any turn typed
   *   into the terminal.
   * - Claude Code never took the paste, or the process died with it queued:
   *   "withdrawn". Nothing was delivered, and a paste left in the composer is
   *   cleared so the next turn's paste does not land behind it.
   *
   * A message queued while a Bash runs does not leave that call alone: after
   * about 7 s Claude Code moves the command to the background to deliver it
   * (verified on 2.1.353), and the model may then end its turn with the work
   * unfinished. `betweenCalls` waits for the call to end instead.
   */
  async steer(sessionId: string, prompt: string, opts?: SteerOptions): Promise<SteerOutcome> {
    // A message sent to a held session while its turn runs waits for a turn of its own.
    if (isHeldSession(sessionId)) return "withdrawn";
    const entry = this.active.get(sessionId);
    if (!entry || !this.canSteer(sessionId, opts)) return "withdrawn";
    if (!opts?.betweenCalls) return await this.typeIntoTurn(sessionId, entry, prompt, opts);
    return await new Promise<SteerOutcome>((resolve) => {
      (entry.waitingInputs ??= []).push({ prompt, stillWanted: opts.stillWanted ?? (() => true), finish: resolve });
    });
  }

  /**
   * Every call of the model's message has been resolved, so one still tracked as running fired no end hook of its own: a
   * hook or a permission rule refused it, or the hook was lost on its way. Left tracked, it would keep every input
   * waiting and every cut unarmed for the rest of the turn.
   */
  private endUnreportedCalls(entry: ActiveTurn): void {
    entry.activeTools = Math.max(0, entry.activeTools - entry.foreground.size);
    entry.blockedOnPermissionAt = undefined;
  }

  /**
   * A tool call of the turn just ended: type in the inputs waiting for that, if
   * no other call is running or about to. The returned promise holds the call's
   * hook, so the turn cannot go on to its next call before Claude Code has
   * queued them, and it takes in what is queued as it goes on. So each is read
   * in this turn, no call runs while one waits, and none is cut or moved.
   */
  private handWaitingInputsOver(sessionId: string, entry: ActiveTurn): Promise<void> | undefined {
    const between = !entry.handingOver && entry.foreground.oldest() === null && !entry.callsInMessage.moreToCome();
    // A turn about to be cut here does not go on: the input then runs as a turn of its own.
    const endsHere = !!entry.boundaryWatchers?.size || this.softInterrupts.has(sessionId);
    if (!entry.waitingInputs?.length || !between || endsHere || !this.canSteer(sessionId, { betweenCalls: true })) return undefined;
    entry.handingOver = true;
    let limit: NodeJS.Timeout | undefined;
    const held = new Promise<void>((resolve) => { limit = setTimeout(resolve, HAND_OVER_HOLD_MS); limit.unref?.(); });
    const typed = (async () => {
      while (entry.handingOver && entry.waitingInputs?.length) {
        const input = entry.waitingInputs.shift()!;
        if (!input.stillWanted()) { input.finish("withdrawn"); continue; }
        const outcome = this.typeIntoTurn(sessionId, entry, input.prompt, { betweenCalls: true });
        input.finish(outcome);
        await outcome;
      }
    })().catch((err) => { logger.warn(`InteractiveClaudeEngine: handing an input to ${sessionId}'s turn failed: ${err instanceof Error ? err.message : String(err)}`); });
    return Promise.race([typed, held]).finally(() => {
      clearTimeout(limit);
      entry.handingOver = false;
      // A cut asked for meanwhile waited for this.
      this.notifyBoundaryWatchers(entry);
    });
  }

  /**
   * The input's UserPromptSubmit fires just before Claude Code queues it, and only what is queued when the held hook is
   * let go is read at this boundary: one queued a moment later would wait behind the next call. The screen says when it
   * is. Never seen, the hold runs out, and the input is settled as one nobody saw taken in.
   */
  private async finishOnceQueued(sessionId: string, entry: ActiveTurn, steer: SteerInFlight): Promise<void> {
    let queued = false;
    await this.pollUntil(async () => {
      queued = await this.screenMatches(sessionId, (viewport) => viewportShowsQueued(viewport, steer.text));
      return queued || steer.done || !entry.handingOver;
    }, HAND_OVER_HOLD_MS);
    if (queued && entry.handingOver) steer.finish("steered");
  }

  /** Paste an input into the running turn's terminal, and settle it by what Claude Code does with it. */
  private async typeIntoTurn(sessionId: string, entry: ActiveTurn, prompt: string, opts?: SteerOptions): Promise<SteerOutcome> {
    // The rewind menu takes a CR as "confirm rewind" and drops the paste; a
    // safety dialog is the operator's to answer.
    if (await this.screenShowsRewindMenu(sessionId) || await this.screenShowsSafetyPrompt(sessionId)) return "withdrawn";
    // The turn can end, or the terminal can change hands, during that read.
    const proc = this.active.get(sessionId) === entry && this.canSteer(sessionId, opts) ? this.steerTarget(sessionId, entry) : undefined;
    if (!proc || !entry.transcriptPath) return "withdrawn";
    // Never typed into this chat: a comment that mentions the employee, or a spoken message.
    const text = neutralizeImagePathsForPaste(plainPrompt(prompt));
    const needle = steerFingerprint(text);
    // Nothing to deliver, and nothing that could be told apart in the transcript.
    if (!needle) return "withdrawn";
    return new Promise<SteerOutcome>((resolve) => {
      const steer: SteerInFlight = {
        needle,
        text,
        takenFrom: 0,
        betweenCalls: opts?.betweenCalls === true,
        lines: Math.max(1, neutralizeForPaste(text).split("\n").length),
        acknowledged: false,
        submitted: false,
        cancelSubmit: () => {},
        done: false,
        finish: (outcome) => {
          if (steer.done) return;
          steer.done = true;
          steer.cancelSubmit();
          resolve(outcome);
          this.stopSteerWatchIfIdle(entry);
        },
      };
      (entry.steers ??= []).push(steer);
      this.watchSteerTranscript(entry);
      steer.takenFrom = entry.steerWatch?.taken.length ?? 0;
      logger.info(`InteractiveClaudeEngine: handing an input to the running turn of ${sessionId}`);
      steer.cancelSubmit = pasteAndSubmit({
        write: (data: string) => {
          if (data === "\r") steer.submitted = true;
          proc.write(data);
        },
      }, text, {
        submitted: () => steer.acknowledged || steer.done || entry.resolver.isSettled,
        // Real work in flight: the message is queued, not lost (see pasteAndSubmit).
        // Nearly always so while the turn runs, which holds the CR retries until it ends: a CR the
        // TUI swallowed is then settled by settleSteers, not by onUnconfirmed.
        busy: () => this.hasActiveUpstream(sessionId) || entry.activeTools > 0,
        abortSubmit: () => this.screenShowsRewindMenu(sessionId),
        onRetry: (attempt) => logger.warn(`InteractiveClaudeEngine: steered input unacknowledged for ${sessionId} — re-sending CR (attempt ${attempt})`),
        // Never took it: respawning would cut the turn off, so clear what the composer holds.
        onUnconfirmed: (attempts) => {
          logger.warn(`InteractiveClaudeEngine: steered input still unacknowledged for ${sessionId} after ${attempts} re-sent CRs; withdrawing it`);
          this.clearComposer(proc, steer.lines);
          steer.finish("withdrawn");
        },
      });
    });
  }

  /**
   * Look in the turn's transcript for the entries that show it took a steered
   * input in, until none is outstanding. Starts from the end of the file as it
   * is now: the entry is written after the input was sent.
   */
  private watchSteerTranscript(entry: ActiveTurn): void {
    if (entry.steerWatch || entry.remote || !entry.transcriptPath) return;
    let offset = 0;
    try { offset = fs.statSync(entry.transcriptPath).size; } catch { /* not written yet: from the start */ }
    const timer = setInterval(() => this.lookForSteerFolds(entry), STEER_FOLD_POLL_MS);
    timer.unref?.();
    entry.steerWatch = { offset, taken: [], timer };
  }

  private lookForSteerFolds(entry: ActiveTurn): void {
    const watch = entry.steerWatch;
    if (!watch || !entry.transcriptPath) return;
    const { text, next } = readAppendedLines(entry.transcriptPath, watch.offset);
    watch.offset = next;
    if (text) watch.taken.push(...queuedPromptsTakenIn(text));
    for (const steer of entry.steers ?? []) {
      if (steer.done) continue;
      // Merged messages are one entry holding each input.
      if (!watch.taken.slice(steer.takenFrom).some((taken) => taken.includes(steer.needle))) continue;
      logger.info("InteractiveClaudeEngine: the running turn took the steered input in");
      steer.finish("steered");
    }
  }

  private stopSteerWatchIfIdle(entry: ActiveTurn): void {
    if (!entry.steerWatch || entry.steers?.some((s) => !s.done)) return;
    clearInterval(entry.steerWatch.timer);
    entry.steerWatch = undefined;
  }

  /**
   * Moving a running Bash to the background is what Ctrl+B does, so a soft interrupt keeps the command: Esc
   * alone SIGTERMs it. Claude Code 2.1.330 never backgrounds on Esc, and pasting a message into a turn that
   * is running a command queues it, and moves the command to the background some seconds later (see steer).
   */
  readonly softInterruptPreservesForegroundWork = true;

  /** The tool call that has run longest in the foreground of this session's turn, from the hook stream. */
  foregroundWork(sessionId: string): ForegroundWork | null {
    const entry = this.active.get(sessionId);
    // A call waiting on a permission dialog is not running yet; a held paste means the hooks are another turn's.
    if (!entry || entry.resolver.isSettled || entry.holdingPaste || entry.blockedOnPermissionAt !== undefined) return null;
    return entry.foreground.oldest();
  }

  /**
   * End the running turn and keep the process, and with it the work the turn started: a running Bash is
   * moved to a background task first (Ctrl+B), then Esc ends the turn. A `<task-notification>` wakes the
   * session when the command ends, as for any background task. Never releases the PTY.
   *
   * Esc never reaches work it would abort. With a running call Ctrl+B cannot move (an MCP call, a
   * sub-agent), or a Bash that was not reported moved within BACKGROUND_ACK_MS, the turn is left running
   * and the outcome is `unsupported`: the caller steers instead.
   *
   * Esc fires no Stop hook, so this settles the turn itself as interrupted. Before that it waits for the
   * TUI to stop running and empties the composer: with nothing produced yet, Esc puts the turn's prompt
   * back there, and the next turn's paste would land behind it. That is done before settling because the
   * next turn can start the moment this one settles.
   */
  softInterrupt(sessionId: string, reason: string): Promise<SoftInterruptOutcome> {
    const running = this.softInterrupts.get(sessionId);
    if (running) return running;
    const done = this.performSoftInterrupt(sessionId, reason).catch((err): SoftInterruptOutcome => {
      logger.warn(`InteractiveClaudeEngine: soft interrupt of ${sessionId} failed: ${err instanceof Error ? err.message : String(err)}`);
      return { ended: false, reason: "unsupported" };
    }).finally(() => { this.softInterrupts.delete(sessionId); });
    this.softInterrupts.set(sessionId, done);
    return done;
  }

  private async performSoftInterrupt(sessionId: string, reason: string): Promise<SoftInterruptOutcome> {
    const entry = this.active.get(sessionId);
    const proc = entry ? this.steerTarget(sessionId, entry) : undefined;
    if (!entry || !proc || entry.native || entry.holdingPaste || entry.resolver.isSettled) return { ended: false, reason: "no_turn" };
    // The Rewind menu owns the keyboard: Esc would close it and end nothing.
    if (await this.screenShowsRewindMenu(sessionId)) return { ended: false, reason: "unsupported" };
    const turnOver = () => this.active.get(sessionId) !== entry || entry.resolver.isSettled;
    if (turnOver()) return { ended: false, reason: "no_turn" };
    // Ctrl+B cannot move an MCP call or a sub-agent, and Esc would abort it: leave the turn running.
    if (entry.foreground.hasUnbackgroundable()) return { ended: false, reason: "unsupported" };

    const moving = entry.foreground.backgroundable();
    const backgrounded: BackgroundedWork[] = [];
    if (moving.length) {
      logger.info(`InteractiveClaudeEngine: moving ${moving.length} running command(s) of ${sessionId} to the background`);
      // Claude Code ignores Ctrl+B for the first few seconds of a command, so press it again until it takes.
      // Esc straight after a Ctrl+B that took still keeps the command, but its task id then reaches no hook.
      let pressedAt = Date.now();
      proc.write(BACKGROUND_KEY);
      await this.pollUntil(() => {
        if (turnOver() || moving.every((id) => entry.movedToBackground.has(id))) return true;
        if (Date.now() - pressedAt >= BACKGROUND_RETRY_MS) {
          pressedAt = Date.now();
          proc.write(BACKGROUND_KEY);
        }
        return false;
      }, BACKGROUND_ACK_MS);
      // Esc over a command that was not moved would SIGTERM it: leave the turn running, and let the caller steer.
      if (!turnOver() && !moving.every((id) => entry.movedToBackground.has(id))) {
        logger.warn(`InteractiveClaudeEngine: ${sessionId}'s running command was not reported moved to the background after ${BACKGROUND_ACK_MS} ms; leaving its turn running`);
        return { ended: false, reason: "unsupported" };
      }
      for (const id of moving) {
        const moved = entry.movedToBackground.get(id);
        if (moved) backgrounded.push(moved);
      }
    }
    // The turn ended by itself meanwhile: nothing left to interrupt, and Esc would hit whatever runs next.
    if (turnOver()) return { ended: true, backgrounded };

    await this.endTurnWithEsc(sessionId, entry, proc, reason);
    return { ended: true, backgrounded };
  }

  /**
   * Press Esc and settle the turn as interrupted once the TUI has stopped running it. The caller has
   * checked that no running call would be aborted by it; the key is written before the first await.
   */
  private async endTurnWithEsc(sessionId: string, entry: ActiveTurn, proc: Pick<pty.IPty, "write">, reason: string): Promise<void> {
    const turnOver = () => this.active.get(sessionId) !== entry || entry.resolver.isSettled;
    logger.info(`InteractiveClaudeEngine: soft-interrupting ${sessionId}'s turn (${reason})`);
    proc.write(INTERRUPT_KEY);
    await this.pollUntil(async () => turnOver() || !(await this.screenShowsTurnRunning(sessionId)), INTERRUPT_SETTLE_MS);
    if (!turnOver()) {
      proc.write(composerClearKeys(entry.promptLines));
      entry.resolver.interrupt(reason.startsWith("Interrupted") ? reason : `Interrupted: ${reason}`);
      // The next turn must not start until this one has torn down.
      await this.pollUntil(() => this.active.get(sessionId) !== entry, INTERRUPT_SETTLE_MS);
    }
  }

  /** Whether the turn is between two tool calls: the model has written something Esc keeps (see producedOutput), and no call of its own is running or waiting on a dialog. */
  private atToolBoundary(entry: ActiveTurn): boolean {
    return entry.producedOutput === true && !entry.resolver.isSettled && !entry.holdingPaste && !entry.handingOver
      && entry.blockedOnPermissionAt === undefined && entry.foreground.oldest() === null;
  }

  private notifyBoundaryWatchers(entry: ActiveTurn): void {
    if (!entry.boundaryWatchers?.size) return;
    for (const watcher of [...entry.boundaryWatchers]) watcher();
  }

  /**
   * End the session's running turn between two tool calls, never inside one: the turn is cut the moment none
   * of its calls is running (a PostToolUse seen for every PreToolUse), by Esc and with the process kept, so
   * nothing a call was writing is lost. `softInterrupt` would instead move a running Bash to the background,
   * and abort an MCP call or a sub-agent; this waits for the call to end, as the OpenCode engine does.
   *
   * - A call running in the foreground (a Bash, an MCP call, a sub-agent the turn waits on) is a call in
   *   flight. Work the turn left in the background (a background Bash, a background sub-agent, a Monitor) is
   *   not: Esc ends the turn and leaves it running, and its task-notification wakes the session later.
   * - A turn that is only generating has no call running and is cut at once, once it has written something (streamed
   *   text or a tool call): before that Esc would take its prompt out of the conversation, so the cut waits for it.
   * - Past `waitMs` the answer is "waiting", and the cut stays armed for the boundary until the turn ends or
   *   `beforeAbort` calls it off. A call whose end hook never comes keeps the cut waiting until the turn ends.
   * - The key is written in the same tick as the last check that no call is running, so only a call the
   *   model starts within the few milliseconds the hook takes to reach the TUI can still be hit.
   * - Not a turn this can stop: a Claude-native command, a remote session, a turn behind a Rewind menu.
   */
  interruptAtToolBoundary(sessionId: string, reason: string, opts: { waitMs: number; beforeAbort?: () => boolean }): Promise<ToolBoundaryOutcome> {
    const entry = this.active.get(sessionId);
    if (!entry || entry.resolver.isSettled || this.softInterrupts.has(sessionId)) return Promise.resolve("over");
    if (entry.native || entry.remote || !this.steerTarget(sessionId, entry)) return Promise.resolve("unsupported");
    return new Promise<ToolBoundaryOutcome>((resolve) => {
      const watchers = (entry.boundaryWatchers ??= new Set());
      let answered = false;
      let acting = false;
      const answer = (outcome: ToolBoundaryOutcome): void => {
        if (answered) return;
        answered = true;
        clearTimeout(timer);
        resolve(outcome);
      };
      const timer = setTimeout(() => answer("waiting"), opts.waitMs);
      timer.unref?.();
      const stop = (outcome: ToolBoundaryOutcome): void => {
        watchers.delete(check);
        answer(outcome);
      };
      const act = async (): Promise<void> => {
        // The Rewind menu owns the keyboard: Esc would close it and end nothing.
        const rewind = await this.screenShowsRewindMenu(sessionId);
        acting = false;
        if (this.active.get(sessionId) !== entry || entry.resolver.isSettled) return stop("over");
        if (rewind) return stop("unsupported");
        // A call may have started while the screen was read: wait for the next boundary.
        if (!this.atToolBoundary(entry)) return;
        const proc = this.steerTarget(sessionId, entry);
        if (!proc || entry.native) return stop("unsupported");
        if (this.softInterrupts.has(sessionId) || (opts.beforeAbort && !opts.beforeAbort())) return stop("over");
        watchers.delete(check);
        const ending = this.endTurnWithEsc(sessionId, entry, proc, reason)
          .catch((err) => { logger.warn(`InteractiveClaudeEngine: cutting ${sessionId}'s turn at a tool boundary failed: ${err instanceof Error ? err.message : String(err)}`); })
          .then((): SoftInterruptOutcome => ({ ended: true, backgrounded: [] }))
          .finally(() => { this.softInterrupts.delete(sessionId); });
        this.softInterrupts.set(sessionId, ending);
        answer("interrupted");
      };
      const check = (): void => {
        if (acting) return;
        if (this.active.get(sessionId) !== entry || entry.resolver.isSettled) return stop("over");
        if (!this.atToolBoundary(entry)) return;
        acting = true;
        void act();
      };
      watchers.add(check);
      check();
    });
  }

  /** Whether the TUI's footer still says a turn is running. Fails open, like the other screen reads. */
  private async screenShowsTurnRunning(sessionId: string): Promise<boolean> {
    return this.screenMatches(sessionId, viewportShowsTurnRunning);
  }

  private async pollUntil(done: () => boolean | Promise<boolean>, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (await done()) return true;
      if (Date.now() >= deadline) return false;
      await new Promise<void>((resolve) => { const t = setTimeout(resolve, SOFT_INTERRUPT_POLL_MS); t.unref?.(); });
    }
  }

  /** Empty the TUI's composer of an unsent paste. Ctrl+U deletes one line, and each line break takes another. */
  private clearComposer(proc: Pick<pty.IPty, "write">, lines: number): void {
    proc.write("\x15".repeat(2 * lines));
  }

  /**
   * The turn is over. Inputs it already took in were settled as they were seen;
   * for the rest, one last look at the transcript, then:
   * - acknowledged, process alive: Claude Code runs it as a turn of its own (see
   *   steer), which the next gateway turn must wait for;
   * - process gone: it died queued, never delivered;
   * - never acknowledged: not delivered, once what the composer holds is cleared.
   *   Where the submit was written, its acknowledgement may only be late: wait
   *   for it briefly rather than answer the input twice.
   */
  private settleSteers(sessionId: string, entry: ActiveTurn): void {
    // Never typed in: they run as turns of their own.
    for (const input of entry.waitingInputs?.splice(0) ?? []) input.finish("withdrawn");
    const pending = entry.steers?.filter((s) => !s.done);
    if (!pending?.length) return;
    this.lookForSteerFolds(entry);
    const proc = this.steerTarget(sessionId, entry);
    for (const steer of pending) {
      if (steer.done) continue;
      if (!proc) { steer.finish("withdrawn"); continue; }
      if (steer.acknowledged) {
        entry.terminalPromptQueued = true;
        steer.finish("next-turn");
        continue;
      }
      if (!steer.submitted) {
        this.clearComposer(proc, steer.lines);
        steer.finish("withdrawn");
        continue;
      }
      const waiting = this.lateSteers.get(sessionId) ?? [];
      waiting.push(steer);
      this.lateSteers.set(sessionId, waiting);
      const lateAck = setTimeout(() => {
        const rest = (this.lateSteers.get(sessionId) ?? []).filter((s) => s !== steer);
        if (rest.length) this.lateSteers.set(sessionId, rest); else this.lateSteers.delete(sessionId);
        if (steer.done) return;
        // The composer is the next turn's once that has begun pasting into it.
        if (!this.active.has(sessionId) && (this.lifecycle.getWarm(sessionId) as { _proc?: unknown } | undefined)?._proc === proc && this.steerTarget(sessionId, entry)) {
          this.clearComposer(proc, steer.lines);
        }
        steer.finish("withdrawn");
      }, STEER_ACK_GRACE_MS);
      lateAck.unref?.();
    }
  }

  /** Observable progress for the in-flight turn, or undefined if none is running.
   *
   *  isTurnRunning() answers "does the gateway think a turn exists" — it is a
   *  bookkeeping lookup, so it stays true for a wedged turn forever. This answers
   *  the question that actually matters: is that turn *getting anywhere*. The
   *  reconciler uses it to catch hangs the heartbeat cannot (the heartbeat runs for
   *  as long as run() is pending, so a fresh heartbeat proves only that the gateway
   *  is still waiting), and serializeSession uses it to show stall in the UI.
   *
   *  PTY output alone is a weak signal — the TUI redraws its footer while idle at
   *  the prompt — so hooks and tool state are reported alongside it and callers
   *  weigh them together. */
  /** Single registration: a gateway turn started/stopped waiting behind a turn
   *  typed in the terminal. The gateway relays it as `session:terminal-wait`. */
  onTerminalWait(cb: (sessionId: string, waiting: boolean) => void): void {
    this.terminalWaitCb = cb;
  }

  turnProgress(sessionId: string): TurnProgress | undefined {
    const entry = this.active.get(sessionId);
    const waitStartedAt = this.terminalWaitStartedAt.get(sessionId);
    if (!entry && waitStartedAt !== undefined) {
      return { lastProgressAt: waitStartedAt, awaitingSubmit: false, activeTools: 0, activeUpstream: false, waitingForTerminalTurn: true };
    }
    if (!entry) return undefined;
    return {
      lastProgressAt: Math.max(entry.startedAt, entry.lastHookAt, this.lastOutputAt.get(sessionId) ?? 0),
      // Held behind a background re-invocation, the prompt has not been sent
      // yet: "not accepted by the engine" would be wrong, and resending it
      // from the CLI view would duplicate it.
      awaitingSubmit: !entry.promptSubmitted && !entry.holdingPaste,
      activeTools: entry.activeTools,
      activeUpstream: this.hasActiveUpstream(sessionId),
      ...(waitStartedAt !== undefined ? { waitingForTerminalTurn: true } : {}),
    };
  }

  /** True iff a warm PTY exists for this session (in the lifecycle manager). */
  hasWarmPty(sessionId: string): boolean {
    return this.lifecycle.getWarm(sessionId) !== undefined;
  }

  /** Track viewing state from the frontend. Called by pty-ws on `viewing` messages
   *  from CliTerminal (mount/unmount + Page Visibility). Ref-counted so multiple tabs
   *  viewing the same session keep it warm until the last one leaves. */
  setViewing(sessionId: string, viewing: boolean): void {
    if (viewing) this.lifecycle.viewerEnter(sessionId);
    else this.lifecycle.viewerLeave(sessionId);
  }

  /** InterruptibleEngine.isAlive — true if a turn OR a warm PTY exists. */
  isAlive(sessionId: string): boolean {
    return this.active.has(sessionId) || this.lifecycle.getWarm(sessionId) !== undefined;
  }

  /** Keep listening for a late Stop after an API-error settle. Public visibility
   *  is for tests; used by run() and kill(). No-op when the caller didn't provide
   *  onLateRecovery. */
  armLateRecovery(hundredfoldSessionId: string, opts: EngineRunOpts): void {
    if (!opts.onLateRecovery) return;
    this.cancelLateRecovery(hundredfoldSessionId);
    const timer = setTimeout(() => this.cancelLateRecovery(hundredfoldSessionId), LATE_RECOVERY_WINDOW_MS);
    timer.unref?.();
    this.lateRecovery.set(hundredfoldSessionId, { timer });
    this.hookRegistry.register(hundredfoldSessionId, (h) => {
      // A new prompt means the failed turn is over and someone typed in the
      // terminal: its Stop is theirs, not a late recovery. Step aside
      // so it reaches the external-turn sync.
      if (h.hook_event_name === "UserPromptSubmit") {
        logger.info(`InteractiveClaudeEngine: late recovery for ${hundredfoldSessionId} abandoned — a new prompt started in the terminal`);
        this.cancelLateRecovery(hundredfoldSessionId);
        return;
      }
      if (h.hook_event_name !== "Stop") return;
      const text = String(h.last_assistant_message ?? "");
      const sid = typeof h.session_id === "string" ? h.session_id : "";
      this.cancelLateRecovery(hundredfoldSessionId);
      const safeText = sanitizeAssistantText(text);
      if (safeText.trim()) {
        logger.info(`InteractiveClaudeEngine: late Stop superseded failed turn for ${hundredfoldSessionId}`);
        opts.onLateRecovery?.({ result: safeText, sessionId: sid });
      } else {
        logger.info(`InteractiveClaudeEngine: late Stop with no text for ${hundredfoldSessionId} — recovery abandoned`);
      }
    });
  }

  /** Tear down a pending late-recovery listener (new turn starting / kill / expiry). */
  cancelLateRecovery(hundredfoldSessionId: string): void {
    const lr = this.lateRecovery.get(hundredfoldSessionId);
    if (!lr) return;
    clearTimeout(lr.timer);
    this.lateRecovery.delete(hundredfoldSessionId);
    this.hookRegistry.unregister(hundredfoldSessionId);
  }
}
