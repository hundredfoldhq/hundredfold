import type { Database as DatabaseType } from "better-sqlite3";
import { getUserById } from "../../accounts/users.js";
import { priceFor } from "../../shared/model-pricing.js";
import { memberIdOf } from "../../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import { ownerIsActive } from "../owner-active.js";
import { enabledOwners, costSince } from "./store.js";

/**
 * What each person's scheduler runs have cost this month (call C74): with no monthly limit it is the only thing that shows
 * the spend. The operator reads every person's; a member reads their own and nothing else of anyone's calendar (C38, C41).
 */

export interface SpendRow {
  /** `@operator` or `user:<id>`. */
  owner: string;
  /** What the operator calls them: the account's name, or "You" for `@operator`. Never read by a member of anyone else. */
  name: string;
  /** Runs that started this month. */
  runs: number;
  /** What they cost, from the runs and the turn ledger, whichever knows more (as the monthly limit counts it). */
  costUsd: number;
  /** Started runs whose cost cannot be told: the engine did not say, and the model has no price. */
  costUnknownRuns: number;
}

/** `cost` is what the run recorded or the turn ledger holds for its session, whichever is more, as the monthly limit counts it. */
interface RunRow { engine: string | null; model: string | null; cost: number; running: number }

/** Whether a run that has finished says what it cost. A running one is not yet counted either way. */
function costUnknown(run: RunRow): boolean {
  if (run.running === 1) return false;
  if (run.cost > 0) return false;
  // Engines that report each turn's cost say so even when it is zero; a priced model's zero is a real zero.
  return run.engine !== "opencode" && !(run.model && priceFor(run.model));
}

function nameOf(db: DatabaseType, owner: string): string {
  const id = memberIdOf(owner);
  return id === undefined ? "You" : getUserById(db, id)?.displayName ?? owner;
}

/** One calendar's row. */
export function spendOf(db: DatabaseType, owner: string, since: string): SpendRow {
  const runs = db.prepare(
    `SELECT engine, model, status = 'running' AS running,
            MAX(COALESCE(cost_usd, 0), COALESCE((SELECT SUM(cost) FROM engine_spend WHERE engine_spend.session_id = calendar_runs.session_id), 0)) AS cost
       FROM calendar_runs
      WHERE owner = ? AND started_at >= ? AND status NOT IN ('skipped', 'refused')`,
  ).all(owner, since) as RunRow[];
  return {
    owner, name: nameOf(db, owner), runs: runs.length, costUsd: costSince(db, owner, since),
    costUnknownRuns: runs.filter(costUnknown).length,
  };
}

/** Every person with a calendar turned on or a run this month, the operator's first. */
export function spendOfEveryone(db: DatabaseType, since: string): SpendRow[] {
  const ran = db.prepare("SELECT DISTINCT owner FROM calendar_runs WHERE started_at >= ? AND status NOT IN ('skipped', 'refused')").pluck().all(since) as string[];
  const owners = [...new Set([...enabledOwners(db), ...ran])].filter((owner) => ownerIsActive(db, owner));
  return owners.map((owner) => spendOf(db, owner, since)).sort((a, b) =>
    Number(b.owner === OPERATOR_ASSIGNEE) - Number(a.owner === OPERATOR_ASSIGNEE) || a.name.localeCompare(b.name));
}
