import type { Database as DatabaseType } from "better-sqlite3";
import { isWalkEngine, runnerModelMatches } from "../board-walk/settings.js";
import { checkedNewEmployee, makeOwnEmployee, operatorIsShared, unmakeOwnEmployee, type NewFields } from "../gateway/personal-employee-make.js";
import { ownerPersonalBoard, type BoardHost } from "../gateway/private-boards.js";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { readAllowance } from "../sessions/held/member-allowance.js";
import { standingOf } from "../sessions/held/standing.js";
import { orgRegistry } from "../gateway/org-registry.js";
import { personalEmployeesOf, personIsActiveOwner } from "./privacy/personal-employees.js";
import { calendarPersonOf } from "./own-employee.js";
import { editConfigText } from "./runs/config-edit.js";
import { inspectConfig, ownerSettings, readConfigText, readsExactly, writeConfigText } from "./runs/config.js";
import { allowList, checkConfig, checkConfigText, memberEmployeeNotUsed, resolveRunner } from "./runs/gates.js";
import { readCalendarOwner } from "./store.js";

/**
 * The planner (spec 013, personal-department.md section 4; calls C86 and C88): the scheduler as the person's own employee, so they
 * can open a chat with it and ask why a block moved. Turning a calendar on makes one in the person's personal department, through
 * the write that makes any employee of theirs (gateway/personal-employee-make.ts), and names it in the calendar file. A calendar
 * that is already on is never changed by an upgrade: it is offered one, by a route only the person may call.
 */

export const PLANNER_DISPLAY_NAME = "Planner";

export const PLANNER_PERSONA = [
  "You are the planner: this person's own agent for their calendar. Their scheduler runs plan the calendar as you, with the calendar's tools only, and in a chat you answer what they ask about it, most of all why a block moved, stayed or was left out.",
  "Answer from what the calendar says: each block's reason, the changes listed against it and what the person's rules say. Say plainly when the record does not say why, and never make a reason up.",
  "You do not open a run's own session; it is not yours to read, and what a run did is known from the calendar and the run's record.",
  "You may read their personal board and calendar as they do. Pass on to a colleague only what that colleague needs.",
].join("\n\n");

/** Why no planner may be made for this calendar's person right now. */
export type PlannerUnavailable = "operator_account_unset" | "board_member";

/**
 * Why this calendar's person may have no employee of their own yet, or undefined. Where several owner accounts still share the
 * operator, whose it would be is not settled; a board member's scheduler plans without an employee of its own.
 */
export function plannerUnavailable(db: DatabaseType, owner: string): PlannerUnavailable | undefined {
  if (operatorIsShared(db)) return "operator_account_unset";
  return personIsActiveOwner(db, calendarPersonOf(db, owner)) ? undefined : "board_member";
}

/** One of a board member's own employees, as the planner row offers it: whether it may run their scheduler now, and if not why. */
export interface PlannerChoice {
  name: string;
  displayName: string;
  engine: string;
  model: string | null;
  /** Why the scheduler could not run on it as the calendar is now, or null where it can. */
  refusal: string | null;
}

/**
 * What the planner row says to a board member, whose scheduler runs on one of their own employees while their owners have their employees on
 * (call C96) and without one otherwise.
 */
export interface MemberPlanner {
  /** Whether their owners have never allowed their employees, have turned them off, or have them on. */
  allowance: "never" | "off" | "on";
  /** Why the scheduler goes on without the employee the file names (it names one), or null where it runs on it or none is named. */
  notUsed: string | null;
  /** Their own employees: only while the allowance is on. */
  choices: PlannerChoice[];
}

/** What the settings page says of the planner. */
export interface PlannerState {
  /** What the calendar file names as the scheduler's employee, or null. */
  employee: string | null;
  /** The calendar is on, names none, and its person may have one: the app offers it with one button. */
  offer: boolean;
  /** Why none may be made now, or null where one may. */
  unavailable: PlannerUnavailable | null;
  /** Only for a board member's calendar, and only where the gateway's config was passed. */
  member?: MemberPlanner;
}

/** The member's own employees and whether each may run their scheduler, judged as the calendar file would be were it to name it. */
function choicesOf(db: DatabaseType, config: HundredfoldConfig, owner: string, person: string): PlannerChoice[] {
  const roster = orgRegistry(config);
  const text = readConfigText(owner) ?? "";
  return personalEmployeesOf(db, person).flatMap((name) => {
    const employee = roster.get(name);
    if (!employee) return [];
    const after = editConfigText(text, named(name)) ?? `---\nemployee: ${name}\n---\n`;
    // The employee the file names now is judged by the file as it is: what holds the runs back is its problem, though the file already has it.
    const problems = ownerSettings(owner).employee === name
      ? checkConfigText(config, text, owner).issues.filter((issue) => issue.key === "employee").map((issue) => issue.message)
      : newProblems(config, owner, text, after);
    // Said to the member about their own employee: the slug and "this person's" are the file's words, not theirs.
    const refusal = problems[0]?.replace(`agent ${name} `, "it ").replace("this person's owners", "your owners").replace(/ \(calendar\.runs\.allowed\.\w+\)/, "").replace("the operator does not allow", "this instance does not allow for scheduler runs") ?? null;
    return [{ name, displayName: employee.displayName, engine: employee.engine, model: employee.model ?? null, refusal }];
  });
}

function memberPlanner(db: DatabaseType, config: HundredfoldConfig, owner: string, employee: string | null): MemberPlanner {
  const allowance = readAllowance(db, owner);
  const state = allowance === undefined ? "never" : allowance.on ? "on" : "off";
  return {
    allowance: state,
    notUsed: employee === null ? null : memberEmployeeNotUsed(owner, employee) ?? null,
    choices: state === "on" ? choicesOf(db, config, owner, owner) : [],
  };
}

export function plannerState(db: DatabaseType, owner: string, config?: HundredfoldConfig): PlannerState {
  const unavailable = plannerUnavailable(db, owner) ?? null;
  const employee = ownerSettings(owner).employee;
  const member = config !== undefined && standingOf(db, owner) === "member" ? { member: memberPlanner(db, config, owner, employee) } : {};
  return { employee, unavailable, offer: readCalendarOwner(db, owner)?.enabled === true && employee === null && unavailable === null, ...member };
}

/**
 * Whether the calendar names no agent although its person still has their planner: that was chosen, and turning the calendar off and
 * on again keeps it, with no second planner made and named.
 */
export function plannerSetAside(db: DatabaseType, owner: string): boolean {
  return ownerSettings(owner).employee === null
    && personalEmployeesOf(db, calendarPersonOf(db, owner)).some((name) => /^planner(-\d+)?$/.test(name));
}

/** What making a planner did, as the settings reply says it: made, or why not. */
export type PlannerOutcome =
  | { made: true; employee: string }
  | { made: false; reason: PlannerUnavailable | "named" | "uneditable" | "no_engine" | "would_hold_runs" | "failed"; employee: string | null; problems?: string[] };

const named = (name: string) => [{ path: ["employee"], value: name }];

/** The engine the planner runs on, and its model where one is declared. */
interface PlannerRunner { engine: string; model?: string }

/**
 * The model the planner's file records: none, unless the operator wrote a list of allowed models that leaves out the one it would
 * run on. A planner with none follows the instance's default, so changing the default holds no calendar; one the list leaves out
 * gets a model the list names that the engine runs, which is the operator's choice and not the planner's.
 */
function plannerModel(config: HundredfoldConfig, engine: string): string | undefined {
  const written = config.calendar?.runs?.allowed?.models;
  if (written === undefined) return undefined;
  const configured = (config.engines as unknown as Record<string, { model?: unknown } | undefined>)[engine]?.model;
  const own = typeof configured === "string" ? configured.trim() : "";
  if (own && written.includes(own)) return undefined;
  return written.find((model) => runnerModelMatches(config, engine, model));
}

/**
 * What the planner runs on, from what the operator allows: the instance's default engine where a run can be confined on it and it is
 * allowed, else the first such engine that is. None means no run could ever be its, so none is made.
 */
function plannerRunner(config: HundredfoldConfig): PlannerRunner | undefined {
  const usable: string[] = allowList(config).engines.filter((engine) => isWalkEngine(engine));
  const engine = usable.includes(config.engines.default) ? config.engines.default : usable[0];
  if (engine === undefined) return undefined;
  const model = plannerModel(config, engine);
  return model === undefined ? { engine } : { engine, model };
}

/** What the file must be, before anything is made for it: a file there, without problems, naming no employee and able to take one. */
function fileReady(owner: string): { text: string } | Extract<PlannerOutcome, { made: false }> {
  const text = readConfigText(owner);
  const read = text === undefined ? undefined : inspectConfig(text);
  // A calendar with no file (it could not be seeded) works on the defaults, and one with problems is the person's to put right first.
  if (text === undefined || read === undefined || read.issues.length > 0) return { made: false, reason: "uneditable", employee: null };
  if (read.set.employee) return { made: false, reason: "named", employee: read.set.employee };
  // The file must take the name before anything is made for it.
  const takes = readsExactly(owner) && editConfigText(text, named(PLANNER_DISPLAY_NAME.toLowerCase())) !== undefined;
  return takes ? { text } : { made: false, reason: "uneditable", employee: null };
}

/** The fields of the planner: the engine and model a run could use without it, so that naming it holds no run back. */
function plannerFields(config: HundredfoldConfig, department: string, { engine, model }: PlannerRunner): NewFields {
  const fields = checkedNewEmployee(config, department, { displayName: PLANNER_DISPLAY_NAME, persona: PLANNER_PERSONA, engine, ...(model ? { model } : {}) });
  if (typeof fields === "string") throw new Error(fields);
  return fields;
}

/**
 * What naming the employee would make of the calendar, judged as a run will judge it: a problem the file did not have is the
 * planner's doing, and a calendar that worked is not given one that does not. Problems it had already are the person's own to put right.
 */
function newProblems(config: HundredfoldConfig, owner: string, before: string, after: string): string[] {
  const had = new Set(checkConfigText(config, before, owner).problems);
  return checkConfigText(config, after, owner).problems.filter((problem) => !had.has(problem));
}

/**
 * Make the calendar's planner and name it in the calendar file. It never throws, and it never leaves half of one: no file without
 * its row, no row without its file, and no name in the calendar file for one that is not there. A calendar whose file already names
 * an employee is left as it is, so turning a calendar off and on again makes no second planner.
 */
export function makePlanner(host: BoardHost, owner: string): PlannerOutcome {
  try {
    const db = initDb();
    const unavailable = plannerUnavailable(db, owner);
    if (unavailable) return { made: false, reason: unavailable, employee: null };
    const ready = fileReady(owner);
    if ("made" in ready) return ready;
    const runner = plannerRunner(host.getConfig());
    if (runner === undefined) return { made: false, reason: "no_engine", employee: null };
    const department = ownerPersonalBoard(host, owner);
    const made = makeOwnEmployee(host, calendarPersonOf(db, owner), department, plannerFields(host.getConfig(), department, runner));
    if (!made.ok) throw new Error(made.error);
    try {
      const edited = editConfigText(ready.text, named(made.name));
      if (edited === undefined) throw new Error("the calendar file could not take the name");
      // Judged before the name is written: the file keeps what it was if the calendar would stop running with it.
      const problems = newProblems(host.getConfig(), owner, ready.text, edited);
      if (problems.length > 0) {
        unmakeOwnEmployee(host, made.name, department);
        return { made: false, reason: "would_hold_runs", employee: null, problems };
      }
      writeConfigText(owner, edited);
    } catch (error) {
      unmakeOwnEmployee(host, made.name, department);
      throw error;
    }
    return { made: true, employee: made.name };
  } catch (error) {
    logger.warn(`[calendar] no planner was made for ${owner}: ${error instanceof Error ? error.message : String(error)}`);
    return { made: false, reason: "failed", employee: null };
  }
}

/** The calendars a person's employee may be named in: the person's own, and for the operator the chosen account's own-name one too. */
function calendarsOf(db: DatabaseType, person: string): string[] {
  const owners = db.prepare("SELECT owner FROM calendar_owners").pluck().all() as string[];
  return [...new Set([person, ...owners])].filter((owner) => calendarPersonOf(db, owner) === person);
}

/**
 * The model the scheduler's runs use for this employee, where one of the person's calendars names it: the employee's own, else the
 * engine's configured one. It is not the model the employee's chats use (the roster gives a Claude employee that names none an alias),
 * and what is shown of the employee must not say the one when the other is meant. Undefined where no calendar names it.
 */
export function runModelOf(db: DatabaseType, config: HundredfoldConfig, person: string, name: string): string | null | undefined {
  for (const owner of calendarsOf(db, person)) {
    if (ownerSettings(owner).employee !== name) continue;
    return resolveRunner(config, checkConfig(config, owner).settings).model ?? null;
  }
  return undefined;
}

/** What taking an employee away did to the calendar files that named it. */
export interface Released {
  /** Calendars whose file named it and now names none. */
  cleared: string[];
  /** Calendars whose file still names it, because the file could not be changed without touching the rest of it. */
  left: string[];
}

/**
 * An employee of the person's has been removed (they asked for it): any of their calendars that named it as the scheduler's employee
 * goes back to none, in the same action. A file that cannot be edited safely is left as it is, and is the config problem it would be
 * for any employee that is gone.
 */
export function releaseEmployee(db: DatabaseType, person: string, name: string): Released {
  const released: Released = { cleared: [], left: [] };
  for (const owner of calendarsOf(db, person)) {
    try {
      const text = readConfigText(owner);
      if (text === undefined || inspectConfig(text).set.employee !== name) continue;
      const edited = readsExactly(owner) ? editConfigText(text, [{ path: ["employee"], value: null }]) : undefined;
      if (edited === undefined) {
        released.left.push(owner);
        continue;
      }
      writeConfigText(owner, edited);
      released.cleared.push(owner);
    } catch (error) {
      logger.warn(`[calendar] the file of ${owner} still names ${name}: ${error instanceof Error ? error.message : String(error)}`);
      released.left.push(owner);
    }
  }
  return released;
}

