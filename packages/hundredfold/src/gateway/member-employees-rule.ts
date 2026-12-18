import type { Database as DatabaseType } from "better-sqlite3";
import { attemptsComplete } from "../sessions/held/version-gate.js";
import { readAllowance } from "../sessions/held/member-allowance.js";
import { OPERATOR_ACCOUNT_UNSET, operatorIsShared } from "./personal-employee-make.js";

/**
 * Whether a board member may make an employee of their own, and what they may make it of (spec 013, personal-department.md section 6;
 * calls C88, C91 and C96). One function says whether, and the member's route and the list's button both ask it, so the button and the
 * route cannot disagree. Each refusal has its own code and plain words, and the list carries them so that the screen can say why.
 */

/** The most employees a member has of their own. */
export const MEMBER_EMPLOYEES_MAX = 10;

export interface MakeRefusal {
  code: "employees_not_allowed" | "employees_off" | "operator_account_unset" | "employees_being_checked" | "employees_at_limit";
  message: string;
}

const count = (db: DatabaseType, person: string): number =>
  db.prepare("SELECT COUNT(*) FROM personal_employees WHERE person = ?").pluck().get(person) as number;

/**
 * Why this member may not make an employee now, or undefined: their owners have allowed and not turned off their employees; the operator's
 * account is settled (the refusal an owner gets); the list of attempts every engine version is checked against is complete; and they have
 * fewer than ten. Nothing else decides it.
 */
export function memberMakeRefusal(db: DatabaseType, person: string): MakeRefusal | undefined {
  const allowance = readAllowance(db, person);
  if (!allowance) return { code: "employees_not_allowed", message: "Your owners have not allowed assistants for you yet. Ask one of them to turn them on." };
  if (!allowance.on) return { code: "employees_off", message: "Your owners have turned your assistants off. Ask one of them to turn them on again." };
  if (operatorIsShared(db)) return { code: OPERATOR_ACCOUNT_UNSET.code, message: OPERATOR_ACCOUNT_UNSET.message };
  if (!attemptsComplete()) return { code: "employees_being_checked", message: "Assistants are not ready on this machine yet: the engines are still being checked. Try again later." };
  if (count(db, person) >= MEMBER_EMPLOYEES_MAX) return { code: "employees_at_limit", message: `You have ${MEMBER_EMPLOYEES_MAX} employees, the most you can have. Remove one to add another.` };
  return undefined;
}
