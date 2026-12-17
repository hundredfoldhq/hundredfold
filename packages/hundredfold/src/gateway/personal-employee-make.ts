import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import {
  fingerprintOf, freshPersonalEmployeeName, recordPersonalEmployee, removePersonalEmployee,
} from "../calendar/privacy/personal-employees.js";
import { operatorMode } from "../calendar/operator-mode.js";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import { resolveHundredfoldHome } from "../shared/paths.js";
import type { Employee, HundredfoldConfig } from "../shared/types.js";
import type { BoardHost } from "./private-boards.js";
import { employeeYamlPaths } from "./org-yaml-files.js";
import { orgRegistry, refreshOrg } from "./org-registry.js";
import { validateEmployeeUpdate } from "./org.js";

/**
 * The one write that makes a person's own employee (spec 013, personal-department.md section 3; calls C81, C86 and C88): its file
 * in the department and its row, under a name no session has used. The route that makes one for the person's asking
 * (`POST /api/boards/personal/employees`) and the planner a calendar is turned on with (calendar/planner.ts) both come here, so
 * they have the same row, the same fresh name and the same refusals, and nothing else makes one.
 */

/** What a new employee is made of. */
export type NewFields = { displayName: string; persona: string; engine: string; model?: string };

/** The slug a display name makes for a file: lower case, letters and digits, at most 40 characters. */
export function slugOf(displayName: string): string {
  return displayName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "") || "assistant";
}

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
function writeNewFile(db: ReturnType<typeof initDb>, config: HundredfoldConfig, department: string, fields: NewFields): { name: string; file: string } {
  const orgDir = path.join(resolveHundredfoldHome(), "org");
  const roster = rosterNames(config);
  const named = employeeYamlPaths(orgDir);
  const dir = path.join(orgDir, department);
  fs.mkdirSync(dir, { recursive: true });
  const held = new Set<string>();
  for (;;) {
    const name = freshPersonalEmployeeName(db, slugOf(fields.displayName), (taken) => roster.has(taken.toLowerCase()) || named.has(taken) || held.has(taken));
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

export type MadeEmployee = { ok: true; name: string; employee: Employee } | { ok: false; error: string };

/**
 * Make the employee: its file, then its row from what the roster reads of the file (defaults and all, so a fresh one is not
 * "changed outside the app"). Where it cannot be finished nothing of it is left: no file without its row, no row without its file.
 */
export function makeOwnEmployee(host: BoardHost, person: string, department: string, fields: NewFields): MadeEmployee {
  const db = initDb();
  const config = host.getConfig();
  const { name, file } = writeNewFile(db, config, department, fields);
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
      removePersonalEmployee(db, name);
      undo();
    } catch (undoing) {
      logger.warn(`personal employee ${name}: it could not be taken back: ${undoing instanceof Error ? undoing.message : String(undoing)}`);
    }
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Take an employee of theirs away: the row first, so from then on it is no employee of theirs whatever its file says and a chat of
 * it reads nothing, then the file. Its chats stay.
 */
export function unmakeOwnEmployee(host: BoardHost, name: string, department: string): void {
  const db = initDb();
  removePersonalEmployee(db, name);
  const file = employeeYamlPaths(path.join(resolveHundredfoldHome(), "org")).get(name);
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
