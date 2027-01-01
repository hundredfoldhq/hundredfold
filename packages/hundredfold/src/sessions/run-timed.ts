import type { Engine, EngineResult, EngineRunOpts } from "../shared/types.js";
import { runAccountOf } from "./run-account.js";
import { runIfHeld } from "./held/central.js";
import { hidingToneTags, withoutToneTags } from "../shared/tone-tags.js";

/** An engine to call, with its name when it has one: the name is what the login the run is on is worked out from. */
type TimedEngine = Pick<Engine, "run"> & Partial<Pick<Engine, "name">>;

/**
 * `engine.run()`, with how long it took put on its result as `runMs`: the figure the usage ledger keeps as the turn's
 * engine time. Only the call is timed, so a turn's wait in a queue, or for a usage limit to lift, is not in it. A run
 * that throws has no result to carry it, and spent no tokens either.
 *
 * It puts the login the run is on there too (`login`), worked out from the options the engine is called with: what the
 * usage ledger keeps as the turn's account. It is read here, not from the session when the turn is recorded, because a
 * usage limit moves a session to another login in between.
 *
 * The tags a spoken reply carries for the speech provider come off here as well, before anything stores or shows it.
 */
export async function runTimed(engine: TimedEngine, opts: EngineRunOpts): Promise<EngineResult> {
  const login = engine.name ? runAccountOf(engine.name, opts) : undefined;
  const startedAt = Date.now();
  // A held session's turn is held to the gateway's own tools however it is reached (sessions/held/central.ts).
  const shown = hidingToneTags(opts);
  const run = async (): Promise<EngineResult> => (await runIfHeld(engine.name, shown.opts, (held) => engine.run(held))) ?? (await engine.run(shown.opts));
  const result = await run().finally(shown.finish);
  if (result.result) result.result = withoutToneTags(result.result);
  result.runMs = Math.max(0, Date.now() - startedAt);
  if (login) result.login = login;
  return result;
}

/** `engine`, whose `run()` is timed by {@link runTimed}. A call site keeps reading `engine.run({...})`. */
export function timedEngine(engine: TimedEngine): Pick<Engine, "run"> {
  return { run: (opts) => runTimed(engine, opts) };
}
