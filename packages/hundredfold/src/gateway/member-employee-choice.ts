import type { Database as DatabaseType } from "better-sqlite3";
import { personIsActiveMember } from "../calendar/privacy/personal-employees.js";
import { isHeldEngine, type HeldEngine } from "../sessions/held/flags.js";
import { mayChoose, readAllowance, sameModel, type MemberAllowance } from "../sessions/held/member-allowance.js";
import { getModelRegistry } from "../shared/models.js";
import type { HundredfoldConfig } from "../shared/types.js";

/**
 * What a board member may make their own employee of (call C96): the engines their owners ticked that can be held, and the ticked models each
 * offers. It imports nothing of the write that uses it, so the write can judge a choice itself (`personal-employee-make.ts`).
 */

/** What they may pick from: the engines their owners ticked that can be held, and for each the ticked models it offers. No prices, no accounts. */
export interface MemberChoices {
  engines: Array<{ engine: HeldEngine; models: string[] }>;
}

/**
 * The engine's own ids for the models the owners ticked. An owner ticks from the price table (`claude-sonnet-5-5`), and the engine names the same model
 * its own way (`sonnet`), which is the only spelling an employee can be saved with, so that is what is offered: each one once, whatever spellings the
 * engine lists it under.
 */
function ticked(offered: readonly string[], allowed: readonly string[]): string[] {
  const kept: string[] = [];
  for (const id of offered) {
    if (allowed.some((one) => sameModel(id, one)) && !kept.some((have) => sameModel(have, id))) kept.push(id);
  }
  return kept;
}

export function memberChoices(config: HundredfoldConfig, allowance: MemberAllowance | undefined): MemberChoices {
  if (!allowance?.on) return { engines: [] };
  const registry = getModelRegistry(config);
  return {
    engines: allowance.engines.filter(isHeldEngine).flatMap((engine) => {
      const models = ticked(registry[engine]?.models.map((model) => model.id) ?? [], allowance.models);
      return models.length > 0 ? [{ engine, models }] : [];
    }),
  };
}

/**
 * Why this engine and model, as the employee will have them together, are not one this member may choose, or undefined. Judged inside
 * the write that makes or changes the employee, so no route can skip it: both must be ticked by the owners while they are on, the
 * engine one that can be held, and the model one that engine offers.
 */
export function memberChoiceRefusal(db: DatabaseType, config: HundredfoldConfig, person: string, engine: string, model: string | undefined): string | undefined {
  const allowance = readAllowance(db, person);
  if (!personIsActiveMember(db, person)) return "this person is not an active board member";
  if (!isHeldEngine(engine)) return `${engine} cannot be held to the gateway's own tools, so an employee cannot run on it`;
  if (model === undefined) return "an employee needs a model: pick one of the models your owners allowed";
  if (!mayChoose(allowance, engine, undefined)) return "that engine is not one your owners have allowed";
  if (!mayChoose(allowance, engine, model)) return "that model is not one your owners have allowed";
  const offered = memberChoices(config, allowance).engines.find((choice) => choice.engine === engine)?.models ?? [];
  return offered.some((ticked) => sameModel(ticked, model)) ? undefined : `${engine} does not offer that model`;
}
