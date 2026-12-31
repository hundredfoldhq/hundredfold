/**
 * Runs `work` with a limit on how often it may look something up. Every walk of a tree looks things up in a map, the
 * document's own included, so one that goes round for ever fails here at once instead of hanging the tests.
 */
export function within<T>(steps: number, work: () => T): T {
  const get = Map.prototype.get
  let left = steps
  Map.prototype.get = function (this: Map<unknown, unknown>, key: unknown) {
    if (--left < 0) throw new Error(`a walk did not end within ${steps} steps`)
    return get.call(this, key)
  }
  try {
    return work()
  } finally {
    Map.prototype.get = get
  }
}
