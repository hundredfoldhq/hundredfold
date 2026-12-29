import type { Database as DatabaseType } from "better-sqlite3";
import { getUserById } from "../accounts/users.js";
import { memberIdOf } from "../work-items/member-identity.js";

/**
 * Whether work may be done for a calendar's owner: false while their account is disabled, and once it is deleted, so
 * nothing is read from or written to Google for them and no scheduler run is made. A disabled account's tokens and
 * events are kept, and it is true again when the account is. It is asked where work starts and again where an answer
 * that was waited for is stored, never remembered, so neither a restart nor a late answer brings an account back.
 * The operator has no account row and is not held to it.
 */
export function ownerIsActive(db: DatabaseType, owner: string): boolean {
  const userId = memberIdOf(owner);
  if (userId === undefined) return true;
  return getUserById(db, userId)?.status === "active";
}
