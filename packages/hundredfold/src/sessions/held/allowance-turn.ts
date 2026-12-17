import { initDb } from "../../shared/db.js";
import { loadConfig } from "../../shared/config.js";
import type { EngineResult, EngineRunOpts, HundredfoldConfig, Session } from "../../shared/types.js";
import { checkMemberTurn, tellOwnersOnce, type TurnRefusal } from "./allowance-check.js";
import { monthOfPerson } from "./allowance-month.js";
import { getHold, HOLD_CHECK_PERSON } from "./held-sessions.js";
import { takeTurnSlot } from "./turn-slots.js";

/**
 * A held turn, within what the owners have allowed its member (call C96): the check before it starts, and at most two at once.
 *
 * The check is made twice for a turn that had to wait for a slot, because the month's cost moves while it waits: the turn that
 * waited behind two others finds the limit reached by them and is refused, not run. A turn that is running finishes whatever
 * the limit does, and the check is never made again for it.
 */

export interface AllowedTurn {
  session: Pick<Session, "id" | "engine" | "model">;
  opts: Pick<EngineRunOpts, "model">;
}

const refused = (error: string): EngineResult => ({ sessionId: "", result: "", error });

/** Says why a turn did not start, and tells the owners of it once in the month where it is theirs to act on. */
function refusal(person: string, why: TurnRefusal): EngineResult {
  const db = initDb();
  tellOwnersOnce(db, person, why, monthOfPerson(db, loadConfig(), person, Date.now()).since);
  return refused(why.message);
}

/**
 * The model the turn runs on, as the turn runner works it out: the one the turn names, else the session's own, else the one the
 * engine is configured with. Undefined when none is named, and the engine then runs on its own default, which no owner ticked.
 */
function modelOfTurn(config: HundredfoldConfig, session: AllowedTurn["session"], opts: AllowedTurn["opts"]): string | undefined {
  const configured = (config.engines as unknown as Record<string, { model?: string } | undefined>)[session.engine]?.model;
  return opts.model ?? session.model ?? configured ?? undefined;
}

export async function runWithinAllowance(
  { session, opts }: AllowedTurn,
  run: () => Promise<EngineResult>,
  /** Why the chat may not run any more after a wait, or undefined: it was deleted, or stopped, while the turn waited. */
  cannotRunAfterWaiting: () => string | undefined,
): Promise<EngineResult> {
  const hold = getHold(session.id);
  if (!hold) return refused("held: the hold could not be confirmed");
  // The engine check's own chats are nobody's: no allowance, and no say in a member's two turns.
  if (hold.person === HOLD_CHECK_PERSON) return await run();
  const { person, toolset } = hold;
  const config = loadConfig();
  const model = modelOfTurn(config, session, opts);
  const ask = () => checkMemberTurn(initDb(), loadConfig(), { person, toolset, engine: session.engine, model });
  const first = ask();
  if (!first.ok) return refusal(person, first);
  const slot = await takeTurnSlot(person);
  try {
    if (slot.waited) {
      const gone = cannotRunAfterWaiting();
      if (gone) return refused(gone);
      const second = ask();
      if (!second.ok) return refusal(person, second);
    }
    return await run();
  } finally {
    slot.release();
  }
}
