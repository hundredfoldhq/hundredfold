import type { Database as DatabaseType } from "better-sqlite3";
import { engineHeldOut } from "../../board-walk/snapshot.js";
import { isWalkEngine, runnerModelMatches, WALK_ENGINES } from "../../board-walk/settings.js";
import { isBudgetExhausted } from "../../gateway/budgets.js";
import { orgRegistry } from "../../gateway/org-registry.js";
import { accountForEmployee } from "../../shared/engine-account.js";
import { readEngineHealth } from "../../shared/engine-health.js";
import { priceFor } from "../../shared/model-pricing.js";
import { initDb } from "../../shared/db.js";
import { engineAvailable, isKnownEngine } from "../../shared/models.js";
import type { Employee, HundredfoldConfig } from "../../shared/types.js";
import { scopedDepartmentOf } from "../../work-items/department-scope.js";
import { grantedModel, mayChoose, memberEmployeesAreOff, readAllowance, sameModel } from "../../sessions/held/member-allowance.js";
import { standingOf } from "../../sessions/held/standing.js";
import { employeeStanding, removedEmployeeRefusal } from "../privacy/personal-employees.js";
import { declaredModelOf, isOwnEmployee } from "../own-employee.js";
import { addDays, localDate, startOfDay } from "../time.js";
import { fillSettings, inspectConfig, readConfigText, rulesOf, type ConfigIssue, type RunSettings } from "./config.js";
import { costSince, runningRuns, startedCount, type SkipReason } from "./store.js";

/**
 * What stands between a trigger and a session (FR-058, call C15): the operator's allow-list over each user's config,
 * the per-user daily and monthly caps, the instance's concurrency cap, and whether the engine can run now.
 */

export const DEFAULT_MAX_RUNS_PER_DAY = 30;
export const DEFAULT_CONCURRENCY = 2;
export const DEFAULT_DEADLINE_MIN = 15;

type Allowed = NonNullable<NonNullable<NonNullable<HundredfoldConfig["calendar"]>["runs"]>["allowed"]>;

function defaultModels(config: HundredfoldConfig): string[] {
  const engines = config.engines as unknown as Record<string, { model?: string } | undefined>;
  const model = engines[config.engines.default]?.model;
  return model ? [model] : [];
}

/** What a user's config may name. With nothing listed: the instance's default engine and model, and no employee. */
export function allowList(config: HundredfoldConfig): Required<Allowed> {
  const allowed: Allowed = config.calendar?.runs?.allowed ?? {};
  return {
    engines: allowed.engines ?? [config.engines.default],
    models: allowed.models ?? defaultModels(config),
    employees: allowed.employees ?? [],
  };
}

const unconfinable = (engine: string): string =>
  `a run can only be on ${WALK_ENGINES.join(" or ")}, so that its session has only the calendar's tools; "${engine}" cannot be confined to them`;

/**
 * What a calendar file may name as the scheduler's employee (call C86). One of the calendar's own person's employees needs no place
 * in the operator's list, though its engine and model still do. One of anybody else's, and one in a personal department that no row
 * backs, is refused whatever the list says, and any other employee must be on it.
 */
function employeeProblems(config: HundredfoldConfig, settings: RunSettings, owner: string): string[] {
  const name = settings.employee;
  if (name === null) return [];
  const db = initDb();
  const ordinary = employeeStanding(db, name).kind === "ordinary";
  const own = !ordinary && isOwnEmployee(db, owner, name);
  // A board member's scheduler runs on one of their own employees or on none: no company employee, whatever the operator's list says.
  if (standingOf(db, owner) === "member" && !own) return [`agent ${name} is not one of this person's own agents, and a board member's scheduler runs on one of those or on none`];
  if (!ordinary && !own) return [`agent ${name} is not one of this calendar's person's own agents, and a calendar names no other person's`];
  if (ordinary && !allowList(config).employees.includes(name)) return [`agent ${name} is not one the operator allows (calendar.runs.allowed.employees)`];
  return employeeFileProblems(config, settings, owner, name, own);
}

/**
 * Whether the operator's list names the model a board member's run will really use: as written, or the same model under another
 * name, each read as it runs for this person (`grantedModel`: a family name is pinned to a ticked model).
 */
function operatorNames(written: readonly string[], owner: string, model: string): boolean {
  const ticked = readAllowance(initDb(), owner)?.models ?? [];
  const runs = (one: string) => grantedModel(ticked, one) ?? one;
  return written.includes(model) || written.some((listed) => sameModel(runs(listed), runs(model)));
}

/**
 * The instance's own limit on scheduler runs, asked of a board member's employee as of any run: where the operator wrote
 * `calendar.runs.allowed.engines` or `.models`, the engine and model the run will really use must be on the list. Where a list is not written
 * nothing is asked here, and only the owners' ticks (`memberTickProblems`) decide. A run outside the list is held with the reason, never swapped.
 */
function memberInstanceProblems(config: HundredfoldConfig, settings: RunSettings, owner: string, employee: Employee): string[] {
  const written = config.calendar?.runs?.allowed;
  const { engine, model } = resolveRunner(config, settings);
  return [
    ...(written?.engines !== undefined && !written.engines.includes(engine) ? [`agent ${employee.name} runs on ${engine}, which the operator does not allow (calendar.runs.allowed.engines)`] : []),
    ...(written?.models !== undefined && model !== undefined && !operatorNames(written.models, owner, model) ? [`agent ${employee.name} runs on the model ${model}, which the operator does not allow (calendar.runs.allowed.models)`] : []),
  ];
}

/**
 * A board member's employee runs on an engine and a model their owners ticked, as in a chat, and within the instance's own lists
 * (`memberInstanceProblems`). It is judged on what the run will really use, so a file that sets another engine or model than the
 * employee's does not get round it (an engine or model the file names is also held to the operator's lists, `engineProblems` and
 * `modelProblems`). Where it is not ticked (any more) the run is held with the reason, and nothing is swapped.
 */
function memberTickProblems(config: HundredfoldConfig, settings: RunSettings, owner: string, employee: Employee): string[] {
  const allowance = readAllowance(initDb(), owner);
  const { engine, model } = resolveRunner(config, settings);
  if (model === undefined) return [`agent ${employee.name} has no model set, so it cannot run: pick one of the models this person's owners have allowed`];
  if (!mayChoose(allowance, engine, undefined)) return [`agent ${employee.name} runs on ${engine}, which this person's owners have not allowed`];
  return mayChoose(allowance, engine, model) ? [] : [`agent ${employee.name} runs on the model ${model}, which this person's owners have not allowed`];
}

/** What is wrong with an employee that may be named: it must be there, outside a scoped department, and on an engine a run can be confined on. */
function employeeFileProblems(config: HundredfoldConfig, settings: RunSettings, owner: string, name: string, own: boolean): string[] {
  const employee = orgRegistry(config).get(name);
  if (!employee) return [`agent ${name} does not exist`];
  if (scopedDepartmentOf(name)) return [`agent ${name} belongs to a department-scoped department, which the calendar is closed to`];
  const confined = settings.engine === null && !isWalkEngine(employee.engine) ? [`agent ${name} runs on ${employee.engine}: ${unconfinable(employee.engine)}`] : [];
  const judged = !own ? [] : standingOf(initDb(), owner) === "member"
    ? [...memberInstanceProblems(config, settings, owner, employee), ...memberTickProblems(config, settings, owner, employee)]
    : ownEmployeeProblems(config, settings, employee);
  return [...judged, ...confined];
}

/**
 * The engine and model of a person's own employee are the person's to choose, and the operator's list still says which a run may
 * use. What is judged is the model the run will really use (`resolveRunner`, which the run passes to its session in so many
 * words): the employee's own, else the engine's configured one, which is the instance default for the default engine. Where the
 * operator has written no list, a model nobody chose is judged by nothing: it is the instance's own, and changing the default holds
 * nothing. A model that is not on a list the operator wrote holds the run, and is never swapped.
 */
function ownEmployeeProblems(config: HundredfoldConfig, settings: RunSettings, employee: Employee): string[] {
  const { engine, model } = resolveRunner(config, settings);
  return [
    ...(allowList(config).engines.includes(engine) ? [] : [`agent ${employee.name} runs on ${engine}, which the operator does not allow (calendar.runs.allowed.engines)`]),
    ...ownModelProblems(config, settings, employee, model),
  ];
}

function ownModelProblems(config: HundredfoldConfig, settings: RunSettings, employee: Employee, model: string | undefined): string[] {
  const allowed = allowList(config).models;
  const chosen = settings.model !== null || declaredModelOf(employee.name) !== undefined;
  const judged = chosen || config.calendar?.runs?.allowed?.models !== undefined;
  if (model === undefined || !judged || allowed.includes(model)) return [];
  return [`agent ${employee.name} runs on the model ${model}, which the operator does not allow: add it to calendar.runs.allowed.models, or give the agent another model`];
}

function engineProblems(config: HundredfoldConfig, settings: RunSettings): string[] {
  const { engine } = settings;
  if (engine === null) return [];
  if (!allowList(config).engines.includes(engine)) return [`engine ${engine} is not one the operator allows (calendar.runs.allowed.engines)`];
  return isWalkEngine(engine) ? [] : [unconfinable(engine)];
}

function modelProblems(config: HundredfoldConfig, settings: RunSettings): string[] {
  const { model } = settings;
  if (model === null) return [];
  if (!allowList(config).models.includes(model)) return [`model ${model} is not one the operator allows (calendar.runs.allowed.models)`];
  const engine = resolveRunner(config, settings).engine;
  return !isKnownEngine(engine) || runnerModelMatches(config, engine, model) ? [] : [`model ${model} is not one ${engine} runs`];
}

/** The engine, model and effort a run would use, and the employee it would run as. The cron job's own win (plan §3). */
export interface Runner {
  employee: Employee | undefined;
  engine: string;
  model: string | undefined;
  effort: string | undefined;
}

export interface JobOverrides {
  engine?: string;
  model?: string;
  effortLevel?: string;
}

/**
 * The job's model, else the config's, else the employee's own on the engine they are on. A person's own employee that names none
 * runs on the engine's configured model, as a run with no employee does, and not on the alias the roster gives every Claude employee.
 */
function runnerModel(config: HundredfoldConfig, settings: RunSettings, job: JobOverrides, employee: Employee | undefined, engine: string): string | undefined {
  const chosen = job.model || settings.model;
  if (chosen || employee?.engine !== engine) return chosen || undefined;
  const own = employeeStanding(initDb(), employee.name).kind === "personal" && declaredModelOf(employee.name) === undefined;
  return (own ? configuredModel(config, engine) : undefined) ?? employee.model;
}

const configuredModel = (config: HundredfoldConfig, engine: string): string | undefined => {
  const model = (config.engines as unknown as Record<string, { model?: unknown } | undefined>)[engine]?.model;
  return typeof model === "string" && model.trim() ? model.trim() : undefined;
};

export function resolveRunner(config: HundredfoldConfig, settings: RunSettings, job: JobOverrides = {}): Runner {
  const employee = settings.employee === null ? undefined : orgRegistry(config).get(settings.employee);
  const engine = job.engine || settings.engine || employee?.engine || config.engines.default;
  return { employee, engine, model: runnerModel(config, settings, job, employee, engine), effort: job.effortLevel || settings.effort || undefined };
}

export interface ConfigCheck {
  /** These hold the user's runs. */
  problems: string[];
  /** The same, each with the setting it is about. */
  issues: ConfigIssue[];
  /** These are worth telling, and hold nothing. */
  warnings: string[];
  settings: RunSettings;
  rules: string;
}

const about = (key: string, messages: string[]): ConfigIssue[] => messages.map((message) => ({ message, key, line: null }));

/** Why a board member's scheduler goes on without the employee its file names, or undefined where it runs on it (or the calendar is not a member's). */
export function memberEmployeeNotUsed(owner: string, name: string): string | undefined {
  const db = initDb();
  if (standingOf(db, owner) !== "member") return undefined;
  if (memberEmployeesAreOff(db, owner)) return "this person's agents are not turned on, so runs go without one";
  return removedEmployeeRefusal(db, name) ? "it was removed, so runs go without one" : undefined;
}

/** A config file's text against what the instance allows. */
export function checkConfigText(config: HundredfoldConfig, text: string, owner: string): ConfigCheck {
  const read = inspectConfig(text);
  const named = fillSettings(read.set);
  // A board member whose employees are not on (never allowed, or turned off), or whose named employee was removed, has the scheduler without
  // one, whatever the file names: it is no problem and the file is left as it is.
  const ignoredWhy = named.employee === null ? undefined : memberEmployeeNotUsed(owner, named.employee);
  const ignored = ignoredWhy === undefined ? null : named.employee;
  const settings = ignored === null ? named : { ...named, employee: null };
  const policy = [...about("employee", employeeProblems(config, settings, owner)), ...about("engine", engineProblems(config, settings))];
  const issues = [...read.issues, ...policy, ...(policy.length > 0 ? [] : about("model", modelProblems(config, settings)))];
  const { engine } = resolveRunner(config, settings);
  const missing = issues.length === 0 && isKnownEngine(engine) && !engineAvailable(config, engine);
  return {
    problems: issues.map((issue) => issue.message),
    issues,
    warnings: [
      ...(ignored === null ? [] : [`agent ${ignored} is not used: ${ignoredWhy}`]),
      ...(missing ? [`${engine} is not installed here, so runs are skipped until it is`] : []),
    ],
    settings,
    rules: rulesOf(read.body),
  };
}

export function checkConfig(config: HundredfoldConfig, owner: string): ConfigCheck {
  return checkConfigText(config, readConfigText(owner) ?? "", owner);
}

/** Engines that say what each turn cost. The rest have it worked out from the model's price. */
const REPORTS_COST: ReadonlySet<string> = new Set(["opencode"]);

/**
 * Whether a run on a model with no known price may start (calls C37 and C74). With a monthly limit it may not, unless the
 * operator allows it, because the limit does nothing for a run that records no cost. With no limit there is nothing to
 * apply, so it may, unless the file says `allowUnpricedModels: false` in so many words.
 */
export function unpricedAllowed(config: HundredfoldConfig): boolean {
  const said = config.calendar?.runs?.allowUnpricedModels;
  return said === true || (said === undefined && monthlyLimit(config) === null);
}

/** Why a run on this runner is held for want of a known price, or null when its cost can be counted or nobody asks for it. */
export function unpricedProblem(config: HundredfoldConfig, { engine, model }: Runner): string | null {
  if (unpricedAllowed(config) || REPORTS_COST.has(engine)) return null;
  const engines = config.engines as unknown as Record<string, { model?: string } | undefined>;
  // A turn with no model of its own is on its engine's configured one.
  const ranOn = model ?? engines[engine]?.model;
  if (priceFor(ranOn)) return null;
  const unknown = ranOn ? `The price of the model ${ranOn} is not known` : `No model is set for ${engine}, so what a run costs is not known`;
  const why = monthlyLimit(config) === null
    ? "and the operator has asked that runs on such a model wait (calendar.runs.allowUnpricedModels: false)"
    : "and the monthly limit can't be applied to it";
  return `${unknown}, ${why}. Scheduler runs wait until a model with a known price is chosen, `
    + `or the operator allows models without one (calendar.runs.allowUnpricedModels${monthlyLimit(config) === null ? ": true" : ""}).`;
}

/** Why the engine cannot run now, or null. */
export function runnerRefusal(config: HundredfoldConfig, runner: Runner, now: number): string | null {
  const { engine, employee } = runner;
  if (!isWalkEngine(engine)) return unconfinable(engine);
  if (!engineAvailable(config, engine)) return `${engine} is not installed`;
  const account = employee ? accountForEmployee(employee, engine) : engine;
  return engineHeldOut(readEngineHealth(), account, config, new Date(now), runner.model) ? `${engine} is recorded as exhausted` : null;
}

/** The start of the owner's day, and of their month, that `now` falls in. */
export function periodStarts(now: number, timeZone: string): { day: string; month: string } {
  const date = localDate(now, timeZone);
  const start = (day: string) => new Date(startOfDay(day, timeZone)).toISOString();
  return { day: start(date), month: start(addDays(`${date.slice(0, 8)}01`, 0)) };
}

export interface CapInput {
  db: DatabaseType;
  config: HundredfoldConfig;
  owner: string;
  runner: Runner;
  now: number;
  timeZone: string;
}

export const dailyLimit = (config: HundredfoldConfig): number => config.calendar?.maxRunsPerUserPerDay ?? DEFAULT_MAX_RUNS_PER_DAY;
/** The US dollars a month one person's runs may cost, or null for no limit (call C74). `0` is a limit: it stops every run. */
export const monthlyLimit = (config: HundredfoldConfig): number | null => config.calendar?.runs?.monthlyUsdPerUser ?? null;

/** Whether this month's cost has reached the limit. With none it never has; a limit of 0 always has. */
function monthlyCapReached(db: DatabaseType, config: HundredfoldConfig, owner: string, month: string): boolean {
  const limit = monthlyLimit(config);
  return limit !== null && costSince(db, owner, month) >= limit;
}

/** The first cap this trigger is over, in the order FR-058 gives them, or null. */
export function overCap({ db, config, owner, runner, now, timeZone }: CapInput): SkipReason | null {
  const { day, month } = periodStarts(now, timeZone);
  if (startedCount(db, owner, day) >= dailyLimit(config)) return "daily_cap";
  if (monthlyCapReached(db, config, owner, month)) return "monthly_cost_cap";
  // The operator's own cap on the employee stops the run too.
  if (runner.employee && isBudgetExhausted(runner.employee.name, config.budgets?.employees)) return "monthly_cost_cap";
  return runningRuns(db).length >= (config.calendar?.runs?.concurrency ?? DEFAULT_CONCURRENCY) ? "concurrency" : null;
}
