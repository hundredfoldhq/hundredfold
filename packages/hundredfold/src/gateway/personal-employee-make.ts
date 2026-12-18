import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import {
  acceptPersonalEmployeeChange, employeeStanding, fingerprintOf, freshPersonalEmployeeName, personalSlots, personIsActiveOwner, recordPersonalEmployee, removePersonalEmployee,
} from "../calendar/privacy/personal-employees.js";
import { operatorMode } from "../calendar/operator-mode.js";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import { resolveHundredfoldHome } from "../shared/paths.js";
import type { Employee, HundredfoldConfig } from "../shared/types.js";
import type { BoardHost } from "./private-boards.js";
import { employeeYamlPaths, updateEmployeeYaml, type EmployeeUpdate } from "./org-yaml-files.js";
import { displayNameProblem, MEMBER_NAME_PREFIX } from "./own-employee-words.js";
import { memberChoiceRefusal } from "./member-employee-choice.js";
import { orgRegistry, refreshOrg } from "./org-registry.js";
import { validateEmployeeUpdate } from "./org.js";

/**
 * The one write that makes a person's own employee (spec 013, personal-department.md section 3; calls C81, C86 and C88): its file
 * in the department and its row, under a name no session has used. The route that makes one for the person's asking
 * (`POST /api/personal-employees`) and the planner a calendar is turned on with (calendar/planner.ts) both come here, so
 * they have the same row, the same fresh name and the same refusals, and nothing else makes one.
 */

/** What a new employee is made of. */
export type NewFields = { displayName: string; persona: string; engine: string; model?: string };

/** The slug a display name makes for a file: lower case, letters and digits, at most 40 characters. */
export function slugOf(displayName: string): string {
  return displayName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "") || "assistant";
}

/**
 * What a board member's employee is filed under: `assistant-` and a short random id, none of their words in it. The name is what the
 * roster, the mentions and every bare employee name use, and it can take over a name that means something (the portal's) or tell them
 * a company employee of that name exists; so a member's words are the display name alone, and an owner's still come from theirs.
 */
const memberFileName = (): string => `${MEMBER_NAME_PREFIX}${randomBytes(3).toString("hex")}`;

/** Whether several owner accounts still share `@operator`: whose employee a new one would be is not settled. */
export function operatorIsShared(db: ReturnType<typeof initDb>): boolean {
  if (operatorMode(db).closed) return false;
  const owners = db.prepare("SELECT COUNT(*) FROM users WHERE status = 'active' AND instance_role = 'owner'").pluck().get() as number;
  return owners > 1;
}

/** Why no personal employee may be made for anyone right now, or undefined. */
export const OPERATOR_ACCOUNT_UNSET = {
  code: "operator_account_unset",
  message: "Several owner accounts still share the operator: say which one is the operator before anyone makes an employee of their own",
} as const;

/** What a new employee is made of once the body is checked against the engines, or why it is not good. */
export function checkedNewEmployee(config: HundredfoldConfig, department: string, body: Record<string, unknown>): NewFields | string {
  const text = body as { displayName: string; persona: string };
  const stub: Employee = { name: "new", displayName: text.displayName, department, rank: "employee", engine: config.engines.default, persona: text.persona };
  const checked = validateEmployeeUpdate(config, stub, { ...body, displayName: text.displayName.trim() });
  if (!checked.ok || !checked.updates) return checked.error ?? "invalid employee";
  const { updates } = checked;
  return { displayName: updates.displayName ?? text.displayName.trim(), persona: updates.persona ?? text.persona, engine: updates.engine ?? stub.engine, model: updates.model };
}

const rosterNames = (config: HundredfoldConfig): Set<string> => new Set([...orgRegistry(config).keys()].map((name) => name.toLowerCase()));

/**
 * Write the file of a new employee under a name nothing holds. A file that is broken is not in the roster, so its name looks free:
 * the file is made with `wx`, which fails where one is there, and the next name is taken. Nothing already saved is written over.
 */
function writeNewFile(db: ReturnType<typeof initDb>, config: HundredfoldConfig, department: string, fields: NewFields, byMember: boolean): { name: string; file: string } {
  const orgDir = path.join(resolveHundredfoldHome(), "org");
  const roster = rosterNames(config);
  const named = employeeYamlPaths(orgDir);
  const dir = path.join(orgDir, department);
  fs.mkdirSync(dir, { recursive: true });
  const held = new Set<string>();
  for (;;) {
    const name = freshPersonalEmployeeName(db, byMember ? memberFileName() : slugOf(fields.displayName), (taken) => roster.has(taken.toLowerCase()) || named.has(taken) || held.has(taken));
    const file = path.join(dir, `${name}.yaml`);
    try {
      fs.writeFileSync(file, yaml.dump({
        name, displayName: fields.displayName, department, rank: "employee", engine: fields.engine,
        ...(fields.model ? { model: fields.model } : {}), persona: fields.persona,
      }, { lineWidth: -1 }), { encoding: "utf-8", flag: "wx" });
      return { name, file };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      held.add(name);
    }
  }
}

export type MadeEmployee = { ok: true; name: string; employee: Employee } | { ok: false; error: string; status?: number };

/**
 * What a board member's own words and choices are held to inside the write, whatever route asked: the display name is one line of
 * visible characters, and the engine and model, as the employee will have them together, are ones their owners ticked while their
 * employees are on. An owner's are not judged here. Judged where the file is written, so that no route can skip it.
 */
function memberWordsRefusal(host: BoardHost, person: string, next: { displayName?: string; choice?: { engine: string; model: string | undefined } }): string | undefined {
  const db = initDb();
  if (personIsActiveOwner(db, person)) return undefined;
  if (next.displayName !== undefined) {
    const problem = displayNameProblem(next.displayName);
    if (problem) return problem;
  }
  if (!next.choice) return undefined;
  const { engine, model } = next.choice;
  const refused = memberChoiceRefusal(db, host.getConfig(), person, engine, model);
  return refused ? `${engine}${model ? ` / ${model}` : ""}: ${refused}` : undefined;
}

/**
 * Make the employee: its file, then its row from what the roster reads of the file (defaults and all, so a fresh one is not
 * "changed outside the app"). Where it cannot be finished nothing of it is left: no file without its row, no row without its file.
 */
export function makeOwnEmployee(host: BoardHost, person: string, department: string, fields: NewFields): MadeEmployee {
  const db = initDb();
  const config = host.getConfig();
  const refused = memberWordsRefusal(host, person, { displayName: fields.displayName, choice: { engine: fields.engine, model: fields.model } });
  if (refused) return { ok: false, error: refused, status: 400 };
  const { name, file } = writeNewFile(db, config, department, fields, !personIsActiveOwner(db, person));
  const undo = (): void => {
    fs.rmSync(file, { force: true });
    refreshOrg(config);
  };
  try {
    refreshOrg(config);
    const made = orgRegistry(config).get(name);
    if (!made) throw new Error("the employee could not be loaded from what was saved");
    recordPersonalEmployee(db, { employee: name, department, person, fingerprint: fingerprintOf(made) });
    host.emit?.("company:changed", { entity: "department", action: "updated", id: department });
    return { ok: true, name, employee: made };
  } catch (error) {
    try {
      removePersonalEmployee(db, name, { mark: false });
      undo();
    } catch (undoing) {
      logger.warn(`personal employee ${name}: it could not be taken back: ${undoing instanceof Error ? undoing.message : String(undoing)}`);
    }
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * The file an employee was made as, in the department it was made in: `<name>.yaml` there, else the file in that department's own folder that names it.
 * Never a file of that name anywhere else (a copy moved to another department is not the employee's, and is not found first), and nothing outside the folder.
 */
function ownFileOf(name: string, department: string): string | undefined {
  const dir = path.resolve(resolveHundredfoldHome(), "org", department);
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name) || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(department)) return undefined;
  const direct = path.join(dir, `${name}.yaml`);
  if (fs.existsSync(direct)) return direct;
  const found = employeeYamlPaths(dir).get(name);
  return found !== undefined && path.resolve(found).startsWith(`${dir}${path.sep}`) ? found : undefined;
}

/**
 * Take an employee of theirs away: the row first (and for a board member's, the mark that keeps its name from ever being an ordinary employee's again,
 * written in the same step), so from then on it is no employee of theirs whatever its file says and a chat of it reads nothing, then its own file in its
 * own department and no other. Its chats stay. One path for a removal by the member, by an owner's route and by the removal of an account.
 */
export function unmakeOwnEmployee(host: BoardHost, name: string, department: string): void {
  const db = initDb();
  removePersonalEmployee(db, name);
  const file = ownFileOf(name, department);
  if (file) {
    try {
      fs.rmSync(file, { force: true });
    } catch (error) {
      logger.warn(`personal employee ${name}: its file could not be removed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  refreshOrg(host.getConfig());
  host.emit?.("company:changed", { entity: "department", action: "updated", id: department });
}

export type ChangedEmployee = { ok: true; employee: Employee } | { ok: false; error: string; status: number; gone?: true };

/**
 * The employee as it is now, if it is still the person's own (under any name the person is, as the owner's routes judge it): read again
 * each time, so no write goes by a copy that has since changed.
 */
export function ownEmployeeNow(host: BoardHost, person: string, name: string): Employee | undefined {
  const db = initDb();
  const standing = employeeStanding(db, name);
  const own = standing.kind === "personal" && (standing.person === person || personalSlots(db, person).includes(standing.person));
  return own ? orgRegistry(host.getConfig()).get(name) : undefined;
}

/** What a change asks to have judged: the display name if it names one, and the engine and model as the employee will have them together if it touches either. */
function asChanged(current: Employee, updates: EmployeeUpdate): { displayName?: string; choice?: { engine: string; model: string | undefined } } {
  const choosing = updates.engine !== undefined || updates.model !== undefined;
  return {
    ...(updates.displayName !== undefined ? { displayName: updates.displayName } : {}),
    ...(choosing ? { choice: { engine: updates.engine ?? current.engine, model: updates.model ?? current.model } } : {}),
  };
}

/**
 * Change an employee of theirs: its file, then the fingerprint that moves with what they saved. It is read again here, by name, at the
 * moment of the write, and must still be theirs (`gone` otherwise, which the route answers as a name nobody made), so that a change that
 * waited on its body is judged against the employee as it is and not as it was. A board member's engine and model are judged against
 * the pair the employee will have, and their display name once more, so a change is held to what a new employee is. A change that touches
 * neither engine nor model (words only) is still allowed while their employees are off.
 */
export function changeOwnEmployee(host: BoardHost, person: string, name: string, updates: EmployeeUpdate): ChangedEmployee {
  const db = initDb();
  const current = ownEmployeeNow(host, person, name);
  if (!current) return { ok: false, error: "not found", status: 404, gone: true };
  const refused = memberWordsRefusal(host, person, asChanged(current, updates));
  if (refused) return { ok: false, error: refused, status: 400 };
  // The route that made it is the only writer of its file, and the fingerprint moves with what it saved.
  if (!updateEmployeeYaml(current.name, updates, { personal: true })) return { ok: false, error: "the employee's file could not be written", status: 500 };
  const config = host.getConfig();
  refreshOrg(config);
  const next = orgRegistry(config).get(current.name) ?? { ...current, ...updates } as Employee;
  acceptPersonalEmployeeChange(db, next);
  host.emit?.("company:changed", { entity: "department", action: "updated", id: current.department });
  return { ok: true, employee: next };
}
