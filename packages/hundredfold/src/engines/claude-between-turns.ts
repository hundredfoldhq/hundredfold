import { logger } from "../shared/logger.js";
import type { StoredCostMark } from "../shared/cost-mark.js";
import type { EngineResult, RemoteTarget } from "../shared/types.js";

/** A cost as an engine reports it, with the mark that says what it covers. */
export type MarkedCost = Pick<EngineResult, "cost" | "numTurns" | "unpricedTurns" | "costMark" | "usage"> & {
  model?: string;
  /** The Claude login the spending process was started on, in the key Limits lists it under. Absent: not known. */
  account?: string;
};

/** Where the gateway keeps what its sessions spent. */
export interface SpendLedger {
  /** What of a conversation is in the session's cost already. */
  mark(sessionId: string, conversation: string): StoredCostMark | undefined;
  /** Whether the session has a turn whose cost is yet to be recorded. */
  turnOpen(sessionId: string): boolean;
  /** Add what the session spent with no turn to count it. False when some of it has been counted since it was read. */
  record(sessionId: string, cost: MarkedCost): boolean;
}

/** One conversation of a session, and where its transcripts are. A session can leave it, and its host, with spend uncounted. */
export interface SpendSource {
  sessionId: string;
  transcriptPath: string;
  launch: Pick<RemoteTarget, "remoteHost" | "remoteUser"> & {
    model?: string;
    /** The login the process was started on, whatever the session runs on by the time its spend is counted. */
    account?: string;
  };
}

/** How long a session must have been quiet before its transcripts are read: they are read whole, and Claude Code writes
 *  the last entries a little after the hook that says it is done. */
export const BETWEEN_TURNS_QUIET_MS = 3_000;
/** How long to leave a settlement that failed before it is tried again. */
export const BETWEEN_TURNS_RETRY_MS = 60_000;

interface Pending {
  source: SpendSource;
  /** When the work not known to be recorded was first and last seen. */
  since: number;
  last: number;
  /** A turn counted everything up to `to`. It is recorded once `recorded` says so, which its caller may never do. */
  turn?: { to: number; recorded: () => boolean };
  timer?: NodeJS.Timeout;
}

const keyOf = ({ sessionId, transcriptPath }: SpendSource) => `${sessionId}\n${transcriptPath}`;

/**
 * Sees that what a session spends is recorded when no turn does it.
 *
 * Claude Code works between turns: it answers a background task that finished, a sub-agent carries on, someone types
 * in the terminal. The next turn counts that with its own cost, but there may never be one, it may be in another
 * conversation, and its result may be dropped. So every sign of work is noted here, by conversation, and once the
 * session is quiet whatever is not recorded by then is settled. That waits for an open turn, which counts it better.
 */
export class BetweenTurns {
  private pending = new Map<string, Pending>();
  private openTurns = new Map<string, number>();
  private settling = new Map<string, { sessionId: string; done: Promise<void> }>();

  constructor(private deps: {
    /** Whether the session is still at work, or a turn's cost is yet to be recorded. */
    busy: (sessionId: string) => boolean;
    /** Count what the conversation spent, from `since` when it has no mark. False when there is more to come. */
    settle: (source: SpendSource, since: number) => Promise<boolean> | boolean;
    quietMs?: number;
  }) {}

  turnStarted(sessionId: string): void {
    this.openTurns.set(sessionId, (this.openTurns.get(sessionId) ?? 0) + 1);
  }

  turnEnded(sessionId: string): void {
    const others = (this.openTurns.get(sessionId) ?? 1) - 1;
    if (others > 0) this.openTurns.set(sessionId, others);
    else this.openTurns.delete(sessionId);
    this.wake(sessionId);
  }

  /**
   * The conversation is being worked in, or has been from `since` on. Spend already pending keeps the login it was first
   * noted with: a late sign of it, after the session moved to another login, says nothing about who spent it.
   */
  note(source: SpendSource, since = Date.now()): void {
    const key = keyOf(source);
    const pending = this.pending.get(key);
    const account = pending?.source.launch.account;
    const noted = account !== undefined && account !== source.launch.account ? { ...source, launch: { ...source.launch, account } } : source;
    this.pending.set(key, { ...pending, source: noted, since: Math.min(since, pending?.since ?? since), last: Date.now() });
    this.arm(key);
  }

  /** Since when the conversation has work that may not be recorded. */
  since(source: SpendSource): number | undefined {
    return this.pending.get(keyOf(source))?.since;
  }

  /** A turn that began at `since` has counted everything up to `turn.to`. */
  countedByTurn(source: SpendSource, since: number, turn: { to: number; recorded: () => boolean }): void {
    const key = keyOf(source);
    const pending = this.pending.get(key);
    this.pending.set(key, { ...pending, source, since: Math.min(since, pending?.since ?? since), last: pending?.last ?? since, turn });
    this.arm(key);
  }

  /** Resolves once no settlement is under way for the session, so its marks are current. */
  async settled(sessionId: string): Promise<void> {
    await Promise.all([...this.settling.values()].filter((work) => work.sessionId === sessionId).map(({ done }) => done));
  }

  /** Settle what the session has pending once it is quiet. */
  wake(sessionId: string): void {
    for (const [key, { source }] of this.pending) if (source.sessionId === sessionId) this.arm(key);
  }

  /** Settle everything now, for a shutdown. A turn still to be recorded loses nothing by it: its cost is then refused. */
  settleAllNow(): void {
    for (const key of [...this.pending.keys()]) if (!this.settling.has(key)) this.settleNow(key);
  }

  private settleNow(key: string): void {
    const pending = this.pending.get(key);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(key);
    const { source, turn } = pending;
    try {
      const recorded = turn?.recorded() === true;
      if (recorded && pending.last < turn!.to) return;
      const work = this.deps.settle(source, recorded ? turn!.to : pending.since);
      if (typeof work === "boolean") return this.keep(key, pending, work);
      const done = work.then((all) => this.keep(key, pending, all)).catch((err) => this.failed(key, pending, err)).finally(() => this.settling.delete(key));
      this.settling.set(key, { sessionId: source.sessionId, done });
    } catch (err) {
      this.failed(key, pending, err);
    }
  }

  /** What is still to come waits for the conversation's next sign of work, or for its process to end: there is nothing to
   *  read before either. */
  private keep(key: string, pending: Pending, all: boolean): void {
    if (all) return;
    const newer = this.pending.get(key);
    if (newer) newer.since = Math.min(newer.since, pending.since);
    else this.pending.set(key, { ...pending, timer: undefined });
  }

  private failed(key: string, pending: Pending, err: unknown): void {
    logger.warn(`Could not count what ${pending.source.sessionId} spent between turns: ${err instanceof Error ? err.message : String(err)}. It is tried again.`);
    this.keep(key, pending, false);
    this.arm(key, BETWEEN_TURNS_RETRY_MS);
  }

  private arm(key: string, delayMs = this.deps.quietMs ?? BETWEEN_TURNS_QUIET_MS): void {
    const pending = this.pending.get(key);
    if (!pending) return;
    clearTimeout(pending.timer);
    const { sessionId } = pending.source;
    pending.timer = setTimeout(() => {
      if (this.openTurns.has(sessionId) || this.settling.has(key) || this.deps.busy(sessionId)) this.arm(key);
      else this.settleNow(key);
    }, delayMs);
    pending.timer.unref?.();
  }
}
