import { isHeldSession } from "../sessions/held/held-sessions.js";
import { withNotices, type DeliveredAttachments } from "../shared/remote-attachments.js";
import { deliverRemoteAttachments } from "./remote-scoped-attachments.js";
import { spawn, type ChildProcess } from "node:child_process";
import readline from "node:readline";
import type { BoundaryInterruptibleEngine, EngineRunOpts, EngineResult, ForegroundWork, SteerableEngine, SteerOutcome, StreamDelta, ToolBoundaryOutcome } from "../shared/types.js";
import { logger } from "../shared/logger.js";
import { isRemoteTarget } from "../shared/remote-target.js";
import type { RemoteExecutionConfig } from "../shared/config-types.js";
import { cleanupOpencodeSessionConfig, type OpencodeConfigHandle } from "./opencode-mcp.js";
import { fallbackPluginAbortsTurns, hostHasInternalFallback } from "./opencode-internal-fallback.js";
import { OpencodeTurn } from "./opencode-turn.js";
import { readRecordedTurn } from "./opencode-v2-run-cost.js";
import { RemoteKills, type RemoteRun } from "./remote-stage.js";
import {
  localOpencodeLaunch,
  remoteOpencodeLaunch,
  type OpencodeLaunchPlan,
} from "./opencode-launch.js";
import type { OpencodeMode } from "../shared/config-types.js";
import { HUNDREDFOLD_HOME } from "../shared/paths.js";
import { remoteSpecFields, ScopedServerRefusal, type OpencodeServer, type OpencodeServerPool, type OpencodeServerSpec } from "./opencode-server.js";
import { confinedScopedMcp, scopedOpencodeSpecFor } from "./opencode-scoped-session.js";
import { SCOPED_OPENCODE_MODE_PROBLEM, scopedOpencodeVersionProblem } from "./opencode-scoped.js";
import { scopedOpencodePlatformProblem } from "../shared/scoped-engines.js";
import path from "node:path";
import type { OpencodeAccountsReader } from "./opencode-accounts.js";
import { OpencodeServerTurn } from "./opencode-server-turn.js";
import { interruptAtToolBoundary, type ToolBoundary } from "./opencode-tool-boundary.js";
import { OpencodeServerCompaction } from "./opencode-server-compaction.js";
import { OpencodeV2ServerTurn } from "./opencode-v2-turn.js";
import { OpencodeV2ServerCompaction } from "./opencode-v2-compaction.js";
import { isCompactCommand } from "../shared/skill-commands.js";
import { describeOpencodeLaunch } from "./opencode-protocol.js";
import { opencodeApiOf } from "./opencode-version.js";
import { withKnownEffort, type ModelEffortLevels } from "./opencode-variant.js";
import { localOpencodeVersion } from "../shared/opencode-bin-version.js";
import { SUPPORT_INSTALL_NOTICE, type OpencodeSupportInstall } from "./opencode-support-install.js";
import { accountsOnceStaged, awaitsAccountModels, mayBeUnserved, unservedTurnResult } from "./opencode-model-served.js";
import { resolveBin } from "../shared/resolve-bin.js";
import { sessionLaunch } from "../work-grants/session-launch.js";

interface LiveProcess extends RemoteRun {
  proc: ChildProcess;
  rl: readline.Interface;
  terminationReason: string | null;
  stderr: string;
  settled: boolean;
  resolve: (res: EngineResult) => void;
  /** What the event stream has said so far. Everything about what the turn
   *  MEANS lives there; this interface is only the process around it. */
  turn: OpencodeTurn;
  hardTimeout?: NodeJS.Timeout;
  configHandle?: OpencodeConfigHandle;
  /** Runs this turn's opencode once it has ended (OpencodeLaunchPlan.runOpencode). */
  runOpencode?: OpencodeLaunchPlan["runOpencode"];
  /** The turn has ended and only its recorded cost is being read: nothing is left to stop. */
  readingCost?: boolean;
}

const STDERR_MAX = 10 * 1024; // 10KB rolling window for error reporting
const TURN_TIMEOUT_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * The opencode CLI (https://opencode.ai) run headlessly.
 *
 * Invocation: `opencode run --format json --dangerously-skip-permissions \
 *   [-m provider/model] [-s <session>]`, with the prompt on stdin.
 *
 * This class owns exactly one thing: the PROCESS — spawning it, writing the
 * prompt to it, killing it, timing it out, and settling the turn exactly once.
 * What the turn MEANS lives in `opencode-turn.ts`, what it is spawned WITH lives
 * in `opencode-launch.ts`, and opencode's own wire contract in
 * `opencode-protocol.ts`. So a local turn and one carried over ssh reach this
 * file as the same thing and are run the same way.
 *
 * Resume: opencode assigns the session id (`ses_…`), reports it on every event
 * and continues it with `-s`. So unlike pi — whose session id is ours — the id
 * has to be captured from the stream and handed back as `EngineResult.sessionId`,
 * which is the same contract codex already uses.
 *
 * Remote: an employee carrying a `remoteHost` runs the same contract on another
 * machine, with an `ssh` client standing in for the local process.
 * `REMOTE_ENGINE_NAMES` in shared/models.ts names the adapters that can do that.
 */
export class OpencodeEngine implements BoundaryInterruptibleEngine, SteerableEngine {
  name = "opencode" as const;
  private liveProcesses = new Map<string, LiveProcess>();
  /** Server-mode turns in flight: no process of their own, only HTTP. The slot
   *  exists from the moment the turn starts — before its server is up — so an
   *  interrupt during a server start is recorded rather than lost. */
  private serverTurns = new Map<string, ServerTurnSlot>();
  /** Turns waiting for their account's models before anything is launched (`accountsOnceStaged`): live, and stoppable. */
  private stagingWaits = new Map<string, StagingWait>();
  private serverTurnEndListeners: Array<(sessionId: string) => void> = [];
  private readonly support: Pick<OpencodeSupportInstall, "pending" | "wait"> | undefined;
  private remoteKills = new RemoteKills("opencode");

  /** Live readers rather than captured values: config.yaml hot-reloads, and a
   *  `remote` block edited while the daemon runs must take effect on the next
   *  turn rather than at the next restart. Mirrors the other engines. */
  private readRemoteConfig: () => RemoteExecutionConfig | undefined;
  private readGatewayPort: () => number;
  /** `engines.opencode.mode`, read live. Absent (or anything but `server`)
   *  means `run`: the engine then behaves exactly as it did before server mode
   *  existed, which matters because it is every claude employee's fallback. */
  private readMode: () => OpencodeMode;
  /** `engines.opencode.disableFff`, read live so a hot reload applies to the next
   *  process. Absent means on. */
  private readDisableFff: () => boolean;
  /** `engines.opencode.disableSubagents`, read live like {@link readDisableFff}. Absent means on. */
  private readDisableSubagents: () => boolean;
  private readCommandTimeoutMs: () => number;
  /** The declared opencode accounts, read per turn (opencode-accounts.ts). */
  private readAccounts: OpencodeAccountsReader;
  /** The effort levels (opencode variants) the registry knows for a model, read
   *  live because discovery refreshes. Absent: none, so no turn sends a variant. */
  private readEffortLevels: () => ModelEffortLevels;
  private servers?: OpencodeServerPool;

  constructor(opts: {
    remote?: () => RemoteExecutionConfig | undefined;
    gatewayPort?: () => number;
    mode?: () => OpencodeMode;
    disableFff?: () => boolean;
    disableSubagents?: () => boolean;
    /** `engines.opencode.commandTimeoutMs`, resolved, read per turn; absent or 0: no ceiling. */
    commandTimeoutMs?: () => number;
    /** The declared opencode accounts, staged as provider blocks; absent: none. */
    accounts?: OpencodeAccountsReader;
    /** The effort levels (variants) the model registry lists for a model. */
    effortLevels?: () => ModelEffortLevels;
    servers?: OpencodeServerPool;
    /** The install opencode 1.x waits for before a first turn; absent: turns do not look. */
    support?: Pick<OpencodeSupportInstall, "pending" | "wait">;
  } = {}) {
    this.support = opts.support;
    this.readRemoteConfig = opts.remote ?? (() => undefined);
    this.readGatewayPort = opts.gatewayPort ?? (() => 0);
    this.readMode = opts.mode ?? (() => "run");
    this.readDisableFff = opts.disableFff ?? (() => true);
    this.readDisableSubagents = opts.disableSubagents ?? (() => true);
    this.readCommandTimeoutMs = opts.commandTimeoutMs ?? (() => 0);
    this.readAccounts = opts.accounts ?? (() => undefined);
    this.readEffortLevels = opts.effortLevels ?? (() => () => []);
    this.servers = opts.servers;
  }

  /** Told when a server-mode turn has ended (the terminal view releases
   *  composer text it held back while the turn ran). */
  onServerTurnEnd(listener: (sessionId: string) => void): void {
    this.serverTurnEndListeners.push(listener);
  }

  kill(sessionId: string, reason = "Interrupted"): void {
    if (this.stopStagingWait(sessionId, reason)) return;
    const slot = this.serverTurns.get(sessionId);
    if (slot) {
      logger.info(`Interrupting opencode server turn for session ${sessionId}`);
      if (slot.turn) void slot.turn.interrupt(reason);
      else {
        slot.interrupted ??= reason;
        slot.wake?.();
      }
      return;
    }
    const live = this.liveProcesses.get(sessionId);
    // A turn whose answer is in and whose cost is being read has nothing left to stop;
    // stopping it now would turn a finished answer into an interruption.
    if (!live || live.readingCost) return;

    live.terminationReason = reason;
    logger.info(`Killing opencode process for session ${sessionId}`);

    try {
      live.rl.close();
    } catch {
      /* ignore */
    }

    this.terminate(live, sessionId);
  }

  /**
   * Stop the session's turn between two tool calls, never inside one (see
   * interruptAtToolBoundary). Only a server-mode turn can: a `run`-mode
   * process has no events to say what it is executing, and killing it cuts
   * whatever it is doing. A turn still waiting to start, or for its server, has
   * no call executing, so it is stopped as `kill` stops it.
   */
  async interruptAtToolBoundary(sessionId: string, reason: string, opts: { waitMs: number; beforeAbort?: () => boolean }): Promise<ToolBoundaryOutcome> {
    const slot = this.serverTurns.get(sessionId);
    if (!slot && !this.stagingWaits.get(sessionId)?.cuttable) return "unsupported";
    if (!slot?.turn) {
      if (opts.beforeAbort && !opts.beforeAbort()) return "over";
      this.kill(sessionId, reason);
      return "interrupted";
    }
    if (slot.turn.isSettled()) return "over";
    const { toolBoundary } = slot.turn;
    if (!toolBoundary) return "unsupported";
    return await interruptAtToolBoundary({ toolBoundary, interrupt: (why) => slot.turn!.interrupt(why) }, reason, opts);
  }

  /**
   * After a stop's `kill`: the session's server goes with the scope the stop ends, once the turn it cut short is over.
   * Resolves when the scope may be ended; null when no server of the session's is in one. See `OpencodeServerPool.retire`.
   */
  retireServer(sessionId: string): Promise<void> | null {
    return this.servers?.retire(sessionId, this.serverTurns.get(sessionId)?.over ?? Promise.resolve()) ?? null;
  }

  /** Stop a turn still waiting for its account's models; false when the session has no such wait. */
  private stopStagingWait(sessionId: string, reason: string): boolean {
    const waiting = this.stagingWaits.get(sessionId);
    if (!waiting) return false;
    logger.info(`Interrupting opencode turn for session ${sessionId} while it waits to start`);
    waiting.interrupted ??= reason;
    waiting.abort.abort();
    return true;
  }

  killAll(): void {
    for (const sessionId of [...this.stagingWaits.keys()]) {
      this.kill(sessionId, "Interrupted: gateway shutting down");
    }
    for (const sessionId of [...this.serverTurns.keys()]) {
      this.kill(sessionId, "Interrupted: gateway shutting down");
    }
    for (const sessionId of this.liveProcesses.keys()) {
      this.kill(sessionId, "Interrupted: gateway shutting down");
    }
  }

  /** Remote kills still in flight, for a shutdown to wait on. */
  pendingRemoteKills(): Promise<unknown> {
    return this.remoteKills.pending();
  }

  /**
   * A turn on an OpenCode 2 server can take a steered input (see
   * OpencodeV2ServerTurn.steer) while its own prompt is being run. A 1.x
   * turn, a `run`-mode process, a compaction and a session with no turn cannot.
   */
  canSteer(sessionId: string): boolean {
    return this.steerableTurn(sessionId)?.canSteer() ?? false;
  }

  /**
   * The tool call running in the foreground of the session's 2.x turn, from its event stream. This engine
   * has no soft interrupt, so it offers this as a plain method (see specs/009-voice-mode/contracts/providers.md):
   * the voice hub reads it to choose a steer with a holding line over a plain steer. Null for a 1.x turn,
   * a `run`-mode process, a compaction, or a session with no turn.
   */
  foregroundWork(sessionId: string): ForegroundWork | null {
    return this.steerableTurn(sessionId)?.foregroundWork() ?? null;
  }

  /** Hand `prompt` to the session's running 2.x turn; `"withdrawn"` at once when there is none. */
  async steer(sessionId: string, prompt: string): Promise<SteerOutcome> {
    const turn = this.steerableTurn(sessionId);
    if (!turn) return "withdrawn";
    try {
      return await turn.steer(prompt);
    } catch (err) {
      logger.warn(`opencode steer into session ${sessionId} failed: ${err instanceof Error ? err.message : String(err)}`);
      return "withdrawn";
    }
  }

  private steerableTurn(sessionId: string): OpencodeV2ServerTurn | undefined {
    // A message sent to a held session while its turn runs waits for a turn of its own.
    if (isHeldSession(sessionId)) return undefined;
    const turn = this.serverTurns.get(sessionId)?.turn;
    return turn instanceof OpencodeV2ServerTurn ? turn : undefined;
  }

  /** Batch engine: no warm-PTY reuse, every live process is an in-flight turn.
   *  Nothing idle to recycle on org-reload — no-op. */
  killIdle(): void {
    /* no-op */
  }

  isAlive(sessionId: string): boolean {
    if (this.stagingWaits.has(sessionId)) return true;
    const slot = this.serverTurns.get(sessionId);
    if (slot && !slot.turn?.isSettled()) return true;
    const live = this.liveProcesses.get(sessionId);
    return !!live && !live.proc.killed && live.proc.exitCode === null;
  }

  /** A scoped turn's gate (see {@link scopedTurnRefusal}), registered as a wait so an interrupt during it is kept. The result that ends the turn, or undefined to go on. */
  private async gateScopedTurn(opts: EngineRunOpts): Promise<EngineResult | undefined> {
    const id = opts.sessionId!;
    const waiting: StagingWait = { abort: new AbortController() };
    this.stagingWaits.set(id, waiting);
    let refusal: string | undefined;
    try {
      refusal = await this.scopedTurnRefusal(opts);
    } finally {
      if (this.stagingWaits.get(id) === waiting) this.stagingWaits.delete(id);
    }
    if (waiting.interrupted) return interruptedBeforePost(opts, waiting.interrupted);
    return refusal ? scopedPlainRunRefusal(opts, refusal) : undefined;
  }

  /**
   * Why a department-scoped session's turn may not run here at all, or undefined. Its server is read back before it is used,
   * so it needs a gateway that is not Windows (unless it runs on a remote host), server mode (a plain `run` cannot be read back), a binary at or past the version its confinement was verified
   * on, and the department's stage directory as its working directory. On a remote host the binary's version comes from the
   * host's facts, which the staging reads (engines/opencode-server.ts, before anything is written), the working directory is the
   * host's copy of the stage directory, which the staging checks (`scopedRemoteDepartment`), and the target must name the department.
   */
  private async scopedTurnRefusal(opts: EngineRunOpts): Promise<string | undefined> {
    const scoped = scopedOpencodeSpecFor(opts.sessionId);
    if (!scoped) return undefined;
    const platform = scopedOpencodePlatformProblem({ remote: isRemoteTarget(opts) });
    if (platform) return platform;
    if (!this.servers || this.readMode() !== "server") return SCOPED_OPENCODE_MODE_PROBLEM;
    if (isRemoteTarget(opts)) {
      return opts.remoteDepartment === scoped.department ? undefined : "its remote target does not name the session's department, so the host's copy of the department's stage directory cannot be used";
    }
    const version = scopedOpencodeVersionProblem(await localOpencodeVersion(resolveBin("opencode", opts.bin)));
    if (version) return version;
    return path.resolve(opts.cwd) === scoped.stageDir ? undefined : "it is not running in the department's stage directory";
  }

  /** The accounts this turn's session may use, asked for as the session on the model it runs. */
  private accountsFor(sessionId: string, model: string | undefined): ReturnType<OpencodeAccountsReader> {
    return this.readAccounts({ sessionId, ...(model ? { model } : {}) });
  }

  async run(requested: EngineRunOpts): Promise<EngineResult> {
    // A held session's turn is given the hold by whoever calls (sessions/held/central.ts); a call that was not is refused.
    if (!requested.held && requested.sessionId && isHeldSession(requested.sessionId)) return { sessionId: requested.resumeSessionId ?? "", result: "", error: "held: this turn was not given the hold" };
    // An unscoped turn goes straight on, with nothing awaited first: its slot is registered before the caller can interrupt it.
    if (scopedOpencodeSpecFor(requested.sessionId)) {
      const gated = await this.gateScopedTurn(requested);
      if (gated) return gated;
    }
    const trackingId = requested.sessionId || `opencode-${Date.now()}`;
    const accounts = this.accountsFor(trackingId, requested.model);
    // An account model whose base's details have not loaded yet (a fresh gateway's first turn) waits for them: staged now,
    // the account would list no models. Before the effort is resolved, since the same discovery brings the model's levels.
    if (awaitsAccountModels(requested, accounts)) return await this.runOnceStaged(requested, trackingId, accounts);
    return await this.runStaged(requested, trackingId, accounts);
  }

  /** The wait for the account's models, registered so that `kill` stops it and `isAlive` sees it. Stopped, nothing is launched. */
  private async runOnceStaged(requested: EngineRunOpts, trackingId: string, accounts: NonNullable<ReturnType<OpencodeAccountsReader>>): Promise<EngineResult> {
    const waiting: StagingWait = { abort: new AbortController() };
    this.stagingWaits.set(trackingId, waiting);
    let staged: Awaited<ReturnType<typeof accountsOnceStaged>>;
    try {
      staged = await accountsOnceStaged(requested, accounts, () => this.accountsFor(trackingId, requested.model), { signal: waiting.abort.signal });
    } finally {
      if (this.stagingWaits.get(trackingId) === waiting) this.stagingWaits.delete(trackingId);
    }
    if ("interrupted" in staged) return interruptedBeforePost(requested, waiting.interrupted ?? "Interrupted");
    if ("result" in staged) return staged.result;
    return await this.runStaged(requested, trackingId, staged.accounts);
  }

  private async runStaged(requested: EngineRunOpts, trackingId: string, accounts: ReturnType<OpencodeAccountsReader>): Promise<EngineResult> {
    // From here on `effortLevel` is the variant to send, or nothing.
    const opts = withKnownEffort(requested, this.readEffortLevels());
    const onStream = opts.onStream || null;
    if (this.waitsForSupport(opts)) {
      const stopped = await this.awaitSupport(opts, trackingId, onStream);
      if (stopped) return stopped;
    }
    // A model this host's opencode cannot serve fails here, with the reason, rather than inside opencode with none.
    // Only a model an account's 1.x block leaves out waits on the binary; any other turn starts without yielding.
    if (mayBeUnserved(opts, accounts)) return await this.runIfServed(opts, trackingId, onStream, accounts);
    return await this.dispatch(opts, trackingId, onStream, accounts);
  }

  /**
   * A local turn that would sit in opencode's first-use install waits for the gateway's instead, saying so: a server's
   * bootstrap budget is shorter than the install can be. The result that ends the turn, or undefined to go on. A held
   * or department-scoped server has config folders of its own.
   */
  private async awaitSupport(opts: EngineRunOpts, trackingId: string, onStream: ((delta: StreamDelta) => void) | null): Promise<EngineResult | undefined> {
    const cuttable = Boolean(opts.sessionId) && this.servers !== undefined && this.readMode() === "server";
    const waiting: StagingWait = { abort: new AbortController(), cuttable };
    this.stagingWaits.set(trackingId, waiting);
    try {
      await this.support!.wait(opts.bin, { signal: waiting.abort.signal, onWaiting: () => onStream?.({ type: "status", content: SUPPORT_INSTALL_NOTICE }) });
    } catch (err) {
      logger.warn(`opencode turn for session ${trackingId} did not wait for the plugin support install: ${String(err)}`);
    } finally {
      if (this.stagingWaits.get(trackingId) === waiting) this.stagingWaits.delete(trackingId);
    }
    return waiting.interrupted ? interruptedBeforePost(opts, waiting.interrupted) : undefined;
  }

  private waitsForSupport(opts: EngineRunOpts): boolean {
    return !isRemoteTarget(opts) && !opts.held && !scopedOpencodeSpecFor(opts.sessionId) && (this.support?.pending(opts.bin) ?? false);
  }

  /** A turn on a model a 1.x binary would leave out: asks the host's binary first, and fails the turn with the reason when it is 1.x. */
  private async runIfServed(
    opts: EngineRunOpts,
    trackingId: string,
    onStream: ((delta: StreamDelta) => void) | null,
    accounts: ReturnType<OpencodeAccountsReader>,
  ): Promise<EngineResult> {
    return (await unservedTurnResult(opts, accounts)) ?? (await this.dispatch(opts, trackingId, onStream, accounts));
  }

  /** The turn on a server, or one headless run. */
  private async dispatch(
    opts: EngineRunOpts,
    trackingId: string,
    onStream: ((delta: StreamDelta) => void) | null,
    accounts: ReturnType<OpencodeAccountsReader>,
  ): Promise<EngineResult> {
    // The mode is read once: it is the operator's to change at any time, and a turn that read `server` at its gate must not
    // find `run` here (the scoped gate in `run` read it before the awaits that led to this point).
    const serverMode = this.servers !== undefined && this.readMode() === "server";
    // A server belongs to a Hundredfold session; a turn without one has nothing to reuse it.
    if (serverMode && opts.sessionId) {
      return await this.runOnServer(opts, trackingId, onStream);
    }
    // A department-scoped turn is run on its read-back server or not at all, whatever the mode is by now.
    if (scopedOpencodeSpecFor(opts.sessionId)) return scopedPlainRunRefusal(opts, SCOPED_OPENCODE_MODE_PROBLEM);
    // A held turn is posted to its own server, where the hold is read back: no other way of running it is held.
    if (opts.held) return { sessionId: opts.resumeSessionId || "", result: "", error: "held: this assistant needs opencode in server mode" };
    // Back in `run` mode with servers still warm from `server` mode: stop them,
    // and wait, or this turn's `opencode run` would write a session a server
    // still holds. (Only in `run` mode: a server-mode turn without a session id
    // must not stop every other session's server.)
    if (this.servers && !serverMode && this.servers.size() > 0) await this.servers.stopAll();
    return await this.runPlain(opts, trackingId, onStream, accounts);
  }

  /** One headless `opencode run` for this turn — the `run` mode, unchanged. `accounts` is what this turn's reader already answered. */
  private async runPlain(
    opts: EngineRunOpts,
    trackingId: string,
    onStream: ((delta: StreamDelta) => void) | null,
    accountsRead?: ReturnType<OpencodeAccountsReader>,
  ): Promise<EngineResult> {
    // The one place a plain `opencode run` starts: no scoped turn gets past here, however it came (the mode flipped, a server
    // that did not start), because only a server is read back before it is used and given the confined environment.
    if (scopedOpencodeSpecFor(opts.sessionId)) return scopedPlainRunRefusal(opts, SCOPED_OPENCODE_MODE_PROBLEM);
    // The binary's version decides the staged config's shape and whether the
    // turn needs `--standalone` (opencode-launch.ts); a remote host's comes
    // with its facts.
    const commandTimeoutMs = this.readCommandTimeoutMs();
    const accounts = accountsRead ?? this.accountsFor(trackingId, opts.model);
    const processOptions = { disableFff: this.readDisableFff(), disableSubagents: this.readDisableSubagents(), ...(commandTimeoutMs > 0 ? { commandTimeoutMs } : {}), ...(accounts ? { accounts } : {}) };
    if (!isRemoteTarget(opts)) {
      const api = opencodeApiOf(await localOpencodeVersion(resolveBin("opencode", opts.bin)));
      return await this.launch(localOpencodeLaunch(opts, trackingId, { api, ...processOptions }), trackingId, onStream);
    }
    const plan = await remoteOpencodeLaunch(opts, trackingId, {
      remote: this.readRemoteConfig(),
      gatewayPort: this.readGatewayPort(),
      ...processOptions,
    });
    return withNotices(await this.launch(plan, trackingId, onStream), plan.notices ?? []);
  }

  /**
   * The turn, sent to the session's opencode server over its HTTP API (see
   * `opencode-server-turn.ts` for why not `run --attach`). The server's events
   * are read by the same `OpencodeTurn` parser as `run` mode's stdout. An
   * interrupt aborts the turn on the server and waits for it to go idle.
   *
   * A server that will not start is not a reason to fail the turn: it runs as
   * a plain `opencode run` instead, with a warning, after making sure no server
   * is left holding the session.
   */
  private async runOnServer(
    opts: EngineRunOpts,
    trackingId: string,
    onStream: ((delta: StreamDelta) => void) | null,
  ): Promise<EngineResult> {
    let end!: () => void;
    const slot: ServerTurnSlot = { over: new Promise((resolve) => { end = resolve; }) };
    this.serverTurns.set(trackingId, slot);
    try {
      const server = await this.serverForTurn(slot, opts, trackingId);
      if (!server) return interruptedBeforePost(opts, slot.interrupted!);
      if (server instanceof Error) return await this.fallBackToRun(opts, trackingId, onStream, server);
      const turn = await this.runServerTurn(server, slot, opts, trackingId, onStream);
      if (turn instanceof Error) return await this.fallBackToRun(opts, trackingId, onStream, turn);
      return turn;
    } finally {
      if (this.serverTurns.get(trackingId) === slot) this.serverTurns.delete(trackingId);
      end();
      for (const listener of this.serverTurnEndListeners) listener(trackingId);
    }
  }

  /**
   * The session's server for this turn, the error it would not start with, or
   * undefined when the turn was interrupted before it had one. A start can take
   * as long as the instance's bootstrap (up to bootstrapTimeoutMs), which an
   * interrupt must not wait out: once the slot records one, this
   * returns without a hold. The start carries on so the next turn finds the
   * server warm, and the hold it takes is dropped once it exists; a start that
   * fails has already stopped its own server.
   */
  private async serverForTurn(slot: ServerTurnSlot, opts: EngineRunOpts, trackingId: string): Promise<OpencodeServer | Error | undefined> {
    const servers = this.servers!;
    // An interrupt also ends a wait for another turn to release the server.
    const waiting = new AbortController();
    const interrupted = new Promise<undefined>((resolve) => {
      slot.wake = () => {
        waiting.abort();
        resolve(undefined);
      };
    });
    const acquiring = servers.acquire(trackingId, serverSpecFor(opts), { signal: waiting.signal }).catch((err: unknown) => err as Error);
    const server = await Promise.race([acquiring, interrupted]);
    if (!slot.interrupted) return server;
    void acquiring.then((started) => { if (!(started instanceof Error)) servers.release(trackingId); });
    return undefined;
  }

  /** No server for this turn: run it as a plain `opencode run`, once nothing
   *  is left holding the session. */
  private async fallBackToRun(
    opts: EngineRunOpts,
    trackingId: string,
    onStream: ((delta: StreamDelta) => void) | null,
    why: Error,
  ): Promise<EngineResult> {
    // A department-scoped turn never runs as a plain `run` either: only a server is read back before it is used.
    if (scopedOpencodeSpecFor(opts.sessionId)) {
      logger.warn(`opencode scoped turn for session ${trackingId}: no server (${why.message})`);
      // What the server said stays in the log: a refusal's own sentence (ScopedServerRefusal) is the gateway's, a stderr tail is not.
      const reason = why instanceof ScopedServerRefusal ? why.message : "its opencode server did not start, and a department-scoped turn never runs as a plain opencode run";
      return scopedPlainRunRefusal(opts, reason);
    }
    // A held turn is posted to its own server and never runs as a plain `run`, which has no such read-back. A server that
    // would not start with the gateway's tools is an engine that is slow, not one that is loose: the turn is tried again, and
    // its person told to try later. What the server said is the log's, and never the person's.
    if (opts.held) {
      logger.warn(`opencode held turn for session ${trackingId}: no server (${why.message})`);
      return { sessionId: opts.resumeSessionId || "", result: "", error: "held: no server", held: { kind: "missing", reason: "the engine's server could not be started with the gateway's tools", engine: "opencode", version: opts.held.version } };
    }
    logger.warn(`opencode server mode: no server for session ${trackingId} (${why.message}); running this turn as a plain opencode run`);
    await this.servers!.stop(trackingId);
    // Still this turn's slot until the plain run's process exists to be killed.
    const interrupted = this.serverTurns.get(trackingId)?.interrupted;
    if (interrupted) return interruptedBeforePost(opts, interrupted);
    this.serverTurns.delete(trackingId);
    return await this.runPlain(opts, trackingId, onStream);
  }

  /** One turn on a server this session already holds; releases the hold.
   *  An error, not a result, when the server's event stream never connected:
   *  nothing was posted, and the server is stopped so the session's next turn
   *  starts a fresh one rather than meeting this one again. */
  private async runServerTurn(
    server: OpencodeServer,
    slot: ServerTurnSlot,
    opts: EngineRunOpts,
    trackingId: string,
    onStream: ((delta: StreamDelta) => void) | null,
  ): Promise<EngineResult | Error> {
    const servers = this.servers!;
    // `/compact` is opencode's own compaction, not a prompt (see
    // opencode-server-compaction.ts) — Hundredfold's self-compaction queues it, and an
    // operator may type it.
    if (isCompactCommand(opts.prompt)) return await this.runServerCompaction(server, slot, opts, trackingId);
    // Stop the server once the hold is released: its API drifted, or it never streamed.
    let retire = false;
    // Everything from here on is inside the try: a hold left behind would keep
    // the next turn for another spec waiting on this server for good.
    try {
      const { opts: turnOpts, notices } = await turnForServer(server, slot, opts, trackingId);
      // An interrupt that arrived during the copy: nothing has been posted yet.
      if (slot.interrupted) return interruptedBeforePost(opts, slot.interrupted);
      const turn = this.buildServerTurn(server, turnOpts, onStream, trackingId, (reason) => {
        retire = true;
        servers.markUnsupported(server.hostKey, `opencode ${server.hostKey} server API drift: ${reason}`);
      });
      slot.turn = turn;
      logger.info(
        `opencode engine starting on the session's server (${server.hostKey} ${server.apiUrl}): ${describeOpencodeLaunch(opts)} `
        + `(resume: ${opts.resumeSessionId || "none"})`,
      );
      const result = await turn.run();
      if (turn.serverUnreachable) {
        retire = true;
        slot.turn = undefined; // a later interrupt is the slot's (see kill), which the fallback honours
        return new Error(result.error ?? "the server's event stream did not connect");
      }
      if (result.error) logger.error(result.error);
      if ("serverRefused" in turn && turn.serverRefused) retire = true;
      return withNotices(result, notices);
    } finally {
      servers.release(trackingId);
      // A plain `run` resumes the same opencode session, so no server may still hold it.
      if (retire) await servers.stop(trackingId);
    }
  }

  /** The turn that drives this server's API, wired to the engine's server
   *  registry. `onDrift` is called if the server's events stop matching what
   *  the turn reads, so this engine can retire the server (see ServerTurnDeps). */
  private buildServerTurn(
    server: OpencodeServer,
    opts: EngineRunOpts,
    onStream: ((delta: StreamDelta) => void) | null,
    trackingId: string,
    onDrift: (reason: string) => void,
  ): OpencodeServerTurn | OpencodeV2ServerTurn {
    const servers = this.servers!;
    // The API the server speaks decides which turn drives it (opencode-version.ts).
    const Turn = server.api === 2 ? OpencodeV2ServerTurn : OpencodeServerTurn;
    return new Turn(server, opts, onStream, {
      abort: (target) => servers.abortTurn(trackingId, target),
      onSessionId: (id) => servers.noteEngineSession(trackingId, id),
      fallbackPluginOnHost: () => hostHasInternalFallback(server.remote?.staging.destination),
      fallbackPluginAbortsTurns: () => fallbackPluginAbortsTurns(server.api, server.remote?.staging.destination),
      onProtocolDrift: onDrift,
    });
  }

  /** A `/compact` turn on the session's server; releases the hold. */
  private async runServerCompaction(
    server: OpencodeServer,
    slot: ServerTurnSlot,
    opts: EngineRunOpts,
    trackingId: string,
  ): Promise<EngineResult> {
    try {
      const compaction = server.api === 2
        ? new OpencodeV2ServerCompaction(server, opts, (target) => this.servers!.abortTurn(trackingId, target))
        : new OpencodeServerCompaction(server, opts);
      slot.turn = compaction;
      logger.info(`opencode engine compacting session ${opts.resumeSessionId || "(none yet)"} on its server (${server.hostKey})`);
      const result = await compaction.run();
      if (result.error) logger.error(result.error);
      return result;
    } finally {
      this.servers!.release(trackingId);
    }
  }

  /** Spawn one opencode run — local or over ssh — and resolve when it settles.
   *  Everything below this line is transport-agnostic: it reads the same JSON
   *  event stream either way. */
  private launch(
    plan: OpencodeLaunchPlan,
    trackingId: string,
    onStream: ((delta: StreamDelta) => void) | null,
  ): Promise<EngineResult> {
    return new Promise((resolve, reject) => {
      const launched = plan.remote ? plan : sessionLaunch(plan.bin, plan.args, trackingId, plan.env);
      const proc = spawn(launched.bin, launched.args, {
        cwd: plan.cwd,
        env: plan.env,
        stdio: ["pipe", "pipe", "pipe"],
        // Own the whole group so a kill reaches every child. For a remote run
        // the group is only the local ssh client, and closing its channel
        // signals nothing on the other side (no tty, so no hangup) — the
        // remote opencode is killed by name instead; see `terminate`.
        detached: process.platform !== "win32",
      });

      this.writePrompt(proc, trackingId, plan.prompt);
      const live = this.track(proc, plan, trackingId, resolve);
      this.attachStreams(proc, live, trackingId, onStream, reject);
    });
  }

  /** Register the run so `kill`, `isAlive` and the timeout can reach it. */
  private track(
    proc: ChildProcess,
    plan: OpencodeLaunchPlan,
    trackingId: string,
    resolve: (res: EngineResult) => void,
  ): LiveProcess {
    const live: LiveProcess = {
      proc,
      rl: readline.createInterface({ input: proc.stdout!, terminal: false }),
      terminationReason: null,
      stderr: "",
      settled: false,
      resolve,
      turn: new OpencodeTurn(plan.sessionIdOut, () => fallbackPluginAbortsTurns(plan.api, plan.remote?.destination)),
      ...(plan.configHandle ? { configHandle: plan.configHandle } : {}),
      ...(plan.runOpencode ? { runOpencode: plan.runOpencode } : {}),
      ...(plan.remote ? { remote: plan.remote } : {}),
    };
    this.liveProcesses.set(trackingId, live);
    this.armTurnTimeout(trackingId, live);
    return live;
  }

  private attachStreams(
    proc: ChildProcess,
    live: LiveProcess,
    trackingId: string,
    onStream: ((delta: StreamDelta) => void) | null,
    reject: (err: Error) => void,
  ): void {
    live.rl.on("line", (line) => live.turn.readLine(line, onStream));

    proc.stderr?.on("data", (d: Buffer) => {
      const chunk = d.toString();
      live.stderr = (live.stderr + chunk).slice(-STDERR_MAX);
      for (const l of chunk.trim().split("\n").filter(Boolean)) logger.debug(`[opencode stderr] ${l}`);
    });

    proc.on("close", (code) => this.settle(trackingId, code));

    proc.on("error", (err) => {
      const l = this.liveProcesses.get(trackingId);
      if (!l || l.settled) return;
      l.settled = true;
      this.clearTimers(l);
      cleanupOpencodeSessionConfig(l.configHandle);
      this.liveProcesses.delete(trackingId);
      reject(new Error(`Failed to spawn opencode CLI: ${err.message}`));
    });
  }

  private writePrompt(proc: ChildProcess, trackingId: string, prompt: string): void {
    if (!proc.stdin) {
      logger.error(`opencode engine spawned without a stdin pipe for session ${trackingId}; the prompt cannot be delivered`);
      return;
    }
    // A prompt written to an opencode that has already died raises EPIPE here;
    // the close handler reports the real failure, so surface it and move on.
    proc.stdin.on("error", (err: Error) => {
      logger.warn(`opencode engine could not write the prompt to stdin for session ${trackingId}: ${err.message}`);
    });
    proc.stdin.write(prompt);
    proc.stdin.end();
  }

  private armTurnTimeout(trackingId: string, live: LiveProcess): void {
    live.hardTimeout = setTimeout(() => {
      const l = this.liveProcesses.get(trackingId);
      if (!l || l.settled) return;
      l.terminationReason = "opencode turn timed out";
      logger.warn(`opencode turn timed out for session ${trackingId}; terminating process`);
      this.terminate(l, trackingId);
    }, TURN_TIMEOUT_MS);
    live.hardTimeout.unref?.();
  }

  /** End the run — for a remote run the opencode on the other host FIRST, and
   *  the local ssh client only once that has answered; see `RemoteKills`. */
  private terminate(live: LiveProcess, trackingId: string): void {
    this.remoteKills.terminate(live, trackingId, () => this.signalLocal(live));
  }

  private signalLocal(live: LiveProcess): void {
    this.signalProcess(live.proc, "SIGTERM");
    setTimeout(() => {
      if (live.proc.exitCode === null) this.signalProcess(live.proc, "SIGKILL");
    }, 2000).unref?.();
  }

  /** Resolve a live run exactly once, mirroring the other batch engines. */
  private settle(trackingId: string, code: number | null): void {
    const live = this.liveProcesses.get(trackingId);
    if (!live || live.settled) return;
    live.settled = true;
    this.clearTimers(live);
    cleanupOpencodeSessionConfig(live.configHandle);

    try {
      live.rl.close();
    } catch {
      /* ignore */
    }
    // `close` should mean the child is gone, but keep this defensive guard for
    // abnormal streams where settle() runs before exit accounting lands.
    if (live.proc.exitCode === null) {
      try {
        live.proc.kill();
      } catch {
        /* ignore */
      }
    }

    const finish = () => {
      this.liveProcesses.delete(trackingId);
      const result = live.turn.result({ code, terminationReason: live.terminationReason, stderr: live.stderr });
      if (result.error) logger.error(result.error);
      live.resolve(result);
    };
    // A remote run settles only once the opencode over there is known to be
    // gone: the next turn starts on this settle, and would otherwise start
    // beside it. A local run has nothing to wait for.
    void this.remoteKills.beforeSettle(live, trackingId, code)
      .then(() => this.adoptRecordedCost(live))
      .finally(finish);
  }

  /** A 2.x `run` turn's stream does not carry its whole cost; opencode's own record of
   *  the turn's messages does (opencode-v2-run-cost.ts). A turn that ran no step has no
   *  message to read, and a 1.x binary has nothing to ask. */
  private async adoptRecordedCost(live: LiveProcess): Promise<void> {
    const sessionId = live.turn.engineSessionId;
    const from = live.turn.firstTurnMessageId;
    if (!live.runOpencode || !sessionId || !from) return;
    live.readingCost = true;
    const recorded = await readRecordedTurn(live.runOpencode, sessionId, from);
    if (recorded) live.turn.adoptRecordedCost(recorded);
  }

  private clearTimers(live: LiveProcess): void {
    if (live.hardTimeout) clearTimeout(live.hardTimeout);
    live.hardTimeout = undefined;
  }

  private signalProcess(proc: ChildProcess, signal: NodeJS.Signals): void {
    if (proc.exitCode !== null) return;
    try {
      if (process.platform !== "win32" && proc.pid) {
        process.kill(-proc.pid, signal);
      } else {
        proc.kill(signal);
      }
    } catch (err) {
      logger.debug(`Failed to send ${signal} to opencode process: ${err instanceof Error ? err.message : err}`);
    }
  }
}

/** A turn waiting for its account's models before it is staged: the interrupt that stopped the wait, and what stops it. */
interface StagingWait {
  interrupted?: string;
  abort: AbortController;
  /** A server-mode turn waiting to start: a new message may cut it, as it may one waiting for its server. */
  cuttable?: boolean;
}

/** The turn as `server`'s host can run it. A remote one cannot open the gateway's paths, so the turn names
 *  the files where its session sees them, copied there first when it is department-scoped. An interrupt of
 *  `slot` meanwhile ends the copy. */
async function turnForServer(server: OpencodeServer, slot: ServerTurnSlot, opts: EngineRunOpts, sessionId: string): Promise<DeliveredAttachments<EngineRunOpts>> {
  if (!server.remote) return { opts, notices: [] };
  const { destination, sessionHome } = server.remote.staging;
  const copying = new AbortController();
  slot.wake = () => copying.abort();
  if (slot.interrupted) copying.abort();
  return await deliverRemoteAttachments(opts, { destination, sessionHome, sessionId, signal: copying.signal });
}


/** A server-mode turn from its start: the interrupt that arrived before it had
 *  a server, and the turn once it has one. */
interface ServerTurnSlot {
  /** Resolves once the turn is over, its interrupt included. */
  over: Promise<void>;
  interrupted?: string;
  /** Wakes a turn still waiting for its server when it is interrupted. */
  wake?: () => void;
  /** A compaction has no tool calls, hence no `toolBoundary`: it is never stopped at one. */
  turn?: Pick<OpencodeServerTurn, "run" | "interrupt" | "isSettled"> & { toolBoundary?: ToolBoundary };
}

/** The result of a turn interrupted before its prompt reached a server: nothing
 *  ran, so nothing is lost, and the session to resume is the one it was given. */
function interruptedBeforePost(opts: EngineRunOpts, reason: string): EngineResult {
  return { sessionId: opts.resumeSessionId || "", result: "", error: reason };
}

/** The result that ends a department-scoped turn which may not run, with the gateway's own reason (never what a server printed). */
function scopedPlainRunRefusal(opts: EngineRunOpts, reason: string): EngineResult {
  return { sessionId: opts.resumeSessionId || "", result: "", error: `This department-scoped session cannot start a turn: ${reason}.` };
}

/** The scope a department-scoped session's server is started with; nothing for any other session. */
function scopedSpecPart(sessionId: string | undefined): { scoped?: OpencodeServerSpec["scoped"] } {
  const scoped = scopedOpencodeSpecFor(sessionId);
  return scoped ? { scoped } : {};
}

/** What a turn needs its server started with. */
function serverSpecFor(opts: EngineRunOpts): OpencodeServerSpec {
  const scoped = scopedSpecPart(opts.sessionId);
  // A scoped session's MCP set is held to its department's here once more, so the server's staged config and its read-back derive from one confined list.
  const resolvedMcp = confinedScopedMcp(opts.resolvedMcp, scoped.scoped);
  return {
    cwd: opts.cwd || HUNDREDFOLD_HOME,
    ...(opts.bin ? { bin: opts.bin } : {}),
    ...(opts.model ? { model: opts.model } : {}),
    ...(resolvedMcp ? { resolvedMcp } : {}),
    ...(opts.held ? { held: opts.held } : {}),
    ...scoped,
    ...remoteSpecFields(opts),
  };
}
