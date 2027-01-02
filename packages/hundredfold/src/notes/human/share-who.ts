/**
 * Who a note's owner may pick to give it to (contracts/gateway.md, "Sharing"). The one rule, asked by the list the owner
 * is shown and by the share itself, so that an account somebody is not shown cannot be found out by naming it.
 */
import type { Database } from "better-sqlite3"
import { listGrantsForBoard, listGrantsForUser } from "../../accounts/board-members.js"
import { listUsers, type UserRecord } from "../../accounts/users.js"
import { accountStandsForOperator } from "../../calendar/operator-mode.js"
import { personSlots } from "../../calendar/privacy/readable.js"
import { memberIdOf } from "../../work-items/member-identity.js"
import { isInstanceOwner } from "./access.js"

/** The accounts on the boards a member is on, and whoever shares a note with them now. */
function knownTo(db: Database, userId: string, slot: string): ReadonlySet<string> {
  const known = new Set(listGrantsForUser(db, userId).flatMap(({ department }) => listGrantsForBoard(db, department).map((grant) => grant.userId)))
  const sharers = db.prepare(
    `SELECT n.owner FROM human_note_people p JOIN human_notes n ON n.id = p.note_id
      WHERE p.person = ? AND n.deleted_at IS NULL AND n.owner IS NOT NULL`,
  ).pluck().all(slot) as string[]
  for (const id of sharers.map(memberIdOf)) if (id) known.add(id)
  return known
}

/**
 * The accounts that may be picked for a note of this owner's, whether or not they have it already. Never a disabled one,
 * nor one that stands for the owner. An instance owner picks from every account, as they see them all. A member picks from
 * the people they already see, and the operator.
 */
export function mayBeGivenBy(db: Database, owner: string): UserRecord[] {
  const member = isInstanceOwner(db, owner) ? undefined : memberIdOf(owner)
  const known = member ? knownTo(db, member, owner) : undefined
  return listUsers(db).filter((user) => user.status === "active" && !personSlots(db, user.id).includes(owner)
    && (!known || known.has(user.id) || accountStandsForOperator(db, user.id)))
}
