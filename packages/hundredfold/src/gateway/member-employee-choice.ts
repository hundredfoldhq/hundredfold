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

/** Each model once, whatever spellings of it are listed. */
function once(models: readonly string[]): string[] {
  const kept: string[] = [];
  for (const id of models) {
    if (!kept.some((have) => sameModel(have, id))) kept.push(id);
  }
  return kept;
}

/**
 * What an engine offers of the models the owners ticked. Claude is offered them as ticked: its CLI runs a concrete id whether or
 * not it lists it, and its short names move to newer models, which nobody ticked. opencode is offered those its catalogue lists.
 */
function offeredBy(engine: HeldEngine, listed: readonly string[], ticked: readonly string[]): string[] {
  if (engine !== "claude") return once(listed.filter((id) => ticked.some((one) => sameModel(id, one))));
  // The table also prices OpenAI's models, which an owner may tick and Claude does not run.
  return once(ticked.filter((id) => !id.includes("/") && !id.startsWith("gpt-")));
}

export function memberChoices(config: HundredfoldConfig, allowance: MemberAllowance | undefined): MemberChoices {
  if (!allowance?.on) return { engines: [] };
  const registry = getModelRegistry(config);
  return {
    engines: allowance.engines.filter(isHeldEngine).flatMap((engine) => {
      const entry = registry[engine];
      const models = entry ? offeredBy(engine, entry.models.map((model) => model.id), allowance.models) : [];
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
  if (!isHeldEngine(engine)) return `${engine} cannot be held to the gateway's own tools, so an agent cannot run on it`;
  if (model === undefined) return "an agent needs a model: pick one of the models your owners allowed";
  if (!mayChoose(allowance, engine, undefined)) return "that engine is not one your owners have allowed";
  if (!mayChoose(allowance, engine, model)) return "that model is not one your owners have allowed";
  const offered = memberChoices(config, allowance).engines.find((choice) => choice.engine === engine);
  const listed = engine === "claude" || offered?.models.some((ticked) => sameModel(ticked, model));
  return offered && listed ? undefined : `${engine} does not offer that model`;
}
