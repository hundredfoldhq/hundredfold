export type StreamDeltaType = "text" | "text_snapshot" | "thinking" | "tool_use" | "tool_update" | "tool_result" | "status" | "error" | "context" | "block";

export type { CompanyChangedEvent } from "./gateway-events.js";

export type { NoteDocument, NoteFolder, NoteStoreResult, NoteSummary } from "./note-types.js";

import type { SessionFallbackMode, StoredFallbackTarget } from "./session-fallback-config.js";
import type { ToolDetail, ToolFull } from "./tool-detail.js";
import type { ToolImage } from "./tool-images.js";
import type { MessageMedia } from "../sessions/message-row.js";

/** Generous but bounded body size for durable communication-card metadata. */
export const STRUCTURED_MESSAGE_BODY_MAX_CHARS = 16_000;

export type ChatBlockType =
  | "task-list"
  | "delegation"
  | "dispatch"
  | "todo-activity"
  | "workflow-definition"
  | "workflow-run"
  | "decision";
export type ChatBlockStatus = "queued" | "dispatched" | "running" | "waiting" | "done" | "completed" | "error";
export type ChatBlockOp = "put" | "patch" | "remove";

/** Correlation metadata authored only by verified server mutation paths. */
export type ActivityReceipt = JsonObject & {
  id: string;
  operationId: string;
  toolName: string;
};

export type TodoActivityPayload = JsonObject & {
  todoId: string;
  action: string;
  status: string;
  assignee?: string | null;
  actor?: string | null;
  updatedAt?: string;
  preview?: string;
  latestError?: string | null;
  activityReceipt?: ActivityReceipt;
};

export type WorkflowDefinitionActivityPayload = JsonObject & {
  workflowId: string;
  action: string;
  definitionStatus: string;
  updatedAt?: string;
  openPath?: string;
  preview?: string;
  latestError?: string | null;
  activityReceipt?: ActivityReceipt;
};

export type WorkflowRunActivityPayload = JsonObject & {
  workflowId: string;
  runId: string;
  action: string;
  runStatus: string;
  startedAt?: string;
  endedAt?: string | null;
  completedSteps?: number;
  totalSteps?: number;
  parkedDescription?: string;
  openPath?: string;
  preview?: string;
  latestError?: string | null;
  activityReceipt?: ActivityReceipt;
};

export type ChatBlock = JsonObject & {
  id: string;
  type: ChatBlockType;
  version: number;
  /** Monotonic server operation order for independent activity mutations that
   * may share the same domain version (for example Workflow trigger changes). */
  activityOrder?: number;
  status?: ChatBlockStatus;
  sourceEngine?: string;
  title?: string;
  summary?: string;
  payload: JsonObject;
};

export type ChatBlockEnvelope = JsonObject & {
  op: ChatBlockOp;
  block: ChatBlock;
};

export interface StreamDelta {
  type: StreamDeltaType;
  content: string;
  toolName?: string;
  toolId?: string;
  /** Stable server-authored activity block id carried only by a successful
   * matching tool result. Persisted onto that exact tool row for reload. */
  activityReceiptId?: string;
  /** The background sub-agent an `Agent`/`Task` call launched, carried only by its
   *  successful tool result (`status: "async_launched"`). Persisted on the tool row's
   *  meta so the card can open the sub-agent's transcript once the popup row is gone. */
  agentId?: string;
  /** First 200 chars of the stringified tool input. */
  input?: string;
  /** What the call's card shows: its input, output and failure, redacted and bounded
   *  (see shared/tool-detail.ts). On `tool_use` when the engine has the input by then,
   *  on `tool_update` when it learns the input after the call was announced, and on
   *  `tool_result` with the output. Stored on the tool row's `meta.tool`. */
  toolDetail?: ToolDetail;
  /** The whole of the call's input and output, when `toolDetail` was cut (it then carries `full: true`).
   *  Kept by the session's stream writer, which takes it off the delta before the delta goes anywhere. */
  toolFull?: ToolFull;
  /** The pictures a tool result carried, in memory. The session's stream writer stores them as files and
   *  puts their references on `toolDetail.images`; they never leave the gateway on a stream event. */
  toolImages?: ToolImage[];
  /** Set on a `tool_use` made inside a sub-agent (a sidechain) rather than by
   *  the session's main agent. Persisted on the tool row's meta. */
  sidechain?: boolean;
  /** Structured chat-view UI update. CLI and connector transports may ignore it. */
  block?: ChatBlockEnvelope;
  /** The text block this delta belongs to (on `text`/`text_snapshot`) or ends (on a
   *  main-agent `tool_use` and on `block`), as the turn's partial writer numbers it.
   *  Ids rise through a gateway's lifetime, so a later block has a larger id. */
  streamBlock?: number;
  /** On `text`/`text_snapshot`: how much of the block's text came before this chunk
   *  (0 for a snapshot, which replaces the block). With `streamBlock`, a view that
   *  joined mid-block can line the chunk up against a read's `liveStream` text. */
  offset?: number;
}

/** The text block a turn is streaming, as `GET /api/sessions/:id` reports it while
 *  the turn runs: its id, its whole text so far (ahead of the debounced stored row)
 *  and the id of that stored row, if one was written yet. */
export interface LiveStreamBlock {
  block: number;
  text: string;
  messageId: string | null;
}

export interface Engine {
  name: string;
  /** Can run a turn with no tools and a replaced system prompt (`EngineRunOpts.quick`). */
  supportsQuick?: boolean;
  run(opts: EngineRunOpts): Promise<EngineResult>;
}

export interface InterruptibleEngine extends Engine {
  /** Kill a running engine process for a specific Hundredfold session. */
  kill(sessionId: string, reason?: string): void;
  /** Check if a live engine process is still running for this session. */
  isAlive(sessionId: string): boolean;
  /** Kill all live engine processes during gateway shutdown. */
  killAll(): void;
  /** Recycle only IDLE warm PTYs (no in-flight turn), leaving active turns
   *  untouched. Used on org-reload so the next turn cold-respawns with the fresh
   *  persona without interrupting a turn that is currently running. Engines with
   *  no warm-PTY reuse (batch engines spawn fresh per turn) implement this as a
   *  no-op — there is nothing idle to recycle and live processes are active turns. */
  killIdle(): void;
}

export function isInterruptibleEngine(engine: Engine): engine is InterruptibleEngine {
  return "kill" in engine && "isAlive" in engine && "killAll" in engine;
}

/** An engine whose process can be running a turn the operator typed into its terminal, which no gateway turn owns. */
export interface TypedTurnEngine extends Engine {
  /** Whether the session's process is up with such a turn open in it, however long that turn has been silent. Ending the
   *  process forgets the turn, so asked after a stop this says whether the stop left the process up. */
  hasOpenTypedTurn(sessionId: string): boolean;
}

export function mayHaveTypedTurn(engine: Engine): engine is TypedTurnEngine {
  return typeof (engine as Partial<TypedTurnEngine>).hasOpenTypedTurn === "function";
}

/** An engine that may run a session's turns on a server that outlives them, in the session's scope. */
export interface SessionServerEngine extends Engine {
  /** Takes that server out of use after a stop. Resolves when its scope may be ended; null when it has none to wait for. */
  retireServer(sessionId: string): Promise<void> | null;
}

export function mayHaveSessionServer(engine: Engine): engine is SessionServerEngine {
  return typeof (engine as Partial<SessionServerEngine>).retireServer === "function";
}

/** Observable progress of an in-flight engine turn. Reported by engines that can
 *  distinguish "a turn exists" from "a turn is getting somewhere" — the gateway's
 *  turn heartbeat cannot, because it ticks for exactly as long as run() is pending
 *  and so reads healthy for a permanently wedged turn. */
export interface TurnProgress {
  /** Newest of: turn start, last hook, last engine output. */
  lastProgressAt: number;
  /** The prompt was handed to the engine but never acknowledged as started. */
  awaitingSubmit: boolean;
  /** Local tool calls in flight. A long tool is real work, not a stall. */
  activeTools: number;
  /** Upstream API requests in flight (background subagents/tasks). */
  activeUpstream: boolean;
  /** The turn has not started: it is waiting for a turn the operator typed
   *  into the terminal to finish. Waiting, not stalled. */
  waitingForTerminalTurn?: boolean;
}

export interface TurnProgressEngine extends Engine {
  turnProgress(sessionId: string): TurnProgress | undefined;
}

export function reportsTurnProgress(engine: Engine): engine is TurnProgressEngine {
  return typeof (engine as Partial<TurnProgressEngine>).turnProgress === "function";
}

/** What became of an input handed to a running turn with {@link SteerableEngine.steer}. */
export type SteerOutcome =
  /** The running turn took it in. */
  | "steered"
  /** The turn ended first and the input could not be taken back: the engine runs it by itself, right after that turn. */
  | "next-turn"
  /** Taken back out, or never given to a turn: the caller runs it as a turn of its own. */
  | "withdrawn";

export interface SteerOptions {
  /** Hand the input over only while no tool call of the turn is running, so that no call is moved to the background for it. The wait lasts as long as the call. */
  betweenCalls?: boolean;
  /** Asked right before an input that waited is handed over; false takes it back (`"withdrawn"`). */
  stillWanted?: () => boolean;
}

/**
 * An engine that can hand a new input to a turn already running, so the model
 * reads it at its next step rather than after the whole turn. The gateway
 * hands an operator's Todo mention to a turn this way; for an engine without
 * it the mention waits at the head of the session's queue, never cutting the
 * running turn off.
 */
export interface SteerableEngine extends Engine {
  /** Whether a turn that can take a steered input is running in this session now. */
  canSteer(sessionId: string, opts?: SteerOptions): boolean;
  /**
   * Hand `prompt` to the turn running in this session. Resolves `"steered"`
   * once the turn has taken the input in, and `"next-turn"` when the turn ended
   * first and the input could no longer be taken back. The engine has it in both
   * cases, so running it again would deliver it twice. Resolves `"withdrawn"`
   * when the turn ended without taking it and it was taken back out, or when no
   * turn could take it: the caller then runs it as a turn of its own. Never rejects.
   */
  steer(sessionId: string, prompt: string, opts?: SteerOptions): Promise<SteerOutcome>;
}

export function isSteerableEngine(engine: Engine): engine is SteerableEngine {
  const candidate = engine as Partial<SteerableEngine>;
  return typeof candidate.canSteer === "function" && typeof candidate.steer === "function";
}

/** How a request to stop a turn between two tool calls ended. */
export type ToolBoundaryOutcome =
  /** The turn was aborted at a boundary. */
  | "interrupted"
  /** A call was still executing after the wait. The abort stays armed for the boundary, and goes ahead only if `beforeAbort` still agrees. */
  | "waiting"
  /** The turn ended before it reached a boundary: nothing was aborted. */
  | "over"
  /** This engine, or this turn of it, cannot be stopped at a boundary. */
  | "unsupported";

/**
 * An engine that can end a running turn between two tool calls, so that nothing
 * a call was writing is cut off. {@link InterruptibleEngine.kill} cannot promise
 * that: on Claude it ends the whole process, with its tool call, background
 * shells and subagents.
 */
export interface BoundaryInterruptibleEngine extends InterruptibleEngine {
  /**
   * Abort the session's running turn once no tool call is executing, waiting up
   * to `waitMs` for that; see {@link ToolBoundaryOutcome}. `beforeAbort` is asked
   * right before the abort, and a `false` answer calls it off.
   */
  interruptAtToolBoundary(sessionId: string, reason: string, opts: { waitMs: number; beforeAbort?: () => boolean }): Promise<ToolBoundaryOutcome>;
}

export function isBoundaryInterruptibleEngine(engine: Engine): engine is BoundaryInterruptibleEngine {
  return isInterruptibleEngine(engine) && typeof (engine as Partial<BoundaryInterruptibleEngine>).interruptAtToolBoundary === "function";
}

/** A tool call running in the foreground of a session's turn. */
export interface ForegroundWork {
  tool: string;
  /** Epoch ms the call started. */
  startedAt: number;
  description: string | null;
  /**
   * Whether a soft interrupt now would move this call to the background rather
   * than abort it. Claude Code can background a running Bash (Ctrl+B) but not an
   * MCP call or a sub-agent, so this is per call, not per engine.
   */
  backgroundable: boolean;
}

/** Work an engine moved to the background while ending a turn softly. */
export interface BackgroundedWork {
  taskId: string;
  description: string | null;
}

/** What {@link SoftInterruptibleEngine.softInterrupt} did. */
export type SoftInterruptOutcome =
  | { ended: true; backgrounded: BackgroundedWork[] }
  /** No turn was running. */
  | { ended: false; reason: "no_turn" | "unsupported" };

/**
 * An engine that can end a running turn without ending its process, so a
 * voice barge-in does not cost a respawn or kill the turn's background work.
 * Contract: specs/009-voice-mode/contracts/providers.md.
 */
export interface SoftInterruptibleEngine extends Engine {
  /**
   * Whether this engine can ever move a running foreground call to the
   * background on a soft interrupt (Claude Code: a Bash, via Ctrl+B). Reported
   * to clients as `ready.backgrounding`; whether a particular call can be is
   * {@link ForegroundWork.backgroundable}.
   */
  readonly softInterruptPreservesForegroundWork: boolean;
  /** The tool call running in the foreground of this session's turn, if any. */
  foregroundWork(sessionId: string): ForegroundWork | null;
  /**
   * Stop the running turn now, keeping the engine process (and, where
   * `softInterruptPreservesForegroundWork`, its foreground work, moved to the
   * background). Resolves once the engine is ready for the next turn. Never
   * rejects.
   */
  softInterrupt(sessionId: string, reason: string): Promise<SoftInterruptOutcome>;
}

export function isSoftInterruptibleEngine(engine: Engine): engine is SoftInterruptibleEngine {
  const candidate = engine as Partial<SoftInterruptibleEngine>;
  return typeof candidate.softInterrupt === "function" && typeof candidate.foregroundWork === "function";
}

/**
 * Where an engine session actually executes. Absent on every field = the gateway
 * host, which is every employee today. When `remoteHost` is set the session is
 * spawned through `ssh` instead, and `remoteCwd` — not {@link EngineRunOpts.cwd}
 * — is the working directory the engine sees.
 *
 * `remoteCwd` is validated against `config.remote.root` at org-load time and
 * again immediately before the spawn command is built. Both checks matter: the
 * first fails a bad config loudly at boot, the second is what actually stands
 * between a mutated in-memory Employee and an unattended
 * `--dangerously-skip-permissions` session outside the sandbox.
 */
export interface RemoteTarget {
  /** Hostname or ssh alias of the machine that runs the engine. */
  remoteHost?: string;
  /** SSH user on {@link remoteHost}. Defaults to ssh's own resolution when unset. */
  remoteUser?: string;
  /** Working directory ON the remote host. Must resolve under `config.remote.root`. */
  remoteCwd?: string;
  /** `CLAUDE_CONFIG_DIR` for this employee's sessions on the remote host, overriding `remote.claudeConfigDir`;
   *  per employee because one machine commonly holds several profiles. Unset on both: the remote user's default. */
  remoteClaudeConfigDir?: string;
}

/** A target as a session runs it (`employeeRemoteTarget`, FR-061), never read from YAML. A scoped
 *  session's `remoteCwd` is its department's stage directory, and the employee's own is its work area. */
export interface SessionRemoteTarget extends RemoteTarget {
  remoteDepartment?: string;
  remoteWorkArea?: string;
}

export interface EngineRunOpts extends SessionRemoteTarget {
  prompt: string;
  /** The part of `prompt` the operator typed, word for word. The rest is plain text to the engine (shared/plain-prompt.ts);
   *  absent means all of it is. */
  typedText?: string;
  claudeProfile?: import("./claude-profile.js").ClaudeProfile; // local only; null/unset = the gateway's own
  resumeSessionId?: string;
  systemPrompt?: string;
  /** Canonical platform/session metadata refresh for a resumed native transcript.
   *  Presence is an explicit dispatch-layer decision; resumeSessionId alone must
   *  never imply that platform context is dirty. */
  platformContextRefresh?: string;
  cwd: string;
  bin?: string;
  model?: string;
  effortLevel?: string;
  attachments?: string[];
  /** Those of `attachments` that came with an earlier message, one an interrupt kept from the engine. A remote host
   *  that cannot be given one runs the turn without it, and the agent is told; any other it cannot be given fails the turn. */
  heldAttachments?: string[];
  /** Extra CLI flags to pass to the engine binary (e.g. ["--chrome"]) */
  cliFlags?: string[];
  /** Path to the MCP config JSON file passed as `--mcp-config` to Claude Code. The Claude engine sets it from
   *  {@link resolvedMcp} when it starts a process on this machine; callers of `run` pass `resolvedMcp` alone. */
  mcpConfigPath?: string;
  /** In-memory resolved MCP server set for this session's employee, threaded to
   *  ALL MCP-capable engines (Tier 1: claude/codex/hermes). Claude also consumes
   *  its servers via {@link mcpConfigPath} (the `--mcp-config` temp file) today;
   *  the other capable engines' adapters read this payload directly in a later
   *  slice (GRS-012b/012c). Unset when the session's engine is not MCP-capable or
   *  no servers resolve. Kept in-memory (never written to disk for non-Claude
   *  engines), so this does not extend the resolver's temp-file secret exposure. */
  resolvedMcp?: ResolvedMcpConfig;
  onStream?: (delta: StreamDelta) => void;
  /** Unique Hundredfold session ID for tracking the spawned process. */
  sessionId?: string;
  /** Session source ("cron", "web", "slack", …) — used by the interactive engine for lifecycle policy. */
  source?: string;
  /** Interactive engines only: called when a turn that already settled as
   *  failed (API-error StopFailure) later produces a real Stop — the CLI
   *  retried past the grace window and finished. The Stop can land before
   *  run() has returned the failure. The gateway should persist
   *  `result` as a follow-up assistant message and restore idle status.
   *  `sessionId` is the engine-native session id ("" if unknown). */
  onLateRecovery?: (info: { result: string; sessionId: string }) => void;
  /** A held session's turn (sessions/held): the engine holds it to the gateway's own tools, on every turn. */
  held?: import("../sessions/held/turn.js").HeldTurn;
  /** The quick preset (sessions/quick-preset.ts): no tools, and `systemPrompt` replaces the engine's own. Set only for
   *  an engine that says `supportsQuick`. */
  quick?: boolean;
}

/**
 * What one model used in a turn, by kind. The four kinds never overlap: an engine that counts cached tokens inside its
 * input subtracts them. Entries are never estimated; an engine that reports no count leaves `EngineResult.usage` out.
 */
export interface TurnTokenUsage {
  /** The model that answered, when the engine names it. Else the model the turn ran on. */
  model?: string;
  /** Input tokens neither read from nor written to a cache. */
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  /** What this entry's requests cost, when that is known apart from the turn's. */
  cost?: number;
}

export interface EngineResult {
  sessionId: string;
  result: string;
  /** What the turn cost. Absent means unknown, not free. */
  cost?: number;
  /** The tokens of exactly the requests `cost` covers, one entry per model. Absent: the engine reported none. */
  usage?: TurnTokenUsage[];
  durationMs?: number;
  /** How long `run()` took, as the gateway timed it (`runTimed`). Unlike `durationMs`, which an engine reports as it
   *  sees fit, queueing and waiting for a usage limit to lift are not in it. */
  runMs?: number;
  /** The login the run was started on, as the gateway worked it out from the run's own options (`runTimed`). */
  login?: import("../sessions/run-account.js").RunAccount;
  numTurns?: number;
  /** How many of `numTurns` have no known cost. Absent: all of them when `cost` is absent, else none. */
  unpricedTurns?: number;
  /** opencode only: the model produced something (an answer, a tool call or reasoning) and the engine reported no tokens and no cost. On a
   *  model priced above 0 that is a turn nobody could cost, not one that reached no model. */
  producedWithoutUsage?: true;
  /** What counting this cost leaves counted of the conversation. Recorded with the cost, so a later turn starts from it. */
  costMark?: import("./cost-mark.js").CostMarkUpdate;
  /** What this turn's own requests cost, when `cost` can also cover what the session spent before it. */
  ownCost?: number;
  /** The engine states the conversation is intact whatever `error` says, so a failure is never read as a stale resume id (`isDeadSessionError`). */
  conversationIntact?: boolean;
  /** Most recent turn's INPUT context size (input + cache-read + cache-creation
   *  tokens) — i.e. how full the context window currently is. Undefined when the
   *  engine doesn't surface usage. */
  contextTokens?: number;
  error?: string;
  /** The hold refused the turn (sessions/held/failure.ts); `error` and `result` are then the runner's to say. */
  held?: import("../sessions/held/failure.js").HeldViolation;
  /** Set by a `/compact` turn that compacted: the context size either side of
   *  it, as far as the engine reports them. */
  compaction?: import("./compaction-stats.js").CompactionStats;
  /** The text of the summary a `/compact` turn wrote, for an engine that reports it
   *  (opencode server); a session switching engines carries it over. Claude's is read
   *  from its transcript instead. */
  compactionSummary?: string;
  /**
   * Optional rate limit metadata returned by an engine.
   * `resetsAt` is a Unix timestamp in seconds.
   */
  rateLimit?: EngineRateLimitInfo;
  /** Session notices the engine asks the turn to post, once each (an opencode 2.x
   *  host plugin that answered from another model, say). The turn posts them
   *  wherever it takes this result: the attempt, a chain hop's substitute, a parked retry. */
  notices?: string[];
}

export type { CompactionStats } from "./compaction-stats.js";

export interface EngineRateLimitInfo {
  status?: string;
  /** Unix timestamp in seconds */
  resetsAt?: number;
  rateLimitType?: string;
  overageStatus?: string;
  overageDisabledReason?: string;
  isUsingOverage?: boolean;
}

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];
export interface JsonObject {
  [key: string]: JsonValue;
}

export interface ConnectorCapabilities {
  threading: boolean;
  messageEdits: boolean;
  reactions: boolean;
  attachments: boolean;
}

export interface ConnectorHealth {
  status: "running" | "stopped" | "error" | "qr_pending";
  detail?: string;
  capabilities: ConnectorCapabilities;
}

export type ReplyContext = JsonObject;

export interface Connector {
  name: string;
  /** Instance id — the connector's registry key; equals the type for legacy top-level config. */
  id: string;
  start(): Promise<void>;
  stop(): Promise<void>;
  getCapabilities(): ConnectorCapabilities;
  getHealth(): ConnectorHealth;
  reconstructTarget(replyContext: ReplyContext): Target;
  /** Resolve = delivered (`undefined` = no provider message id); reject = the message did not land. */
  sendMessage(target: Target, text: string): Promise<string | undefined>;
  replyMessage(target: Target, text: string): Promise<string | undefined>;
  addReaction(target: Target, emoji: string): Promise<void>;
  removeReaction(target: Target, emoji: string): Promise<void>;
  editMessage(target: Target, text: string): Promise<void>;
  setTypingStatus?(channelId: string, threadTs: string | undefined, status: string): Promise<void>;
  /** The turn answering `target` is over, however it ended. A stopped or reset one never clears its typing status. */
  turnEnded?(target: Target): void;
  onMessage(handler: (msg: IncomingMessage) => void): void;
  getEmployee?(): string | undefined;
}

export interface IncomingMessage {
  connector: string;
  source: string;
  sessionKey: string;
  replyContext: ReplyContext;
  messageId?: string;
  channel: string;
  thread?: string;
  user: string;
  userId: string;
  /**
   * The sender's id, set only where the connector can tell the message is from a one-to-one chat with them (`self` for
   * WhatsApp's note-to-self chat). Absent: a group, a channel or a chat it cannot tell, which counts as shared.
   */
  directSender?: string;
  text: string;
  /** The part of `text` its sender wrote. What the connector quotes or describes is left out, and the engine reads it as plain text. */
  typedText?: string;
  attachments: Attachment[];
  /** Set only by a connector that addresses employees: where a leading `@<employee>` is looked for. Empty: nowhere here. */
  addressText?: string;
  /** The employee whose message this replies to, by the connector's own reply feature. */
  answersEmployee?: string;
  /** The words of that message, which the session that gets the reply may never have seen. */
  answeredText?: string;
  /** The private boards that message carries content of. Null or absent: not known, so its words are not passed on. */
  answeredBoards?: string[] | null;
  /** Put ahead of `text` for the session: those words, once it is known who gets them, and the boards that then mark it. */
  quote?: { text: string; boards: string[] };
  /** Who the replied-to message is from could not be looked up. */
  lookupFailed?: boolean;
  /** The album this message is a part of, so what is said about an album is said once. */
  album?: string;
  /** Names of files the sender attached that could not be downloaded, so the turn is told they are missing. */
  failedAttachments?: string[];
  raw: unknown;
  transportMeta?: JsonObject;
}

export interface Attachment {
  name: string;
  url: string;
  mimeType: string;
  localPath?: string;
}

export interface MessageSender {
  employee: string;
  /** The session whose words these are, which says what private content they carry. Null: the gateway's own words. */
  session: string | null;
}

export interface Target {
  channel: string;
  thread?: string;
  messageTs?: string;
  replyContext?: ReplyContext;
  /** Whose message is being sent, so a reply to it can go back to them. */
  sentBy?: MessageSender;
  /** The employee's display name, to head the message with where the connector labels answers. */
  label?: string;
}

export interface EngineSessionRef {
  id?: string;
  model?: string;
  effortLevel?: string;
  lastSyncedAt?: string;
  platformContextFingerprint?: string;
}

export type EngineSessionRefs = Record<string, EngineSessionRef>;
export type SessionAttemptOutcome = "succeeded" | "failed" | "interrupted";
/** Why the latest turn was interrupted, recorded before the engine is killed. */
export type SessionAttemptInterruptionCause = "user-message" | "attempt-stop" | "gateway-restart";

/** Why a session is linked to a Todo: it executed it, reviewed it, or was
 *  consulted by a mention. The predicates live in work-items/link-role.ts. */
export type WorkItemLinkRole = "execute" | "review" | "consult";

export interface Session {
  id: string;
  engine: string;
  engineSessionId: string | null;
  engineSessions?: EngineSessionRefs | null;
  source: string;
  sourceRef: string;
  connector: string | null;
  sessionKey: string;
  /** Durable execution-attempt link. Linked sessions are audit evidence and
   * cannot be hard-deleted. */
  workItemId?: string | null;
  replyContext: ReplyContext | null;
  messageId: string | null;
  transportMeta: JsonObject | null;
  employee: string | null;
  model: string | null;
  title: string | null;
  /** Who last wrote `title`: a generated one (sessions/title-generation.ts) or a person's rename. Null: still the title made from the first message. */
  titleSource?: 'generated' | 'manual' | null;
  /** ≤140-char whitespace-flattened excerpt of the creation prompt — "what was asked". */
  promptExcerpt?: string | null;
  /** Set when the operator hides this chat from normal lists; the session and transcript stay searchable until unarchived. */
  archivedAt?: string | null;
  parentSessionId: string | null;
  /** The department a scoped employee's session is bound to at creation (FR-008); null for every other session. */
  scopeDepartment?: string | null;
  /** Why this session is linked to `workItemId`: `execute` (it is an execution
   *  attempt) or `review` (it was delegated the review of one). Null/undefined
   *  reads as `execute`. See work-items/link-role.ts. */
  workItemRole?: WorkItemLinkRole | null;
  /** Forwarded SSO identity from an auth proxy (opt-in via `gateway.userHeader`); null for single-user installs. */
  userId?: string | null;
  status: "idle" | "running" | "error" | "waiting" | "interrupted";
  /** Durable terminal receipt for the latest execution attempt. Conversational
   * `idle` alone is never proof that work completed successfully. */
  attemptOutcome?: SessionAttemptOutcome | null;
  /** Generation token for the currently/latest dispatched attempt. Terminal
   * writers compare this token so a stale engine result cannot overwrite a
   * stop/reset or a newer turn. */
  attemptToken?: string | null;
  /** Monotonic terminal-receipt version within the current attempt generation.
   * Reset to zero on dispatch and incremented for every accepted terminal state. */
  attemptTerminalVersion?: number;
  /** Monotonic count of completed turns in an attempt session. Unlike
   * attemptTerminalVersion, this is not reset when the next turn begins. */
  attemptTurn?: number;
  /** Durable interruption classification recorded before an engine is killed.
   * The paired turn fence prevents an older cause from leaking into a later turn. */
  attemptInterruptionCause?: SessionAttemptInterruptionCause | null;
  attemptInterruptionTurn?: number | null;
  /** The attempt now running (or last run) was started by a message the
   * operator sent: a web chat message or first prompt from an
   * operator-authenticated caller, or a message arriving in a chat connector's
   * own conversation. Set when the attempt begins and false for every other
   * turn, so it fails closed on a path that does not stamp it. */
  attemptOperatorTurn?: boolean;
  effortLevel: string | null;
  /** Usage-limit behaviour chosen for this session; null follows `sessions.fallbackMode`. */
  fallbackMode: SessionFallbackMode | null;
  /** The engine and model the operator chose to switch to at a usage limit; null follows the config's fallback chain. */
  fallbackTarget: StoredFallbackTarget | null;
  /** The canonical directory of the declared Claude account the session was started on, instead of its employee's own login; null runs as the employee does. Chosen at creation only. */
  claudeConfigDir: string | null;
  /** Serialize-time only (derived, never persisted): the declared Claude account the session was started on, from `claudeConfigDir`. `name` is null once config no longer declares it; null when the session runs as its employee does. */
  claudeProfile?: { name: string | null; key: string } | null;
  totalCost: number;
  totalTurns: number;
  /** Most recent turn's input-context token count (for the UI context meter). */
  lastContextTokens: number | null;
  queueDepth?: number;
  /** Serialize-time only (derived, never persisted): the children this session has detached from, and when its own parent did the same to it. */
  detachments?: Array<{ childSessionId: string; createdAt: string; createdBy: string; suppressed: number }>;
  parentDetached?: { parentSessionId: string; createdAt: string } | null;
  /** Serialize-time only (derived, never persisted): the newest open detachment of this session from a Todo, or null. */
  todoDetachment?: { workItemId: string; createdAt: string; createdBy: string } | null;
  /** Wire-only, on a single-session read: stopped on purpose and not started since. */
  stopped?: boolean;
  transportState?: "idle" | "queued" | "running" | "error" | "interrupted";
  /** Serialize-time only (in-memory, never persisted): post-settle background
   *  work — upstream agent requests, background sub-agents, a background re-run
   *  or tracked Bash monitors after the turn settled. Null when none. */
  backgroundActivity?: {
    activeStreams: number;
    activeAgents?: number;
    activeMonitors?: number;
    backgroundAgents?: number;
    backgroundRerun?: boolean;
    lastActivityAt: string;
  } | null;
  /** Serialize-time only (derived, never persisted): the in-flight turn's progress,
   *  for the UI to age itself. Null when no turn runs, or while a tool or upstream
   *  request explains the quiet.
   *
   *  Carries no staleness verdict on purpose. A stalled session emits no events, so
   *  nothing invalidates the sessions query and a server-side verdict would only
   *  arrive if something unrelated triggered a refetch — the feature exists to
   *  surface a silent failure, so it cannot depend on activity to be delivered. The
   *  client holds this instant from turn start and its own clock decides. */
  turnProgress?: {
    /** Epoch ms of the last observable progress — an INSTANT, not a duration. */
    lastProgressAt: number;
    awaitingSubmit: boolean;
    /** Waiting for a turn typed in the terminal to finish; not a stall. */
    waitingForTerminalTurn?: boolean;
  } | null;
  /** Serialize-time only (derived, never persisted): active employee sessions
   *  anywhere below this session in the parent/child tree. */
  delegatedActivity?: DelegatedActivity | null;
  createdAt: string;
  lastActivity: string;
  lastError: string | null;
}

export interface DelegatedActivity {
  /** Number of active descendant sessions (employees may own more than one). */
  activeSessions: number;
  /** Stable, de-duplicated employee slugs represented by those sessions. */
  employees: string[];
}

export interface SessionDeliveryIdentity {
  targetSessionId: string;
  sourceKind: "session" | "workflow-run" | "heartbeat" | "work-item";
  sourceId: string;
  sourceAttempt: string;
  sourceOutcome: string;
  sourceVersion: number;
  deliveryKind: string;
}

export interface SessionDeliveryPayload {
  message: string;
  displayMessage: string;
  meta?: JsonObject;
  block?: ChatBlockEnvelope;
  /** Gateway paths the turn runs on, as a message's attachments do, so that an engine
   *  on another host is given them there. Set only by the gateway's own writers. */
  attachments?: string[];
  /** The same files as the chat row shows them. Set by the writer of `attachments`. */
  media?: MessageMedia[];
  /** The operator asked for this one (their `@employee` on a Todo): a turn
   *  running when it arrives takes it at its next step when its engine can, and
   *  otherwise it runs next, ahead of anything queued earlier, without cutting
   *  the turn off. Set only by the gateway's own writers. */
  reachRunningTurn?: true;
  /** Everybody behind what it says, as `session_people` keeps them, set when the delivery is claimed (call C85). */
  behind?: string[];
  /** The chats behind it (`chat:` tokens), kept apart from `behind` for an older release's sake. */
  chats?: string[];
}

export interface SessionDelivery extends SessionDeliveryIdentity {
  id: string;
  payload: SessionDeliveryPayload;
  status: "pending" | "accepted" | "dead_letter";
  messageId: string | null;
  queueItemId: string | null;
  attemptCount: number;
  nextAttemptAt: number | null;
  lastAttemptAt: number | null;
  lastError: string | null;
  deadLetteredAt: number | null;
  createdAt: string;
  acceptedAt: string | null;
}

/** Operator-facing dead-letter diagnostics. Poison rows remain discoverable
 * even when their stored payload cannot be decoded safely. */
export interface SessionDeliveryDeadLetter extends Omit<SessionDelivery, "payload"> {
  payload: SessionDeliveryPayload | null;
  payloadError: string | null;
}

export interface CronJob {
  id: string;
  name: string;
  enabled: boolean;
  schedule: string;
  timezone?: string;
  engine?: string;
  model?: string;
  effortLevel?: string;
  employee?: string;
  /** Whether each run keeps a Todo on the company board (cron/job-todo.ts). Left out, or `true`, it does, as every job always has;
   *  `false` keeps none: the run history and the chat are all a run leaves. */
  todo?: boolean;
  /** The prompt a fire routes to an engine session. Not used by an `action`
   *  job, whose prompt is empty. */
  prompt: string;
  delivery?: CronDelivery;
  /** A built-in gateway action the job runs instead of an engine session (see
   *  cron/actions.ts). Such a job has no prompt. Which of the job's other
   *  fields it reads is the action's own: both take `engine`, `model` and
   *  `effortLevel` for the sessions they start, the board walk `employee` too,
   *  and neither delivers. */
  action?: CronAction;
}

/** The built-in actions a cron job can run. */
export type CronAction = "board-walk" | "calendar";

export interface CronDelivery {
  /** Connector instance id, matching the gateway registry key. */
  connector: string;
  channel: string;
}

export interface Employee extends RemoteTarget {
  name: string;
  claudeConfigDir?: string; // Claude Code profile for LOCAL sessions, YAML-only (shared/claude-profile.ts)
  /** Gateway-stamped built-in identity. Never sourced from employee YAML. */
  system?: boolean;
  displayName: string;
  department: string;
  rank: "executive" | "manager" | "senior" | "employee";
  engine: string;
  model?: string;
  persona: string;
  /** Emoji icon for this employee (shown in sidebar, org chart, etc.) */
  emoji?: string;
  /** Extra CLI flags passed to the engine (e.g. ["--chrome"]) */
  cliFlags?: string[];
  /** MCP servers this employee needs. true = all global, false = none, string[] = specific servers */
  mcp?: boolean | string[];
  /** Per-employee override for the built-in `hundredfold` company toolset (GRS-017e).
   *  true = force-attach even when `mcp.gateway.enabled` is absent (single-employee
   *  pilot; still requires an MCP-capable engine and a passing authed smoke gate);
   *  false = force-detach even when attachment is globally on. Unset = follow the
   *  global setting + the general `mcp` field. This hundredfold-specific field beats the
   *  general `mcp` field (specific-over-general); the global `enabled: false` kill
   *  switch and a per-engine opt-out beat it. */
  hundredfoldMcp?: boolean;
  /** Set in code, never read from an employee's YAML (gateway/org.ts lists the
   *  fields it reads): the turn's whole MCP surface is this one purpose-built
   *  toolset of the hundredfold server, in place of everything `mcp` and `hundredfoldMcp`
   *  would attach. The board walk's turn is the one user (board-walk/walk.ts). */
  toolset?: HundredfoldToolset;
  /** Default effort level for sessions assigned to this employee */
  effortLevel?: string;
  /** Whether to notify the parent session when this employee's child session completes. Default: true */
  alwaysNotify?: boolean;
  /** May move a Todo to `done` with a reason (gateway/work-item-status-lane.ts); YAML-only, never in WRITABLE_FIELDS. Default: false */
  closeTodos?: boolean;
  /** Who this employee reports to. String = single parent. Array = primary + dotted-line (future). */
  reportsTo?: string | string[];
  /** Services this employee provides to the org */
  provides?: ServiceDeclaration[];
  fallback?: import("./fallback-chain-wire.js").FallbackWrittenEntry[]; // chain override; absent inherits, [] is none
  fallbackProblems?: string[]; // problems of the written chain: why it was ignored at load (the employee then inherits), a repeated target, and links naming a model their engine does not serve (always skipped)
}

/** A service that an employee can provide to other employees/departments. */
export interface ServiceDeclaration {
  name: string;
  description: string;
}

/** A node in the resolved org tree. Wraps an Employee with computed hierarchy data. */
export interface OrgNode {
  employee: Employee;
  /** Resolved primary parent name (null = reports to root) */
  parentName: string | null;
  /** Names of direct reports */
  directReports: string[];
  /** Depth in tree (root = 0, root's reports = 1, etc.) */
  depth: number;
  /** Path from root to this node (excluding virtual root), e.g. ["content-lead", "content-writer"] */
  chain: string[];
}

/** Warning about a hierarchy issue. */
export interface OrgWarning {
  employee: string;
  type: "broken_ref" | "cycle" | "self_ref" | "cross_department" | "multiple_executives";
  message: string;
  /** The invalid reportsTo value that caused this warning */
  ref?: string;
}

/** The fully resolved org hierarchy. */
export interface OrgHierarchy {
  /** Root node name — executive employee name, or null if no executive YAML exists */
  root: string | null;
  /** All nodes keyed by employee name */
  nodes: Record<string, OrgNode>;
  /** Ordered list for flat iteration (topological/BFS order, root first) */
  sorted: string[];
  /** Any resolution warnings */
  warnings: OrgWarning[];
}

export interface Department {
  name: string;
  displayName: string;
  description: string;
}

/** Stdio-based MCP server (spawned as child process) */
export interface McpServerStdioConfig {
  /** Shell command to start the MCP server */
  command: string;
  /** Arguments to pass to the command */
  args?: string[];
  /** Environment variables for the MCP server process */
  env?: Record<string, string>;
}

/** HTTP/SSE-based MCP server (remote URL) */
export interface McpServerUrlConfig {
  /** Transport type — Claude Code requires "sse" for URL-based servers */
  type?: "sse";
  /** URL of the MCP server (HTTP streamable or SSE transport) */
  url: string;
  /** Optional headers for authentication */
  headers?: Record<string, string>;
}

/** MCP server config — either stdio (command) or URL-based */
export type McpServerConfig = McpServerStdioConfig | McpServerUrlConfig;

/** A fully-resolved MCP server set for one employee/session (env vars expanded,
 *  employee allow/deny applied). Produced by `resolveMcpServers`. Single source
 *  of truth for the payload shape so both the resolver and {@link EngineRunOpts}
 *  reference the same type. */
export interface ResolvedMcpConfig {
  mcpServers: Record<string, McpServerConfig>;
}

export interface McpGlobalConfig {
  browser?: {
    enabled: boolean;
    provider?: "playwright" | "puppeteer";
  };
  search?: {
    enabled: boolean;
    provider?: "brave";
    apiKey?: string;
  };
  fetch?: {
    enabled: boolean;
  };
  /** The built-in `hundredfold` MCP server that exposes company primitives (org, work
   *  items, sessions, workflows, …) to engines. Attachment is decided in ONE
   *  place — `decideHundredfoldAttachment` (mcp/attachment.ts) — composing this block
   *  with engine capability and the per-employee `hundredfoldMcp` override. */
  gateway?: {
    /** Master switch for the built-in `hundredfold` company toolset. `true` = attach to
     *  every MCP-capable engine session (minus the opt-outs below); `false` =
     *  global kill switch (beats every override); absent = the shipped default
     *  (HUNDREDFOLD_ATTACH_DEFAULT in mcp/attachment.ts — OFF until the GRS-017e
     *  merge-day flip). */
    enabled?: boolean;
    /** Per-engine opt-out (GRS-017e): `engines: { grok: false }` detaches one
     *  engine (e.g. a known-broken adapter) while the others keep the toolset.
     *  Beats per-employee force-on. `true` entries are redundant but harmless. */
    engines?: Record<string, boolean>;
  };
  /** Custom MCP servers defined by the user */
  custom?: Record<string, (McpServerStdioConfig | McpServerUrlConfig) & { enabled?: boolean }>;
}

export interface WebConnectorConfig {}

export interface SlackConnectorConfig {
  /** Unique instance identifier (e.g. "slack-support") */
  id?: string;
  /** Employee to handle messages from this connector instance */
  employee?: string;
  appToken: string;
  botToken: string;
  allowFrom?: string | string[];
  ignoreOldMessagesOnBoot?: boolean;
  /** The operator's own account id here. Only its one-to-one chat may use private memory and reach the operator's own agents. */
  operatorId?: string;
}

export interface DiscordConnectorConfig {
  /** Unique instance identifier (e.g. "discord-vox") */
  id?: string;
  /** Employee to handle messages from this connector instance */
  employee?: string;
  botToken?: string;
  allowFrom?: string | string[];
  ignoreOldMessagesOnBoot?: boolean;
  /** The operator's own account id here. Only its one-to-one chat may use private memory and reach the operator's own agents. */
  operatorId?: string;
  guildId?: string;
  /** Only respond to messages in this channel */
  channelId?: string;
}

export interface TelegramConnectorConfig {
  /** Unique instance identifier (e.g. "telegram-support") */
  id?: string;
  /** Employee to handle messages from this connector instance */
  employee?: string;
  botToken: string;
  allowFrom?: number[];
  ignoreOldMessagesOnBoot?: boolean;
  /** The operator's own account id here. Only its one-to-one chat may use private memory and reach the operator's own agents. */
  operatorId?: number | string;
  /** Let a message name the employee it is for, with `@<employee>` or a reply to them. Ignored when `employee` is set. */
  addressEmployees?: boolean;
  telegramAuth?: {
    enabled?: boolean;
    ownerUserIds?: number[];
    flowTtlSeconds?: number;
  };
}

export interface WhatsAppConnectorConfig {
  /** Unique instance identifier (e.g. "whatsapp-main") */
  id?: string;
  /** Employee to handle messages from this connector instance */
  employee?: string;
  /** Where to store session credentials (default: HUNDREDFOLD_HOME/.whatsapp-auth) */
  authDir?: string;
  /** Who besides your own note-to-self chat may message, as JIDs (e.g. "447700900000@s.whatsapp.net") — empty = nobody else */
  allowFrom?: string[];
  ignoreOldMessagesOnBoot?: boolean;
  /** The operator's own account id here. Only its one-to-one chat may use private memory and reach the operator's own agents. */
  operatorId?: string;
}

export interface ConnectorInstance {
  /** Unique instance ID */
  id: string;
  /** Connector type */
  type: "discord" | "slack" | "whatsapp" | "telegram";
  /** Employee to bind to this connector */
  employee?: string;
  /** Type-specific configuration */
  [key: string]: unknown;
}

/**
 * Model + capability registry.
 *
 * The resolved registry (see shared/models.ts) is the single source of truth for
 * which engines/models exist and what they support. A NEW model shipping is a
 * config edit (`models:` block in config.yaml), zero code change. When the block
 * is absent, the registry is synthesized from `engines.<name>.model` so existing
 * configs keep working.
 */

import type { EffortMechanism } from "./effort-mechanism.js";
export type { EffortMechanism } from "./effort-mechanism.js";

/** A single model and its capabilities, as exposed to the UI / validation. */
export interface ModelInfo {
  id: string;
  label: string;
  supportsEffort: boolean;
  /** Valid effort levels for THIS model (empty when supportsEffort is false). */
  effortLevels: string[];
  /** Context window size in tokens (for the UI context meter). Omit if unknown. */
  contextWindow?: number;
  /** opencode only: what the model costs, in USD per million tokens, as opencode's own record states it (the first tier of a tiered one).
   *  Absent when the record states none (a plain `opencode models` list has none): the price is then not known. A price of 0 is known: the model is free. */
  cost?: { input: number; output: number };
  /** Model is in the engine's featured set — shown by default in the picker
   *  before the "More models…" expansion. Config-driven (engines.<name>.featuredModels). */
  featured?: boolean;
  /** opencode only: the declared account (`engines.opencode.accounts`) this model belongs to. Set on the `<provider>/<model>` entries an account adds; absent on opencode's own catalogue. */
  account?: string;
}

/** Resolved per-engine registry entry. */
export interface EngineRegistryEntry {
  name: string;
  /** Engine is registered/usable in this build. */
  available: boolean;
  /** Default model id for new sessions on this engine. */
  defaultModel: string;
  effortMechanism: EffortMechanism;
  models: ModelInfo[];
  supportsPty?: boolean; // interactive PTY/CLI view (`/ws/pty`) — stamped by buildRegistry
  /** The view switch stays put while a turn runs: the terminal and chat turns cannot share a session. Stamped by buildRegistry. */
  ptyLockedDuringTurn?: boolean;
}

/** Resolved registry, keyed by engine name. */
export type ModelRegistry = Record<string, EngineRegistryEntry>;

// --- Engine quota/limit snapshots ---

export interface EngineLimitWindow {
  name: string;
  usedPercent?: number;
  windowDurationMins?: number;
  /** Unix timestamp in seconds. */
  resetsAt?: number;
  resetsAtIso?: string;
}

/** Why a provider's own usage reading is missing. A fixed code and fixed copy: never the provider's body, never a credential. */
export type ProviderUsageReasonCode =
  | "no-key" | "key-expired" | "unauthorized" | "no-subscription" | "forbidden" | "rate-limited" | "http-error" | "network" | "timeout" | "bad-response";

/**
 * What a provider reports of its own plan usage for one credential (OpenCode Go's usage endpoint), as opposed to what
 * hundredfold metered from its own turn ledger. `windows` are the provider's, with its percentages: when `status` is
 * `unavailable` there are none, and the card says why instead of showing a zero nobody measured.
 */
export interface ProviderUsage {
  /** The provider id this reading is for; its ledger buckets are the ones it replaces. */
  provider?: string;
  source: string;
  status: "ok" | "unavailable";
  fetchedAt: string;
  /** 5h / 7d / 30d, as the provider reports them. `limited` is the provider's own rate-limited flag for the window. */
  windows?: (EngineLimitWindow & { limited?: boolean })[];
  /** Dollar figures, only when a monthly allowance is configured for the provider: the provider reports percentages, not dollars. */
  monthlyLimitUsd?: number;
  consumedUsd?: number;
  remainingUsd?: number;
  /** Money the provider reports, for one that meters credit instead of percentages (OpenRouter): `windows` is empty then. */
  credit?: ProviderCredit;
  unavailable?: { code: ProviderUsageReasonCode; message: string };
}

/** What a credit-metered provider reports, in dollars. */
export interface ProviderCredit {
  /** What this key has spent. */
  keyUsedUsd: number;
  /** The spending limit set on the key, when it has one, and what is left of it. */
  keyLimitUsd?: number;
  keyRemainingUsd?: number;
  /** The account's credits as bought, used and left; absent when the provider would not say. */
  totalUsd?: number;
  usedUsd?: number;
  remainingUsd?: number;
}

export interface EngineLimitContext {
  usedPercent?: number;
  remainingPercent?: number;
  contextWindowSize?: number;
  totalInputTokens?: number;
  totalOutputTokens?: number;
}

export interface EngineLimitCredits {
  hasCredits?: boolean;
  unlimited?: boolean;
  balance?: string;
  limit?: number;
  used?: number;
  remainingPercent?: number;
  resetsAt?: number;
  resetsAtIso?: string;
}

export interface EngineLimitBucket {
  id: string;
  name?: string;
  planType?: string;
  primary?: EngineLimitWindow;
  secondary?: EngineLimitWindow;
  credits?: EngineLimitCredits;
  windows?: EngineLimitWindow[]; // every window, for a bucket metering more than two
}

export interface EngineLimitEngineSnapshot {
  /** Set by the gateway's limits feed while the first reading is still being taken. */
  pending?: true;
  /** Set by the gateway's limits feed when what is shown is not current: fixed copy saying why. */
  outOfDate?: string;
  name: string;
  available: boolean;
  // `unavailable` = the engine CLI is not installed (temporary — install it).
  // `unsupported` = the CLI is installed but exposes no local quota endpoint.
  status: "live" | "snapshot" | "static" | "unavailable" | "unsupported" | "error";
  source: string;
  refreshedAt: string;
  defaultModel?: string;
  models: ModelInfo[];
  accountPlan?: string;
  windows?: EngineLimitWindow[];
  buckets?: EngineLimitBucket[];
  credits?: EngineLimitCredits;
  context?: EngineLimitContext;
  costUsd?: number;
  unsupportedReason?: string;
  error?: string;
  stale?: boolean;
  /** The provider's own usage for the engine's default model's provider (opencode's built-in OpenCode Go provider), when no declared account covers it. */
  providerUsage?: ProviderUsage;
  /** A local Claude account's weekly 5-hour limit reset: its switch and the last thing known of it. */
  weeklyReset?: import("./claude-weekly-reset-rules.js").WeeklyResetView;
  /** A local Claude account's one-off resets with a use-by date. */
  datedResets?: import("./claude-dated-reset-rules.js").DatedResetsView;
}

export interface EngineLimitsResponse {
  generatedAt: string;
  default: string;
  engines: Record<string, EngineLimitEngineSnapshot>;
  /** Per-account readings, only for an engine with more than one account; see engine-limits-accounts.ts. */
  accounts?: Record<string, import("./engine-limits-accounts.js").EngineLimitAccountSnapshot[]>;
  /** Every engine login, local and remote, with its state and, where the engine states one, its expiry; see engine-logins.ts. */
  logins?: import("./engine-logins.js").EngineLogin[];
  /** Readings are being taken in the background; ask again for the result. */
  refreshing?: true;
  /** Hosts whose logins have not been read yet. */
  loginsPending?: string[];
}

// --- config.yaml `models:` block shapes (all fields optional/forgiving) ---

export interface ModelConfigEntry {
  id: string;
  label?: string;
  supportsEffort?: boolean;
  effortLevels?: string[];
  contextWindow?: number;
}

export interface EngineModelsConfig {
  /** Default model id; falls back to the first listed model. */
  default?: string;
  effortMechanism?: EffortMechanism;
  /** Model ids hidden from the resolved registry while discovery stays active. */
  hidden?: string[];
  models: ModelConfigEntry[];
}

/** `models:` block keyed by engine name (claude | codex | antigravity | grok | pi). */
export type ModelsConfig = Record<string, EngineModelsConfig>;

export type { HundredfoldConfig, OperatorAlertEvent, OperatorAlertEvents, PortalConfig, RemoteExecutionConfig, OpencodeMode, OpencodeServerConfig } from "./config-types.js";

/** A purpose-built hundredfold MCP toolset served instead of the company belt
 *  (mcp/server.ts). */
export type HundredfoldToolset = "board-walk" | "calendar-run" | "held-chat";
