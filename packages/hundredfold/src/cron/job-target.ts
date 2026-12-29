import { personalEmployeeJobRefusal } from "../calendar/privacy/personal-employees.js";
import { initDb } from "../shared/db.js";
import { cronTargetRefusal } from "../work-items/department-scope.js";

/** Why a job may not name a person's own employee, or null. Judged live. It is the API's `409 personal_employee`. */
export function cronPersonalRefusal(employee: string | null | undefined): string | null {
  return employee ? personalEmployeeJobRefusal(initDb(), employee, "cron") ?? null : null;
}

/** Why a cron job may not name `employee`, or null: a department-scoped employee, or one of a person's own. Judged live. */
export function cronJobTargetRefusal(employee: string | null | undefined): string | null {
  return cronTargetRefusal(employee) ?? cronPersonalRefusal(employee);
}
