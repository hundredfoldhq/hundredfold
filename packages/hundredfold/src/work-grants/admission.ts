/**
 * Which waiting request starts next, and with how many CPUs (contracts/host.md, "Admission").
 * Pure: the clock, the rows and whether each caller lives are all given.
 */

/** A waiting row not seen for this long is passed over. */
export const UNSEEN_AFTER_MS = 10_000;
/** A passed-over row keeps its place for this long, then has given up. */
export const PLACE_KEPT_MS = 10 * 60_000;
/** A row that has waited this long is next, whatever the fairness rule says. */
export const AGED_AFTER_MS = 10 * 60_000;

export interface Waiter {
  id: string;
  seq: number;
  /** Null for a person, whose every request counts as a session of its own. */
  session: string | null;
  callerAlive: boolean;
  seenAt: number;
  askedAt: number;
  asked: number;
}

export interface Holder {
  session: string | null;
  cpus: number;
}

/** The waiting requests that have a caller there, in the order they will be considered. */
export function queueOrder(waiting: readonly Waiter[], holding: readonly Holder[], now: number): Waiter[] {
  const busy = new Set(holding.map((held) => held.session).filter((session) => session !== null));
  const rank = (row: Waiter): number => {
    if (now - row.askedAt >= AGED_AFTER_MS) return 0;
    return row.session === null || !busy.has(row.session) ? 1 : 2;
  };
  return waiting
    .filter((row) => row.callerAlive && now - row.seenAt <= UNSEEN_AFTER_MS)
    .sort((a, b) => rank(a) - rank(b) || a.seq - b.seq);
}

/**
 * The one row to start now, or null. Only the first in line is considered, so nothing overtakes it;
 * it starts with what is free if that is at least half of what it asked for.
 */
export function admit(
  waiting: readonly Waiter[],
  holding: readonly Holder[],
  budget: number,
  now: number,
): { id: string; cpus: number } | null {
  const next = queueOrder(waiting, holding, now)[0];
  if (!next) return null;
  const asked = Math.max(1, Math.min(next.asked, budget));
  const free = budget - holding.reduce((sum, held) => sum + held.cpus, 0);
  if (free < Math.max(1, asked / 2)) return null;
  return { id: next.id, cpus: Math.min(asked, free) };
}
