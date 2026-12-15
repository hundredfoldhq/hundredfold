import type { Database as DatabaseType } from "better-sqlite3";
import { getUserById } from "../accounts/users.js";
import { memberIdOf } from "../work-items/member-identity.js";

/**
 * Whether work may start for a calendar's owner: false while their account is disabled, so nothing is read from or
 * written to Google for them and no scheduler run is made. Their tokens and events are kept, and it is true again when
 * the account is. It is asked where work starts, never remembered, so a restart cannot bring a disabled account back.
 * The operator and an owner with no account row are not held to it.
 */
export function ownerIsActive(db: DatabaseType, owner: string): boolean {
  const userId = memberIdOf(owner);
  if (userId === undefined) return true;
  const user = getUserById(db, userId);
  return user === undefined || user.status === "active";
}
