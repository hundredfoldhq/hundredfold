/**
 * The contract `handleRateLimit` runs against: what it is told about the limited
 * turn, the hooks each transport implements, and the outcomes it can settle on.
 *
 * Separate from the state machine because they are read by different people —
 * a transport author reads only this file, and the handler's own control flow
 * reads none of it.
 */

import type { Employee, Engine, EngineResult, HundredfoldConfig, RemoteTarget, ResolvedMcpConfig, Session, StreamDelta } from "../shared/types.js";
import type { EngineName } from "../shared/models.js";
import type { FallbackHop } from "../shared/fallback-chain-wire.js";
import type { ChainExhausted } from "./fallback-hop.js";

/** What detectRateLimit returned for the original turn. */
export interface RateLimitInfo {
  /** Unix timestamp (seconds) when the limit is expected to reset, if known. */
  resetsAt?: number;
  /** A spent prepaid balance: the chain may serve the turn, but it is never parked to wait. */
  billing?: true;
  /** A dead key or a model the account is not enabled for: hops like a spent balance, never parked to wait. */
  refused?: "auth" | "model-access";
  /** The Claude login the turn runs on was refused: there is no limit, only the chain to move along. */
  signedOut?: true;
}

/** Outcome categories returned by handleRateLimit so callers can drive transport-side completion. */
export type RateLimitOutcome =
  | { kind: "fallback"; result: EngineResult }
  | { kind: "resumed"; result: EngineResult }
  /** A substitute Claude account's limit met the override's `until` (at once,
   *  or after waiting for it): the session is back on its own account, running,
   *  and the caller re-runs the turn there from the start, on that account's
   *  thread and sync point. `waited` is whether a pause was announced first.
   *  `reverted` is false when the own account was found still limited and the
   *  window moved out: the session stays on the stand-in. */
  | { kind: "handback"; session: Session; waited: boolean; reverted: boolean }
  /** The limited turn is a spent balance: the chain had nothing left to serve it, and
   *  waiting would not refill it, so the turn fails for someone to top up. */
  | { kind: "billing" }
  | { kind: "timeout" }
  /** The limit lifted but the host the retry runs on never became ready inside
   *  the bounded retry window (rate-limit-host-retry.ts): the turn fails with `error`. */
  | { kind: "unreachable"; error: string }
  | { kind: "cancelled" };

export interface RateLimitHandlerHooks {
  /**
   * Called when entering the fallback branch (before the substitute engine runs).
   * Use this to: notify the user we're switching engines (UI message, Discord, etc.).
   *
   * `substitute` is the engine the switch actually landed on. It is passed rather
   * than re-derived because the chain walk that chose it already happened here,
   * and a transport re-walking it could disagree with the engine that then runs.
   *
   * A walk along a fallback chain calls this once per hop, with the hop that is made.
   */
  onFallbackStart?: (info: { resumeAt: Date | null; until: Date; substitute: EngineName; model?: string; hop?: FallbackHop }) => void | Promise<void>;

  /**
   * Called when a link could not resume its thread and is about to run again in a new conversation.
   * `otherAccount`: the engine refused it as another account's, rather than no longer having it.
   */
  onFallbackThreadLost?: (info: { engine: EngineName; otherAccount: boolean; reported?: string }) => void | Promise<void>;

  /**
   * Optional stream callback for the fallback engine's run (web emits deltas here).
   */
  onFallbackStream?: (delta: StreamDelta) => void;

  /**
   * Called with the result of a chain link that did not serve the turn (it hit a limit, or a failure that
   * moves the walk on), so the notices it asked for are posted once, as a served link's are.
   */
  onFallbackFailed?: (result: EngineResult) => void | Promise<void>;

  /**
   * Called after the fallback engine finishes, before the handler returns.
   * The persistence of the assistant message and any "completed" event emission
   * is done here (caller-specific).
   */
  onFallbackComplete?: (result: EngineResult, ran: { engine: EngineName; model?: string; carriedLeftBackgroundTaskIds: string[] }) => void | Promise<void>;

  /**
   * Called once when entering the wait-and-retry loop. Use this to: switch UI
   * to "waiting", post a "I'll continue automatically" message, notify Discord, etc.
   *
   * `reason` is set when nothing in the session's fallback chain could take the turn (its own
   * fallback target could not, or every link was tried), so the notice can say why it waited
   * instead of switching; `hop` is then the record that the chain ran out. `signedOut` names the fallback links that
   * are signed out (their key or login refused), which the operator has to renew.
   */
  onWaitingStart?: (info: { resumeAt: Date | null; rateLimit: RateLimitInfo; reason?: string; hop?: FallbackHop; exhausted?: ChainExhausted; signedOut?: string[] }) => void | Promise<void>;

  /**
   * Called each retry iteration BEFORE the retry engine.run — switch UI back
   * to "thinking" state.
   */
  onRetryAttempt?: (info: { attempt: number }) => void | Promise<void>;

  /**
   * Called each iteration BEFORE {@link onRetryAttempt}, while the session still
   * reads `waiting`: bring the place the retry runs to readiness (wake a remote
   * host and wait for its mount, as a turn's own start does). `cancelled` means
   * the session left `waiting` during it. Without it the retry spawns as is, and
   * a host that is not ready fails it at the engine's own check.
   */
  prepareRetry?: () => Promise<{ ok: true } | { ok: false; error: string; cancelled?: boolean }>;
  /**
   * Called when a retry could not run because its host was not ready; the loop
   * tries again at `retryAt`. `failures` counts the current streak, so the
   * transport can speak once (on the first) rather than on every attempt.
   */
  onRetryHostNotReady?: (info: { error: string; failures: number; retryAt: Date }) => void | Promise<void>;
  /** The host stayed not ready for the whole bounded window: fail the turn with `error`. */
  onRetryHostUnreachable?: (info: { error: string }) => void | Promise<void>;
  /**
   * Called each iteration when the retry was STILL rate-limited — switch UI
   * back to "waiting" state, log, etc.
   */
  onStillLimited?: (info: { attempt: number; resumeAt: Date | null }) => void | Promise<void>;

  /**
   * Optional stream callback for the retry engine's run (web emits deltas).
   * Supplying it also ends the retry's `waiting` report on the first output
   * (limit-probe.ts); without it the session reads `waiting` for the whole retry.
   */
  onRetryStream?: (delta: StreamDelta) => void;

  /**
   * Called when a retry succeeds (or fails with a non-rate-limit error).
   * Persist the assistant message + emit completion event here.
   */
  onRetrySuccess?: (result: EngineResult, ran: { carriedLeftBackgroundTaskIds: string[] }) => void | Promise<void>;

  /**
   * Called when the deadline expires before the limit clears. Notify the user,
   * mark session errored, emit completion event with the timeout error.
   */
  onTimeout?: () => void | Promise<void>;
  /**
   * The chain could not serve a spent balance, a dead key or a model the account is not enabled for, and
   * the turn is not parked. `signedOut` names the fallback links the walk found signed out (their key or
   * login rejected), so the failure says so as well as the own target's error.
   */
  onBillingFailure?: (info?: { signedOut?: string[] }) => void | Promise<void>;

  /**
   * Called when the session was deleted/cancelled while waiting. The handler
   * has already returned — this is just a hook to log or emit cleanup.
   */
  onCancelled?: () => void | Promise<void>;
}

/**
 * Extends {@link RemoteTarget} because the retry is a fresh spawn, not a resume
 * of the process that was limited: without the target the retried turn lands on
 * the gateway, which is exactly the machine the remote feature exists to keep
 * repositories off. See the suppression note in rate-limit-handler.ts.
 */
export interface RateLimitHandlerOpts extends RemoteTarget {
  session: Session;
  /** Generation token minted when this turn entered running state. */
  attemptToken: string;
  /** The original prompt that hit the rate limit — used unchanged for retries. */
  prompt: string;
  /** The prompt a retry after the wait sends, asked for when the retry fires (and again on each later retry, so it should settle on one answer); `prompt` when absent. */
  retryPrompt?: (conversationId?: string) => string;
  /** The turn's prompt for a fallback link's conversation (none for a fresh one), which may be owed something another is not; `prompt` when absent. */
  promptOn?: (conversationId?: string) => string;
  /** When the message this turn answers was logged, if the session's own target may never have read it: a swap's catch-up starts there rather than at the swap. */
  unseenSince?: string;
  /** The words of `prompt` the operator typed, as `TurnInput.typedText`. */
  typedText?: string;
  systemPrompt?: string;
  /** Explicit refresh for retries on the same resumed native transcript. Never
   *  forwarded to a different fallback engine. */
  platformContextRefresh?: string;
  /** Engine config used by the original turn (bin + model + …). */
  engineConfig: { bin?: string; model?: string };
  effortLevel?: string;
  /** Optional employee-level CLI flag overrides (passed to retry engine.run calls). */
  cliFlags?: string[];
  /** The limited turn was a quick side session's: its retry, and a hop to an engine that can, run the same way. */
  quick?: boolean;
  /** In-memory resolved MCP server set from the original turn (preserved on retry
   *  so the payload is not silently dropped; a substitute engine resolves its own). */
  resolvedMcp?: ResolvedMcpConfig;
  /** Optional attachment file paths from the original turn (preserved on retry). */
  attachments?: string[];
  /** The current hundredfold config (used to look up the fallback chain + the substitute's engine config). */
  config: HundredfoldConfig;
  /** Map of available engines (for substitute lookup). */
  engines: Map<string, Engine>;
  /** Optional employee record (for substitute effort + cliFlags). */
  employee?: Employee;
  /** The engine used for retries — the engine that returned the rate-limited result. */
  engine: Engine;
  /** Result of detectRateLimit() on the original turn. */
  rateLimit: RateLimitInfo;
  /** The original failed result — used for its sessionId field when recording the engine's thread id. */
  originalResult: EngineResult;
  hooks: RateLimitHandlerHooks;
}
