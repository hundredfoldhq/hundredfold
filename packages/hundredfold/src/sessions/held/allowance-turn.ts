import { initDb } from "../../shared/db.js";
import { loadConfig } from "../../shared/config.js";
import { priceFor } from "../../shared/model-pricing.js";
import { opencodeModelCost } from "../../shared/opencode-catalogue.js";
import type { EngineResult, EngineRunOpts, HundredfoldConfig, Session } from "../../shared/types.js";
import { stopCountOf } from "../stopped-marker.js";
import { checkMemberTurn, judgedByTicks, recordUnknownTurn, tellOwnersOnce, type TurnRefusal } from "./allowance-check.js";
import { monthOfPerson } from "./allowance-month.js";
import { getHold, HOLD_CHECK_PERSON } from "./held-sessions.js";
import { grantedModel, readAllowance } from "./member-allowance.js";
import { takeTurnSlot } from "./turn-slots.js";

/**
 * A held turn, within what the owners have allowed its member (call C96): the check before it starts, and at most two at once.
 *
 * The check is made twice for a turn that had to wait for a slot, because the month's cost moves while it waits: the turn that
 * waited behind two others finds the limit reached by them and is refused, not run. A turn that is running finishes whatever
 * the limit does, and the check is never made again for it.
 */

export interface AllowedTurn {
  session: Pick<Session, "id" | "engine" | "model" | "employee">;
  opts: Pick<EngineRunOpts, "model">;
}

const STOPPED = "held: this chat was stopped";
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
export function modelOfTurn(config: HundredfoldConfig, session: Pick<AllowedTurn["session"], "engine" | "model">, opts: AllowedTurn["opts"]): string | undefined {
  const configured = (config.engines as unknown as Record<string, { model?: string } | undefined>)[session.engine]?.model;
  return opts.model ?? session.model ?? configured ?? undefined;
}

/**
 * The model to hand the engine in place of the one the turn would run, when the owners' grant pins it (`grantedModel`): a
 * Claude alias becomes the ticked model it stands for. Only where the ticks judge the turn (`judgedByTicks`): a scheduler run
 * with no agent runs on what the operator set. Judged by the same allowance read as the check that follows.
 */
export function pinnedModel(config: HundredfoldConfig, session: AllowedTurn["session"], opts: AllowedTurn["opts"]): { model?: string } {
  const hold = getHold(session.id);
  const model = modelOfTurn(config, session, opts);
  if (session.engine !== "claude" || !hold || model === undefined || !judgedByTicks(hold.toolset, session.employee != null)) return {};
  const ticked = readAllowance(initDb(), hold.person)?.models;
  const granted = ticked && grantedModel(ticked, model);
  return granted && granted !== model ? { model: granted } : {};
}

/**
 * A turn the engine said it could not cost holds the member's next ones, as one that reported tokens with no figure does. So does an
 * opencode turn that produced something on a model priced above 0 and reported no tokens and no cost: that is a turn nobody could cost.
 */
function noteIfCostUnknown(person: string, result: EngineResult, engine: string, model: string | undefined): void {
  if ((result.unpricedTurns ?? 0) > 0 || producedWithoutUsageOnPricedModel(result, engine, model)) recordUnknownTurn(initDb(), person);
}

/** Whether an opencode turn produced output on a model whose listed price is above 0 and reported no usage at all. */
function producedWithoutUsageOnPricedModel(result: EngineResult, engine: string, model: string | undefined): boolean {
  if (engine !== "opencode" || !result.producedWithoutUsage || !model) return false;
  const price = priceFor(model) ?? opencodeModelCost(model);
  return price !== undefined && (price.input > 0 || price.output > 0);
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
  const ask = () => checkMemberTurn(initDb(), loadConfig(), { person, toolset, engine: session.engine, model, withEmployee: toolset === "calendar-run" && session.employee != null });
  const first = ask();
  if (!first.ok) return refusal(person, first);
  // A stop that comes while the turn waits for a place ends it, even if something is sent to the chat straight after.
  const stopsBefore = stopCountOf(session.id);
  const slot = await takeTurnSlot(person);
  try {
    if (slot.waited) {
      const gone = stopCountOf(session.id) !== stopsBefore ? STOPPED : cannotRunAfterWaiting();
      if (gone) return refused(gone);
      const second = ask();
      if (!second.ok) return refusal(person, second);
    }
    const result = await run();
    noteIfCostUnknown(person, result, session.engine, model);
    return result;
  } finally {
    slot.release();
  }
}
