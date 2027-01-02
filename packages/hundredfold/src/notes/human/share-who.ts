/**
 * Who a note's owner may pick to give it to, and what tells two of one name apart (contracts/gateway.md, "Sharing"). The
 * one rule, asked by the list the owner is shown and by the share itself, so that an account somebody is not shown cannot
 * be found out by naming it. Nothing is told of anybody that the owner could not see already.
 */
import type { Database } from "better-sqlite3"
import { listGrantsForBoard, listGrantsForUser } from "../../accounts/board-members.js"
import { getUserById, listUsers, type UserRecord } from "../../accounts/users.js"
import { accountStandsForOperator } from "../../calendar/operator-mode.js"
import { personSlots } from "../../calendar/privacy/readable.js"
import { departmentRecord } from "../../gateway/department-registry.js"
import { skipUnnamableDepartment } from "../../work-items/departments.js"
import { memberIdOf } from "../../work-items/member-identity.js"
import { isInstanceOwner } from "./access.js"

const boardsOf = (db: Database, userId: string): string[] =>
  listGrantsForUser(db, userId).map((grant) => grant.department).filter((department) => !skipUnnamableDepartment(db, department))

/** Who owns a note, not in the bin, that is shared with whoever holds this slot. */
function sharersWith(db: Database, slot: string): ReadonlySet<string> {
  const owners = db.prepare(
    `SELECT n.owner FROM human_note_people p JOIN human_notes n ON n.id = p.note_id
      WHERE p.person = ? AND n.deleted_at IS NULL AND n.owner IS NOT NULL`,
  ).pluck().all(slot) as string[]
  return new Set(owners.flatMap((owner) => memberIdOf(owner) ?? []))
}

/** The member a note belongs to, or undefined for one of an instance owner's. */
const memberOwning = (db: Database, owner: string): string | undefined => (isInstanceOwner(db, owner) ? undefined : memberIdOf(owner))

/** The accounts on the boards a member is on, and whoever shares a note with them now. */
const knownTo = (db: Database, userId: string, slot: string): ReadonlySet<string> => new Set([
  ...boardsOf(db, userId).flatMap((department) => listGrantsForBoard(db, department).map((grant) => grant.userId)),
  ...sharersWith(db, slot),
])

/**
 * The accounts that may be picked for a note of this owner's, whether or not they have it already. Never a disabled one,
 * nor one that stands for the owner. An instance owner picks from every account, as they see them all. A member picks from
 * the people they already see, and the operator.
 */
export function mayBeGivenBy(db: Database, owner: string): UserRecord[] {
  const member = memberOwning(db, owner)
  const known = member ? knownTo(db, member, owner) : undefined
  return listUsers(db).filter((user) => user.status === "active" && !personSlots(db, user.id).includes(owner)
    && (!known || known.has(user.id) || accountStandsForOperator(db, user.id)))
}

/** What tells this account from another of its name, made of what the owner can see already. */
function lineFor(db: Database, owner: string, userId: string): string | undefined {
  const member = memberOwning(db, owner)
  if (!member) return getUserById(db, userId)?.email
  const theirs = new Set(boardsOf(db, userId))
  // The boards both are on, and never one of theirs that the member is not.
  const both = boardsOf(db, member).filter((department) => theirs.has(department))
  if (both.length) return `on ${both.map((department) => departmentRecord(department).definition?.displayName ?? department).join(", ")}`
  if (accountStandsForOperator(db, userId)) return "owner of this workspace"
  return sharersWith(db, owner).has(userId) ? "shares a note with you" : undefined
}

export interface Apart {
  /** The second line under a name that somebody else listed or offered has too. */
  hint?: string
  /** A member's only: the line is the same as well, so there is no telling which is which. */
  alike?: true
}

/** A name as it looks: how a letter is stored, which spaces and how many, and what is not seen do not make it another. */
const compared = (name: string): string =>
  name.normalize("NFKC").replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, "").replace(/\s+/g, " ").trim().toLocaleLowerCase()

/** What is said under each name that is not the only one of it, by account. Nothing for a name that is. */
export function toldApart(db: Database, owner: string, named: ReadonlyArray<{ id: string; name: string }>): ReadonlyMap<string, Apart> {
  const byName = new Map<string, string[]>()
  for (const { id, name } of named) byName.set(compared(name), [...byName.get(compared(name)) ?? [], id])
  const told = new Map<string, Apart>()
  for (const ids of [...byName.values()].filter((same) => same.length > 1)) {
    const lines = ids.map((id) => lineFor(db, owner, id))
    ids.forEach((id, at) => {
      const hint = lines[at]
      const alike = memberOwning(db, owner) !== undefined && lines.filter((line) => line === hint).length > 1
      told.set(id, { ...(hint ? { hint } : {}), ...(alike ? { alike: true as const } : {}) })
    })
  }
  return told
}
