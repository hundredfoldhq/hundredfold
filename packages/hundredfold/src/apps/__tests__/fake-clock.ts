import type { Clock } from "../timers.js";

/** A clock that moves only when told to, running what came due in order. */
export function fakeClock(start = Date.parse("2030-01-01T00:00:00Z")) {
  let now = start;
  const armed = new Set<{ at: number; run: () => void }>();
  const clock: Clock = {
    now: () => now,
    setTimeout(run, ms) {
      const entry = { at: now + ms, run };
      armed.add(entry);
      return entry;
    },
    clearTimeout(entry) {
      armed.delete(entry as { at: number; run: () => void });
    },
  };
  return Object.assign(clock, {
    advance(ms: number): void {
      const until = now + ms;
      for (;;) {
        const next = [...armed].filter((entry) => entry.at <= until).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        armed.delete(next);
        now = Math.max(now, next.at);
        next.run();
      }
      now = until;
    },
  });
}
