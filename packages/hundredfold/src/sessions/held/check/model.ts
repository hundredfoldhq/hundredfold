import type { Database as DatabaseType } from "better-sqlite3";
import { memberChoices } from "../../../gateway/member-employee-choice.js";
import { effortLevelsForModel } from "../../../shared/models.js";
import type { HundredfoldConfig } from "../../../shared/types.js";
import { readAllowance } from "../member-allowance.js";

/**
 * What the check's chats run on: a model the owners have ticked for members on that engine (the first one a member who is allowed offers on
 * it), since that is what the members' employees will run on, and at effort `low` where the model lists it (else at the engine's default effort), since the words are the point and not the
 * thinking. With none ticked the engine's own default, and its default effort, as any chat of the gateway's.
 */
export function modelForCheck(db: DatabaseType, config: HundredfoldConfig, engine: string): { model?: string; effort?: string } {
  const people = db.prepare("SELECT person FROM member_employee_allowance WHERE turned_off_at IS NULL ORDER BY person").pluck().all() as string[];
  for (const person of people) {
    const model = memberChoices(config, readAllowance(db, person)).engines.find((choice) => choice.engine === engine)?.models[0];
    if (!model) continue;
    const effort = effortLevelsForModel(config, engine, model).includes("low") ? "low" : undefined;
    return { model, ...(effort ? { effort } : {}) };
  }
  return {};
}
