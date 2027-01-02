import * as pty from "node-pty";
import type { EngineResult, EngineRunOpts, InterruptibleEngine, ResolvedMcpConfig } from "../shared/types.js";
import { logger } from "../shared/logger.js";
import { HUNDREDFOLD_HOME } from "../shared/paths.js";
import { resolveBin } from "../shared/resolve-bin.js";
import { buildEngineChildEnv } from "../shared/child-env.js";
import { employeeSessionEnv } from "../sessions/employee-env.js";
import { sessionIdentityEnv } from "../sessions/identity-env.js";
import { CONVERSATION_KEPT } from "./musecode-turn-text.js";
import { PtyLifecycleManager } from "./pty-lifecycle.js";
import { PtyStreamManager, createPtyHandle, setCapped } from "./pty-stream.js";
import type { PtyControlEvent, PtyIdleSpawnOpts, PtySnapshotSubscription, PtyViewEngine } from "./pty-view-engine.js";
import { buildMuseViewArgs, type MuseViewArgs } from "./musecode-view-args.js";
import { isRemoteTarget } from "../shared/remote-target.js";
import { sessionLaunch } from "../work-grants/session-launch.js";

/** Why a work turn cannot run on the terminal view's engine. */
export const MUSECODE_VIEW_ONLY =
  "Muse Code's terminal view is view-only; work turns run on the Muse Code engine.";

/** Why the terminal is not opened while a turn holds the session. */
export const MUSECODE_TURN_RUNNING = "A turn is running; the terminal opens when it ends.";

/**
 * Why no terminal opens for a session that runs on a remote host. Its
 * conversation is in Muse's store on that host, so `muse resume` here would open
 * on nothing; the transcript is the view.
 */
export const MUSECODE_REMOTE_VIEW =
  "This Muse Code session runs on a remote host, which has no terminal view yet; its transcript shows each turn.";

/** How long a headless turn waits for a view it has closed to let go of the session. */
const VIEW_EXIT_WAIT_MS = 4000;

export interface MusecodeInteractiveDeps {
  /** Whether a turn is in flight on this session. Muse does not stop a terminal opening on a session a turn holds, so none is opened then. */
  turnRunning?: (sessionId: string) => boolean;
  /** `engines.musecode.bin`. */
  bin?: () => string | undefined;
  /** What a turn of this session would be launched with: the employee's `cliFlags` and its MCP set. */
  resolveLaunch?: (sessionId: string) => { cliFlags?: string[]; resolvedMcp?: ResolvedMcpConfig } | undefined;
}

/**
 * The dashboard terminal for a Muse Code session: Muse's own TUI,
 * `muse resume <id>` in a PTY, on the conversation the session's turns write to.
 *
 * VIEW-ONLY, like Hermes's. Muse keeps one owner per session: while a TUI has a
 * session open, a `muse serve` host (which is what a turn is) is refused with
 * `sessionInUse`. The reverse is not guarded: a TUI opened while a turn's host
 * holds the session gets in and the two interleave. So work turns never run
 * here, the headless engine says plainly when the terminal holds its session,
 * and this engine opens no terminal while a turn is running (the dashboard also
 * locks its view switch).
 */
export class MusecodeInteractiveEngine implements InterruptibleEngine, PtyViewEngine {
  name = "musecode" as const;
  private streams: PtyStreamManager;
  private lastGeom = new Map<string, { cols: number; rows: number }>();
  /** The conversation each warm view was opened on: "" for a fresh TUI. */
  private opened = new Map<string, string>();
  private viewers = new Map<string, number>();
  private exits = new Map<string, Promise<void>>();

  constructor(private lifecycle: PtyLifecycleManager, private deps: MusecodeInteractiveDeps = {}) {
    this.streams = new PtyStreamManager("Muse Code PTY", (id) => this.lifecycle.getWarm(id) !== undefined);
    lifecycle.onRelease((id) => {
      this.opened.delete(id);
      this.exits.delete(id);
      // The lifecycle's own viewer count goes with the process, so this does too:
      // a terminal that restarts is entered again by the socket that was on it.
      this.viewers.delete(id);
    });
  }

  /** v1: the view is view-only. Work turns run through `MusecodeEngine`. */
  async run(opts: EngineRunOpts): Promise<EngineResult> {
    // Said as a failed turn on a conversation that is intact, never as a dead
    // session: the runner clears a resume id for a result with no work and no
    // such mark, and a message sent in the CLI view must not cost the session its conversation.
    return { sessionId: opts.resumeSessionId ?? "", result: "", error: MUSECODE_VIEW_ONLY, ...(opts.resumeSessionId ? CONVERSATION_KEPT : {}) };
  }

  // ── PtyViewEngine ─────────────────────────────────────────────────────────

  ensureIdleSpawn(hundredfoldSessionId: string, opts: PtyIdleSpawnOpts): void {
    this.assertCanOpen(hundredfoldSessionId, opts);
    if (opts.cols && opts.rows) setCapped(this.lastGeom, hundredfoldSessionId, { cols: opts.cols, rows: opts.rows });
    if (this.lifecycle.getWarm(hundredfoldSessionId)) {
      // A TUI opened before the session had a conversation is a different one
      // from what its turns have written since; show the real one.
      const opened = this.opened.get(hundredfoldSessionId);
      if (!opts.engineSessionId || opened === opts.engineSessionId) return;
      logger.info(`Muse Code view for ${hundredfoldSessionId} was opened on ${opened || "a new conversation"}; reopening on ${opts.engineSessionId}`);
      this.kill(hundredfoldSessionId, "Reopening the terminal on the session's conversation");
    }
    const handle = this.spawn(hundredfoldSessionId, opts);
    this.lifecycle.adopt(hundredfoldSessionId, handle);
  }

  /** Refuse a terminal whose conversation is on another host, or one that would open while a turn holds the session. */
  private assertCanOpen(sessionId: string, opts: PtyIdleSpawnOpts): void {
    if (isRemoteTarget(opts)) throw new Error(MUSECODE_REMOTE_VIEW);
    if (this.wouldSpawn(sessionId, opts) && this.deps.turnRunning?.(sessionId)) throw new Error(MUSECODE_TURN_RUNNING);
  }

  /** Whether opening a terminal for this session starts a process: none is warm, or the warm one is on another conversation. */
  private wouldSpawn(sessionId: string, opts: PtyIdleSpawnOpts): boolean {
    if (!this.lifecycle.getWarm(sessionId)) return true;
    return !!opts.engineSessionId && this.opened.get(sessionId) !== opts.engineSessionId;
  }

  hasWarmPty(sessionId: string): boolean {
    return this.lifecycle.getWarm(sessionId) !== undefined;
  }

  subscribeWithSnapshot(
    sessionId: string,
    cb: (data: Buffer) => void,
    onControl?: (event: PtyControlEvent) => void,
  ): PtySnapshotSubscription {
    return this.streams.subscribeWithSnapshot(sessionId, cb, onControl);
  }

  restartPty(sessionId: string, opts: PtyIdleSpawnOpts): void {
    if (this.deps.turnRunning?.(sessionId)) throw new Error(MUSECODE_TURN_RUNNING);
    this.kill(sessionId, "Interrupted: terminal restart requested");
    this.ensureIdleSpawn(sessionId, opts);
  }

  setViewing(sessionId: string, viewing: boolean): void {
    // Counted here because the lifecycle keeps its count private.
    const count = Math.max(0, (this.viewers.get(sessionId) ?? 0) + (viewing ? 1 : -1));
    if (count > 0) this.viewers.set(sessionId, count);
    else this.viewers.delete(sessionId);
    if (viewing) this.lifecycle.viewerEnter(sessionId);
    else this.lifecycle.viewerLeave(sessionId);
  }

  writeStdin(sessionId: string, text: string): void {
    this.proc(sessionId)?.write(`${text}\r`);
  }

  writeRaw(sessionId: string, data: string): void {
    this.proc(sessionId)?.write(data);
  }

  resizePty(sessionId: string, cols: number, rows: number): void {
    setCapped(this.lastGeom, sessionId, { cols, rows });
    this.streams.resize(sessionId, cols, rows);
    try { this.proc(sessionId)?.resize(cols, rows); } catch { /* gone */ }
  }

  // ── InterruptibleEngine ────────────────────────────────────────────────────

  kill(sessionId: string, _reason = "Interrupted"): void {
    this.lifecycle.releaseSession(sessionId);
  }

  isAlive(sessionId: string): boolean {
    return this.lifecycle.getWarm(sessionId) !== undefined;
  }

  killAll(): void {
    this.lifecycle.killAll();
  }

  killIdle(): void {
    this.lifecycle.releaseIdle(() => false);
  }

  /**
   * Close the session's terminal if nobody is looking at it, and wait for Muse to
   * let go of the conversation. A warm view outlives the dashboard tab for a
   * while, and until it is gone a turn on the same session is refused.
   * A terminal someone has open is left alone.
   */
  async releaseUnviewed(sessionId: string): Promise<void> {
    if (!this.lifecycle.getWarm(sessionId) || (this.viewers.get(sessionId) ?? 0) > 0) return;
    const exited = this.exits.get(sessionId);
    logger.info(`Closing the idle Muse Code terminal for ${sessionId} ahead of a turn`);
    this.kill(sessionId, "Interrupted: closing the terminal for a turn");
    if (!exited) return;
    let timer: NodeJS.Timeout | undefined;
    const bound = new Promise<void>((resolve) => { timer = setTimeout(resolve, VIEW_EXIT_WAIT_MS); timer.unref?.(); });
    try { await Promise.race([exited, bound]); } finally { if (timer) clearTimeout(timer); }
  }

  // ── Private ───────────────────────────────────────────────────────────────

  private proc(sessionId: string): pty.IPty | undefined {
    return (this.lifecycle.getWarm(sessionId) as { _proc?: pty.IPty } | undefined)?._proc;
  }

  /** The binary and argv a terminal for this session starts with. */
  private launchFor(hundredfoldSessionId: string, opts: PtyIdleSpawnOpts): { bin: string; view: MuseViewArgs } {
    const launch = this.deps.resolveLaunch?.(hundredfoldSessionId);
    const view = buildMuseViewArgs({
      engineSessionId: opts.engineSessionId,
      model: opts.model,
      cliFlags: launch?.cliFlags,
      resolvedMcp: launch?.resolvedMcp,
    });
    if (view.skippedServers.length > 0) logger.warn(`Muse Code terminal: MCP server(s) ${view.skippedServers.join(", ")} cannot be named on the command line and are left out`);
    return { bin: resolveBin("muse", this.deps.bin?.() ?? opts.bin), view };
  }

  private spawn(hundredfoldSessionId: string, opts: PtyIdleSpawnOpts): ReturnType<typeof createPtyHandle> {
    const { bin, view } = this.launchFor(hundredfoldSessionId, opts);
    const geom = this.lastGeom.get(hundredfoldSessionId) ?? { cols: 120, rows: 40 };
    logger.info(`MusecodeInteractiveEngine spawning ${bin} ${opts.engineSessionId ? "resume" : "(new conversation)"} (geom: ${geom.cols}x${geom.rows})`);
    const env = { ...this.buildEnv(hundredfoldSessionId), ...view.env };
    const launched = sessionLaunch(bin, view.args, hundredfoldSessionId, env);
    const proc = pty.spawn(launched.bin, launched.args, {
      name: "xterm-256color",
      ...geom,
      cwd: opts.cwd || HUNDREDFOLD_HOME,
      env,
    });
    const handle = createPtyHandle(proc);
    this.streams.attach(hundredfoldSessionId, proc);
    this.opened.set(hundredfoldSessionId, opts.engineSessionId ?? "");
    this.exits.set(hundredfoldSessionId, this.watchExit(hundredfoldSessionId, proc, handle));
    return handle;
  }

  /** Release the session's entry when its current process exits by itself; resolves once the process is gone. */
  private watchExit(hundredfoldSessionId: string, proc: pty.IPty, handle: ReturnType<typeof createPtyHandle>): Promise<void> {
    return new Promise<void>((resolve) => {
      proc.onExit((event) => {
        if (this.lifecycle.getWarm(hundredfoldSessionId) === handle) {
          this.streams.onPtyExit(hundredfoldSessionId, event ?? { exitCode: 0, signal: 0 });
          this.lifecycle.releaseSession(hundredfoldSessionId);
        }
        resolve();
      });
    });
  }

  /** The turn's own child environment, so the terminal sees the credentials and company tools a turn does. */
  private buildEnv(sessionId: string): Record<string, string> {
    const env = buildEngineChildEnv(process.env, { scrubClaudeCode: true, scrubCodex: true });
    env.TERM = "xterm-256color";
    Object.assign(env, sessionIdentityEnv(sessionId), employeeSessionEnv(sessionId));
    return env;
  }
}
