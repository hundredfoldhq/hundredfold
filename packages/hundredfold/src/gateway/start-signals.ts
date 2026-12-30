import { logStartFailure } from "../shared/logger.js";

const STOP_SIGNALS = ["SIGTERM", "SIGINT"] as const;

/**
 * Until the gateway has its own handlers, a signal ends it with nothing said. Record which,
 * then let it end the process as it would have. Node runs a handler only between tasks, so
 * a signal that arrives during a long synchronous step takes effect when that step is done.
 * Returns what takes these handlers away.
 */
export function recordStartSignals(): () => void {
  const onSignal = (signal: NodeJS.Signals): void => {
    logStartFailure(`The gateway was stopped by ${signal} while it was starting`);
    remove();
    process.kill(process.pid, signal);
  };
  const remove = (): void => {
    for (const signal of STOP_SIGNALS) process.removeListener(signal, onSignal);
  };
  for (const signal of STOP_SIGNALS) process.on(signal, onSignal);
  return remove;
}
