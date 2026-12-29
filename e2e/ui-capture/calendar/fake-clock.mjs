// Holds a process's clock at one instant, loaded with `node --import`. `CALENDAR_CHECK_AT` is that instant (ISO). The clock
// starts there and then runs on, so timers and timeouts behave; it is the same instant the browser is held at (check.mjs), so
// what the seed places "from now" and what a scene shows are of one moment, whatever the real hour is.
const at = Date.parse(process.env.CALENDAR_CHECK_AT ?? '')
if (!Number.isNaN(at)) {
  const Real = Date
  const offset = at - Real.now()
  const Pinned = class extends Real {
    /** @param {[] | [string | number | Date] | [number, number, number?, number?, number?, number?, number?]} args */
    constructor(...args) {
      if (args.length === 0) super(Real.now() + offset)
      // @ts-expect-error Date takes one value or the parts of a date; the union above is either.
      else super(...args)
    }
    /** @override */
    static now() { return Real.now() + offset }
  }
  // Called as a function, as `Date()` is for a string, it still answers: a class would throw.
  globalThis.Date = /** @type {DateConstructor} */ (/** @type {unknown} */ (new Proxy(Pinned, { apply: () => new Pinned().toString() })))
}
