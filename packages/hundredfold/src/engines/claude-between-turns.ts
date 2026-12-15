import { logger } from "../shared/logger.js";
import type { CostMark } from "../shared/cost-mark.js";
import type { EngineResult } from "../shared/types.js";

/** A cost as an engine reports it, with the mark that says what it covers. */
export type MarkedCost = Pick<EngineResult, "cost" | "numTurns" | "unpricedTurns" | "costMark"> & { model?: string };

/** Where the gateway keeps what its sessions spent. */
export interface SpendLedger {
  /** What of the session's conversation is in its cost already. */
  mark(sessionId: string): CostMark | undefined;
  /** Whether the session has a turn whose cost is yet to be recorded. */
  turnOpen(sessionId: string): boolean;
  /** Add what the session spent with no turn to count it. */
  record(sessionId: string, cost: MarkedCost): void;
}

/** How long a session must have been quiet before its transcripts are read: they are read whole, and Claude Code writes
 *  the last entries a little after the hook that says it is done. */
export const BETWEEN_TURNS_QUIET_MS = 3_000;

interface Pending {
  /** When the work nobody has counted was first and last seen. */
  since: number;
  last: number;
  timer?: NodeJS.Timeout;
}

/**
 * Sees that what a session spends with no turn running is counted.
 *
 * Claude Code works between turns: it answers a background task that finished, a sub-agent carries on, someone types
 * in the terminal. The next turn counts that with its own cost, but there may never be one. So every sign of such
 * work is noted here, and once the session is quiet its spend is settled. Nothing is settled while a turn is open:
 * the turn counts it, and two readers of one mark would each count the same requests.
 */
export class BetweenTurns {
  private pending = new Map<string, Pending>();
  private openTurns = new Map<string, number>();
  private settling = new Map<string, Promise<void>>();

  constructor(private deps: {
    /** Whether the session is still at work, or a turn's cost is yet to be recorded. */
    busy: (sessionId: string) => boolean;
    /** Count what the session spent, from `since` when it has no mark. False when a request is still to be answered. */
    settle: (sessionId: string, since: number) => Promise<boolean> | boolean;
    quietMs?: number;
  }) {}

  turnStarted(sessionId: string): void {
    this.openTurns.set(sessionId, (this.openTurns.get(sessionId) ?? 0) + 1);
  }

  /** `stillWorking`: the turn left work running behind it. */
  turnEnded(sessionId: string, stillWorking: boolean): void {
    const others = (this.openTurns.get(sessionId) ?? 1) - 1;
    if (others > 0) this.openTurns.set(sessionId, others);
    else this.openTurns.delete(sessionId);
    if (stillWorking) this.note(sessionId);
    else this.arm(sessionId);
  }

  /** The session is at work, or has been from `since` on, and no turn is known to count it. */
  note(sessionId: string, since = Date.now()): void {
    const pending = this.pending.get(sessionId);
    this.pending.set(sessionId, { since: Math.min(since, pending?.since ?? since), last: Date.now(), timer: pending?.timer });
    this.arm(sessionId);
  }

  /** A turn has counted everything up to `at`. */
  counted(sessionId: string, at: number): void {
    const pending = this.pending.get(sessionId);
    if (!pending) return;
    if (pending.last > at) pending.since = Math.max(pending.since, at);
    else this.forget(sessionId);
  }

  /** Resolves once no settlement is under way for the session, so its mark is current. */
  async settled(sessionId: string): Promise<void> {
    await this.settling.get(sessionId);
  }

  /** Settle now what is pending for a session with no turn open, whether or not it is quiet. */
  settleNow(sessionId: string): void {
    const pending = this.pending.get(sessionId);
    if (!pending || this.openTurns.has(sessionId) || this.settling.has(sessionId)) return;
    this.forget(sessionId);
    try {
      const work = this.deps.settle(sessionId, pending.since);
      if (typeof work === "boolean") return this.keep(sessionId, pending, work);
      this.settling.set(sessionId, work
        .then((all) => this.keep(sessionId, pending, all))
        .catch((err) => this.failed(sessionId, err))
        .finally(() => this.settling.delete(sessionId)));
    } catch (err) {
      this.failed(sessionId, err);
    }
  }

  settleAllNow(): void {
    for (const sessionId of [...this.pending.keys()]) this.settleNow(sessionId);
  }

  /** What is still to be answered waits for the session's next sign of work, or for its process to end: there is nothing to
   *  read before either. */
  private keep(sessionId: string, { since, last }: Pending, all: boolean): void {
    if (!all && !this.pending.has(sessionId)) this.pending.set(sessionId, { since, last });
  }

  private failed(sessionId: string, err: unknown): void {
    logger.warn(`Could not count what ${sessionId} spent between turns: ${err instanceof Error ? err.message : String(err)}. Its next turn counts it.`);
  }

  private forget(sessionId: string): void {
    clearTimeout(this.pending.get(sessionId)?.timer);
    this.pending.delete(sessionId);
  }

  /** Settle what is pending for the session once it is quiet. */
  arm(sessionId: string): void {
    const pending = this.pending.get(sessionId);
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.timer = setTimeout(() => {
      if (this.openTurns.has(sessionId) || this.settling.has(sessionId) || this.deps.busy(sessionId)) this.arm(sessionId);
      else this.settleNow(sessionId);
    }, this.deps.quietMs ?? BETWEEN_TURNS_QUIET_MS);
    pending.timer.unref?.();
  }
}
