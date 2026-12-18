import type { Database as DatabaseType } from "better-sqlite3";
import { declaredClaudeAccounts } from "../../shared/claude-accounts-config.js";
import { DEFAULT_CLAUDE_ACCOUNT } from "../../shared/engine-account.js";
import { priceFor, pricedModels } from "../../shared/model-pricing.js";
import type { HundredfoldConfig } from "../../shared/types.js";
import { HELD_ENGINES, isHeldEngine, type HeldEngine } from "./flags.js";
import { standingOf } from "./standing.js";

/**
 * What an owner has allowed a board member's own employees (call C96). A member whose employees were never allowed has no row and
 * none of them runs. The row is the owner's and nobody else writes it: the routes behind People are its only writers, and none of
 * them is open to a session or to the member.
 *
 * Turning it off keeps the limit and the choices, so that allowing again starts from them and so that a scheduler run on
 * the member's calendar stays within the limit it had.
 */

export interface MemberAllowance {
  /** `user:<id>`. */
  person: string;
  /** The dollars a month the member's chats, Todo work and scheduler runs may cost together. 0 is a limit. */
  limitUsd: number;
  /** Engines their employees may run on: only those that can be held. */
  engines: HeldEngine[];
  /** Models their employees may run on: only those with a known price. */
  models: string[];
  /** The Claude Code login their employees run on, or null for the usual one. */
  account: string | null;
  /** Whether their employees may run: false once an owner has turned it off. */
  on: boolean;
  allowedBy: string;
  allowedAt: string;
  /** When an owner last saved the allowance. A turn of unknown cost from before it is counted at zero and holds nothing. */
  costClearedAt: string | null;
  turnedOffBy: string | null;
  turnedOffAt: string | null;
}

interface Row {
  person: string; limit_usd: number; engines: string; models: string; account: string | null;
  allowed_by: string; allowed_at: string; cost_cleared_at: string | null; turned_off_by: string | null; turned_off_at: string | null;
}

function toAllowance(row: Row): MemberAllowance {
  return {
    person: row.person, limitUsd: row.limit_usd, engines: JSON.parse(row.engines) as HeldEngine[], models: JSON.parse(row.models) as string[],
    account: row.account, on: row.turned_off_at === null, allowedBy: row.allowed_by, allowedAt: row.allowed_at,
    costClearedAt: row.cost_cleared_at, turnedOffBy: row.turned_off_by, turnedOffAt: row.turned_off_at,
  };
}

export function readAllowance(db: DatabaseType, person: string): MemberAllowance | undefined {
  const row = db.prepare("SELECT * FROM member_employee_allowance WHERE person = ?").get(person) as Row | undefined;
  return row ? toAllowance(row) : undefined;
}

/** What an owner sends: every field, with no default for the limit. */
export interface AllowanceInput {
  limitUsd: number;
  engines: HeldEngine[];
  models: string[];
  account: string | null;
}

/** What an owner may tick, as the page offers it: engines that can be held, models whose price is known, and the logins the gateway has. */
export function allowanceChoices(config: HundredfoldConfig): { engines: readonly HeldEngine[]; models: string[]; accounts: string[] } {
  return { engines: HELD_ENGINES, models: pricedModels(), accounts: declaredClaudeAccounts(config).map((account) => account.key) };
}

const FIELDS = ["limitUsd", "engines", "models", "account"] as const;

const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

function checkedLimit(value: unknown): number | string {
  if (value === undefined || value === null) return "limitUsd is required: the dollars a month their employees may cost, and 0 stops them";
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "limitUsd must be a number of dollars, 0 or more";
  return value;
}

function checkedEngines(value: unknown): HeldEngine[] | string {
  if (!isStrings(value) || value.length === 0) return `engines must name at least one of ${HELD_ENGINES.join(", ")}`;
  const unholdable = value.filter((engine) => !isHeldEngine(engine));
  if (unholdable.length > 0) return `${unholdable.join(", ")} cannot be held to the gateway's own tools, so an employee cannot run on it`;
  return [...new Set(value)] as HeldEngine[];
}

function checkedModels(value: unknown): string[] | string {
  if (!isStrings(value) || value.length === 0) return "models must name at least one model with a known price";
  const models = [...new Set(value.map((model) => model.trim()).filter((model) => model !== ""))];
  if (models.length === 0) return "models must name at least one model with a known price";
  const unpriced = models.filter((model) => priceFor(model) === undefined);
  if (unpriced.length > 0) return `${unpriced.join(", ")} has no known price, so what it costs cannot be counted against the limit`;
  return models;
}

function checkedAccount(value: unknown, config: HundredfoldConfig): string | null | { error: string } {
  if (value === undefined || value === null || value === DEFAULT_CLAUDE_ACCOUNT) return null;
  if (typeof value !== "string" || !allowanceChoices(config).accounts.includes(value)) {
    return { error: "account must be the usual one (null) or a Claude Code login this gateway has" };
  }
  return value;
}

/** The owner's body, checked: a message for a 400, or the fields. Nothing is guessed: the limit especially is the owner's to write. */
export function checkedAllowance(body: Record<string, unknown>, config: HundredfoldConfig): AllowanceInput | { error: string } {
  const unknown = Object.keys(body).filter((key) => !(FIELDS as readonly string[]).includes(key));
  if (unknown.length > 0) return { error: `unknown field(s): ${unknown.join(", ")}` };
  const limitUsd = checkedLimit(body.limitUsd);
  if (typeof limitUsd === "string") return { error: limitUsd };
  const engines = checkedEngines(body.engines);
  if (typeof engines === "string") return { error: engines };
  const models = checkedModels(body.models);
  if (typeof models === "string") return { error: models };
  const account = checkedAccount(body.account, config);
  if (account !== null && typeof account === "object") return account;
  return { limitUsd, engines, models, account };
}

/**
 * Allows the member's employees, or changes what is allowed, and turns them on if they were off. Whoever does it and when are written down.
 *
 * Saving is also how an owner clears a hold: a turn of unknown cost that ran before it counts at zero from now on, and the owners
 * are told again if another follows. Raising the limit lets what was said about the old one be said again.
 */
export function allowMember(db: DatabaseType, person: string, input: AllowanceInput, by: string, now: string = new Date().toISOString()): MemberAllowance {
  const before = readAllowance(db, person);
  db.prepare(
    `INSERT INTO member_employee_allowance (person, limit_usd, engines, models, account, allowed_by, allowed_at, cost_cleared_at)
     VALUES (@person, @limit, @engines, @models, @account, @by, @now, @now)
     ON CONFLICT (person) DO UPDATE SET limit_usd = @limit, engines = @engines, models = @models, account = @account,
       allowed_by = @by, allowed_at = @now, cost_cleared_at = @now, turned_off_by = NULL, turned_off_at = NULL`,
  ).run({ person, limit: input.limitUsd, engines: JSON.stringify(input.engines), models: JSON.stringify(input.models), account: input.account, by, now });
  const kinds = before && before.limitUsd === input.limitUsd ? ["cost-unknown", "no-model"] : ["cost-unknown", "no-model", "limit"];
  db.prepare(`DELETE FROM member_allowance_notices WHERE person = ? AND kind IN (${kinds.map(() => "?").join(", ")})`).run(person, ...kinds);
  return readAllowance(db, person)!;
}

/** Turns the member's employees off, keeping the limit. Undefined when they were never allowed. */
export function turnOffMember(db: DatabaseType, person: string, by: string, now: string = new Date().toISOString()): MemberAllowance | undefined {
  db.prepare("UPDATE member_employee_allowance SET turned_off_by = ?, turned_off_at = ? WHERE person = ? AND turned_off_at IS NULL").run(by, now, person);
  return readAllowance(db, person);
}

/** Whether an engine and model may be chosen for the member's employee now: the ones their owners ticked, while they are on. */
export function mayChoose(allowance: MemberAllowance | undefined, engine: string, model: string | undefined): boolean {
  if (!allowance?.on) return false;
  return allowance.engines.includes(engine as HeldEngine) && (model === undefined || allowance.models.some((ticked) => sameModel(ticked, model)));
}

/** Two spellings of one model (a dated name, an alias) are one: the price table says which. */
export function sameModel(a: string, b: string): boolean {
  if (a === b) return true;
  const [pa, pb] = [priceFor(a), priceFor(b)];
  return pa !== undefined && pa === pb;
}

/**
 * Whether this calendar's person is a board member whose employees are not on: never allowed, or turned off. Their scheduler goes
 * on without an employee, within its limits, whatever their calendar file names (an owner made a member keeps the planner it names).
 */
export function memberEmployeesAreOff(db: DatabaseType, person: string): boolean {
  return standingOf(db, person) === "member" && !readAllowance(db, person)?.on;
}
