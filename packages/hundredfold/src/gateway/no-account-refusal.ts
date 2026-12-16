import type { ServerResponse } from "node:http";
import type { Database as DatabaseType } from "better-sqlite3";
import { standsForNobody, type PersonInput } from "../calendar/privacy/request-person.js";
import { json } from "./route-helpers.js";

/**
 * What a browser with no account is told when it asks for something that would be recorded as the operator's own act
 * once the operator's account is confirmed: their time zone, or making a board or department private (call C79). It is
 * refused with the sign-in form, and has it all back by signing in. Until the confirmation nothing is refused.
 */
export const SIGN_IN_REQUIRED_CODE = "sign_in_required";
export const SIGN_IN_REQUIRED_ERROR = "Sign in to an account to do this: from a browser with no account it would be recorded as the operator's own";

export function refuseNoAccount(res: ServerResponse, db: DatabaseType, person: PersonInput): boolean {
  if (!standsForNobody(db, person)) return false;
  json(res, { error: SIGN_IN_REQUIRED_ERROR, code: SIGN_IN_REQUIRED_CODE }, 403);
  return true;
}
