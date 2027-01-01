/**
 * What recording one transaction, or taking one change back, may take. It is counted in steps of work and not in time,
 * so that the same change gives the same answer on every machine, and spent inside the loops that grow faster than a
 * change does, so that one past it is given up early, with little made of it.
 */

/** A step of work is about what one item of an update takes to record. */
export class OutOfWork extends Error {}

let left = Infinity
let used = 0

/** Outside `within` there is nothing to run out of. */
export function spend(steps = 1): void {
  used += steps
  if ((left -= steps) < 0) throw new OutOfWork()
}

/** `work`, with no more than `allowed` steps, and no more than is left of what it is itself part of. */
export function within<T>(allowed: number, work: () => T): T {
  const outer = left
  const before = used
  left = Math.min(outer, allowed)
  try {
    return work()
  } finally {
    left = outer - (used - before)
  }
}

/** Steps spent so far, ever: for measuring. */
export const spent = (): number => used
