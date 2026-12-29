import type { Database as DatabaseType } from "better-sqlite3";
import { getUserById } from "../../accounts/users.js";
import { isKnownFreeModel } from "../../shared/known-free-model.js";
import { priceFor } from "../../shared/model-pricing.js";
import { memberIdOf } from "../../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import { calendarPersonOf } from "../own-employee.js";
import { ownerIsActive } from "../owner-active.js";
import { personalSlots } from "../privacy/personal-employees.js";
import { enabledOwners, costSince } from "./store.js";

/**
 * What each person has cost this month (calls C74 and C87): their scheduler runs and their own employees' chats, a run counted
 * once. With no monthly limit it is the only thing that shows the spend. The operator reads every person's; a member reads their
 * own and nothing else of anyone's (C38, C41). A monthly limit still stops runs only, on what runs cost (`costSince`), never on this.
 */

export interface SpendRow {
  /** The person: `@operator` or `user:<id>`. */
  owner: string;
  /** What the operator calls them: the account's name, or "You" for `@operator`. Never read by a member of anyone else. */
  name: string;
  /** Runs that started this month. */
  runs: number;
  /** The month's figure: what their runs cost and what their own employees' chats cost. */
  costUsd: number;
  /** Of it, what their runs cost, from the runs and the turn ledger, whichever knows more (as the monthly limit counts it). */
  runsCostUsd: number;
  /** Of it, what their own employees' chats cost this month, whenever each chat was begun. A run's own session is not counted twice. */
  chatsCostUsd: number;
  /** Their own employees' chats that had a turn this month. */
  chats: number;
  /** Started runs whose cost cannot be told: the engine did not say, and the model has no price. */
  costUnknownRuns: number;
}

/** `cost` is what the run recorded or the turn ledger holds for its session, whichever is more, as the monthly limit counts it. */
interface RunRow { engine: string | null; model: string | null; cost: number; running: number; tokensWithoutCost: number }

/** Whether a run that has finished says what it cost. A running one is not yet counted either way. */
function costUnknown(run: RunRow): boolean {
  if (run.running === 1) return false;
  if (run.cost > 0) return false;
  // opencode leaves a turn's cost out when it is 0, so its silence is no answer: a turn that reached a model, reported tokens and
  // left no cost is unknown, unless the model is known to be free. A turn recorded now says so with a cost of 0; one recorded before
  // that was done has none, so a free model is told here too.
  if (run.engine === "opencode") return run.tokensWithoutCost === 1 && !isKnownFreeModel(run.model ?? undefined);
  // Other engines report each turn's cost even when it is zero; a priced model's zero is a real zero.
  return !(run.model && priceFor(run.model));
}

function nameOf(db: DatabaseType, person: string): string {
  const id = memberIdOf(person);
  return id === undefined ? "You" : getUserById(db, id)?.displayName ?? person;
}

/**
 * The calendars whose runs are this person's: every calendar that maps to them by the rule that made their row (`calendarPersonOf`),
 * their own among them. For the operator that is the `@operator` calendar and the chosen account's own-name one, and until the
 * operator is confirmed every owner's own-name calendar too, which is why a figure cannot be asked of two slots by guess.
 */
function calendarsOf(db: DatabaseType, person: string): string[] {
  const known = db.prepare("SELECT owner FROM calendar_owners UNION SELECT owner FROM calendar_runs").pluck().all() as string[];
  return [...new Set([person, ...known])].filter((owner) => calendarPersonOf(db, owner) === person);
}

/** Every slot the person's chats were begun under: the slots they hold, and every name that maps to them as their row does. */
function chatPeopleOf(db: DatabaseType, person: string): string[] {
  const begun = db.prepare("SELECT DISTINCT person FROM personal_employee_sessions").pluck().all() as string[];
  return [...new Set([...personalSlots(db, person), ...begun.filter((name) => calendarPersonOf(db, name) === person)])];
}

const RUNS_OF_SQL = `SELECT engine, model, status = 'running' AS running,
        MAX(COALESCE(cost_usd, 0), COALESCE((SELECT SUM(cost) FROM engine_spend WHERE engine_spend.session_id = calendar_runs.session_id), 0)) AS cost,
        EXISTS (SELECT 1 FROM turn_usage WHERE turn_usage.session_id = calendar_runs.session_id
                GROUP BY turn_id HAVING COUNT(cost) = 0 AND SUM(turns) > 0 AND COUNT(input_tokens) > 0) AS tokensWithoutCost
   FROM calendar_runs
  WHERE owner IN (SELECT value FROM json_each(?)) AND started_at >= ? AND status NOT IN ('skipped', 'refused')`;

/** The sessions that began as one of the person's own employees', less a scheduler run's own, whose cost is in the runs' figure. */
const THEIR_CHATS_SQL = `session_id IN (SELECT session_id FROM personal_employee_sessions WHERE person IN (SELECT value FROM json_each(?)))
  AND session_id NOT IN (SELECT session_id FROM calendar_runs WHERE session_id IS NOT NULL)`;

/**
 * What their own employees' chats cost since `since`: every turn of a session that began as one of their employees', whoever the
 * employee is now, less the sessions that are a scheduler run's, which are in the runs' figure. A turn counts in the month it ran.
 */
function chatsOf(db: DatabaseType, person: string, since: string): { costUsd: number; chats: number } {
  // Under any slot the person holds now: a chat begun under the account's own name is the operator's once the account is chosen, and the other way round.
  return db.prepare(
    `SELECT COALESCE(SUM(cost), 0) AS costUsd, COUNT(DISTINCT session_id) AS chats FROM turn_usage WHERE at_ms >= ? AND ${THEIR_CHATS_SQL}`,
  ).get(Date.parse(since), JSON.stringify(chatPeopleOf(db, person))) as { costUsd: number; chats: number };
}

/**
 * Turns of their own employees' chats since `since` that no figure was recorded for: the engine said none and the model has no
 * price. Such a turn is not free, it is not known, and `costUsd` above leaves it out. One turn is one `turn_id`, which has a row
 * for each model that answered: it is unknown only when none of its rows has a cost.
 *
 * Only a turn that reached a model counts, which is one that reported tokens. A turn that failed before anything ran (the
 * allowance refused it, the hold could not be confirmed, the engine did not start) is settled with no cost like any other, and is
 * not an unknown cost: nothing was spent that was not counted.
 */
export function chatTurnsWithoutCost(db: DatabaseType, person: string, since: string): number {
  // With the models that answered: a turn on a model known to be free, recorded before such turns were written with a cost of 0, is not unknown.
  const turns = db.prepare(
    `SELECT GROUP_CONCAT(COALESCE(model, ''), char(31)) AS models FROM turn_usage WHERE at_ms >= ? AND ${THEIR_CHATS_SQL}
       GROUP BY turn_id HAVING COUNT(cost) = 0 AND SUM(turns) > 0 AND COUNT(input_tokens) > 0`,
  ).all(Date.parse(since), JSON.stringify(chatPeopleOf(db, person))) as Array<{ models: string }>;
  return turns.filter((turn) => !turn.models.split("\u001f").every((model) => isKnownFreeModel(model))).length;
}

/** Runs of the person's that started since `since` and whose cost cannot be told. */
export function runsWithoutCost(db: DatabaseType, person: string, since: string): number {
  return (db.prepare(RUNS_OF_SQL).all(JSON.stringify(calendarsOf(db, person)), since) as RunRow[]).filter(costUnknown).length;
}

/** One person's row: the one function that says what a person has cost this month. */
export function spendOfPerson(db: DatabaseType, person: string, since: string): SpendRow {
  const calendars = calendarsOf(db, person);
  const runs = db.prepare(RUNS_OF_SQL).all(JSON.stringify(calendars), since) as RunRow[];
  const runsCostUsd = calendars.reduce((sum, owner) => sum + costSince(db, owner, since), 0);
  const chats = chatsOf(db, person, since);
  return {
    owner: person, name: nameOf(db, person), runs: runs.length, costUsd: runsCostUsd + chats.costUsd, runsCostUsd,
    chatsCostUsd: chats.costUsd, chats: chats.chats, costUnknownRuns: runs.filter(costUnknown).length,
  };
}

/** Every person with a calendar turned on, a run, or a chat of their own employees' this month, the operator's first. */
export function spendOfEveryone(db: DatabaseType, since: string): SpendRow[] {
  const ran = db.prepare("SELECT DISTINCT owner FROM calendar_runs WHERE started_at >= ? AND status NOT IN ('skipped', 'refused')").pluck().all(since) as string[];
  const talked = db.prepare("SELECT DISTINCT person FROM personal_employee_sessions").pluck().all() as string[];
  const owners = [...new Set([...enabledOwners(db), ...ran, ...talked])].filter((owner) => ownerIsActive(db, owner));
  const people = [...new Set(owners.map((owner) => calendarPersonOf(db, owner)))];
  return people.map((person) => spendOfPerson(db, person, since)).sort((a, b) =>
    Number(b.owner === OPERATOR_ASSIGNEE) - Number(a.owner === OPERATOR_ASSIGNEE) || a.name.localeCompare(b.name));
}
