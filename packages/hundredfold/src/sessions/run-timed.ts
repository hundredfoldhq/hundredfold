import type { Engine, EngineResult, EngineRunOpts } from "../shared/types.js";

/**
 * `engine.run()`, with how long it took put on its result as `runMs`: the figure the usage ledger keeps as the turn's
 * engine time. Only the call is timed, so a turn's wait in a queue, or for a usage limit to lift, is not in it. A run
 * that throws has no result to carry it, and spent no tokens either.
 */
export async function runTimed(engine: Pick<Engine, "run">, opts: EngineRunOpts): Promise<EngineResult> {
  const startedAt = Date.now();
  const result = await engine.run(opts);
  result.runMs = Math.max(0, Date.now() - startedAt);
  return result;
}

/** `engine`, whose `run()` is timed by {@link runTimed}. A call site keeps reading `engine.run({...})`. */
export function timedEngine(engine: Pick<Engine, "run">): Pick<Engine, "run"> {
  return { run: (opts) => runTimed(engine, opts) };
}
