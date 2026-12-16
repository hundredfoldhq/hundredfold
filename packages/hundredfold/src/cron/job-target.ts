import { personalEmployeeJobRefusal } from "../calendar/privacy/personal-employees.js";
import { initDb } from "../shared/db.js";
import { cronTargetRefusal } from "../work-items/department-scope.js";

/** Why a cron job may not name `employee`, or null: a department-scoped employee, or one of a person's own. Judged live. */
export function cronJobTargetRefusal(employee: string | null | undefined): string | null {
  return cronTargetRefusal(employee) ?? (employee ? personalEmployeeJobRefusal(initDb(), employee) ?? null : null);
}
