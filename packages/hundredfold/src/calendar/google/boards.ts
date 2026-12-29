import type { Database as DatabaseType } from "better-sqlite3";
import { getGrant } from "../../accounts/board-members.js";
import { memberIdOf } from "../../work-items/member-identity.js";
import { holdsOwnerRole, personSlots, Visibility } from "../privacy/readable.js";

/**
 * Which boards a calendar's owner may put Todos on, and which person slots they hold. A Todo made from an event
 * lands on a board the owner can write to: a collaborator or owner there, or the operator, who is not held to grants.
 */

/**
 * The slots a calendar's owner holds. An instance owner whose calendar is `user:<id>` also holds `@operator`'s, so the
 * personal board they are shown is the one a Todo with no board goes to, never a second one.
 */
export const ownerSlots = (db: DatabaseType, owner: string): string[] => personSlots(db, memberIdOf(owner));

/** Whether the owner's role lets them write to the board: grants decide for a member, and the operator needs none. */
export function ownerMayWriteTo(db: DatabaseType, owner: string, department: string): boolean {
  // Writing on every board they can read is the owner role's, and an owner who is not the operator keeps it.
  if (holdsOwnerRole(db, owner)) return true;
  const userId = memberIdOf(owner);
  const grant = userId ? getGrant(db, userId, department) : undefined;
  return grant !== undefined && grant.role !== "viewer";
}

/** The board when the owner may read it and write to it now, else null: the owner's own personal board takes it. */
export function writableBoard(db: DatabaseType, owner: string, board: string | null): string | null {
  if (!board) return null;
  const readable = new Visibility(db, { kind: "person", slots: ownerSlots(db, owner) }).canReadBoard(board);
  return readable && ownerMayWriteTo(db, owner, board) ? board : null;
}
