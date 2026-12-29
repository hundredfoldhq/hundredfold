/**
 * One run of `/limit-reset` at a time in this process, whichever reset it is for: each reads the usage, may open the
 * command, and waits for its proof before the next one reads.
 */
let tail: Promise<unknown> = Promise.resolve();

export function oneResetRun<T>(run: () => Promise<T>): Promise<T> {
  const next = tail.then(run);
  tail = next.catch(() => undefined);
  return next;
}
