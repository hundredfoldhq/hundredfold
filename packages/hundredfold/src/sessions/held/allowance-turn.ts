import { initDb } from "../../shared/db.js";
import { loadConfig } from "../../shared/config.js";
import type { EngineResult } from "../../shared/types.js";
import { checkMemberTurn, tellOwnersOnce, type TurnRefusal } from "./allowance-check.js";
import { monthOfPerson } from "./allowance-month.js";
import type { HeldRecord } from "./held-sessions.js";
import { HOLD_CHECK_PERSON } from "./held-sessions.js";
import { takeTurnSlot } from "./turn-slots.js";

/**
 * A held turn, within what the owners have allowed its member (call C96): the check before it starts, and at most two at once.
 *
 * The check is made twice for a turn that had to wait for a slot, because the month's cost moves while it waits: the turn that
 * waited behind two others finds the limit reached by them and is refused, not run. A turn that is running finishes whatever
 * the limit does, and the check is never made again for it.
 */

export interface AllowedTurn {
  sessionId: string;
  hold: Pick<HeldRecord, "person" | "toolset">;
  engine: string;
  model: string | undefined;
}

const refused = (error: string): EngineResult => ({ sessionId: "", result: "", error });

/** Says why a turn did not start, and tells the owners of it once in the month where it is theirs to act on. */
function refusal(turn: AllowedTurn, why: TurnRefusal): EngineResult {
  const db = initDb();
  tellOwnersOnce(db, turn.hold.person, why, monthOfPerson(db, loadConfig(), turn.hold.person, Date.now()).since);
  return refused(why.message);
}

export async function runWithinAllowance(
  turn: AllowedTurn,
  run: () => Promise<EngineResult>,
  /** Why the chat may not run any more after a wait, or undefined: it was deleted, or stopped, while the turn waited. */
  cannotRunAfterWaiting: () => string | undefined,
): Promise<EngineResult> {
  const { person } = turn.hold;
  // The engine check's own chats are nobody's: no allowance, and no say in a member's two turns.
  if (person === HOLD_CHECK_PERSON) return await run();
  const ask = () => checkMemberTurn(initDb(), loadConfig(), { person, toolset: turn.hold.toolset, engine: turn.engine, model: turn.model });
  const first = ask();
  if (!first.ok) return refusal(turn, first);
  const slot = await takeTurnSlot(person);
  try {
    if (slot.waited) {
      const gone = cannotRunAfterWaiting();
      if (gone) return refused(gone);
      const second = ask();
      if (!second.ok) return refusal(turn, second);
    }
    return await run();
  } finally {
    slot.release();
  }
}
