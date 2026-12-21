import fs from "node:fs";
import path from "node:path";
import type { Database as DatabaseType } from "better-sqlite3";
import yaml from "js-yaml";
import { employeeYamlPaths } from "../gateway/org-yaml-files.js";
import { resolveHundredfoldHome } from "../shared/paths.js";
import { memberIdOf } from "../work-items/member-identity.js";
import { ownerSlots } from "./google/boards.js";
import { personOf } from "./privacy/boards.js";
import { employeeStanding, personalSlots } from "./privacy/personal-employees.js";

/** Whose a calendar is, and which employees it may name without the operator's list (calls C86 and C88). */

/** The person a calendar belongs to: `@operator` for the operator's calendar and the chosen account's own-name one, else its account. */
export const calendarPersonOf = (db: DatabaseType, owner: string): string =>
  personOf({ by: owner, userId: memberIdOf(owner), slots: ownerSlots(db, owner) });

/**
 * Whether `name` is an employee of the calendar's own person, who is still an active owner or an active board member: the one kind of
 * employee a calendar file may name without the operator's allow-list. A member's may be named only while their owners have their
 * employees on, which the gates judge. A file that names another person's, or one in a personal department that no
 * row backs, is not. A person is the slots they hold now, read as the calendar reads them: after the operator is handed over, the
 * new operator's own-name calendar and the employee made under their own name are one person's.
 */
export function isOwnEmployee(db: DatabaseType, owner: string, name: string): boolean {
  const standing = employeeStanding(db, name);
  if (standing.kind !== "personal" || !(standing.activeOwner || standing.activeMember)) return false;
  const calendar = personalSlots(db, calendarPersonOf(db, owner));
  return personalSlots(db, standing.person).some((slot) => calendar.includes(slot));
}

/**
 * The model an employee's file names, or undefined when it names none. The roster gives a Claude employee with none the `sonnet`
 * alias, which is the engine's own default and not a choice, so a run's model is held against the operator's list only when the
 * person chose one.
 */
export function declaredModelOf(name: string): string | undefined {
  const file = employeeYamlPaths(path.join(resolveHundredfoldHome(), "org")).get(name);
  if (!file) return undefined;
  try {
    const model = (yaml.load(fs.readFileSync(file, "utf-8")) as { model?: unknown } | null)?.model;
    return typeof model === "string" && model.trim() ? model.trim() : undefined;
  } catch {
    return undefined;
  }
}
