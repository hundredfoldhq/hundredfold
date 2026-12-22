// The company's clock: how far it is from the real one, and the move itself, for a process (preload.mjs) and for a page
// (browser.mjs) alike. The clock runs on from there.
import fs from 'node:fs'

/** Replaces Date in `scope` with one that is `offset` milliseconds on. Self-contained: a page runs its source text. */
export function moveClock(offset) {
  const Real = Date
  const Moved = class extends Real {
    /** @param {any[]} args */
    constructor(...args) {
      if (args.length === 0) super(Real.now() + offset)
      // @ts-expect-error Date takes one value or the parts of a date; a rest argument is either.
      else super(...args)
    }
    /** @override */
    static now() { return Real.now() + offset }
  }
  // Called as a function, as `Date()` is for a string, it still answers: a class would throw.
  globalThis.Date = /** @type {DateConstructor} */ (/** @type {unknown} */ (new Proxy(Moved, { apply: () => new Moved().toString() })))
}

export const offsetIn = (file) => Number(fs.readFileSync(file, 'utf8')) || 0
