/**
 * Sharing a note (specs/025-notes-canvas: FR-030, FR-036, contracts/gateway.md): the owner gives a person with an account
 * the right to read or edit it, changes that, and takes it back. Access is given only through the note's `cut`, which says
 * from when its history is theirs. Taking it away waits for nothing.
 */
import { badRequest, json, notFound } from "../../gateway/route-helpers.js"
import { personSlots } from "../../calendar/privacy/readable.js"
import { memberIdentity } from "../../work-items/member-identity.js"
import { mayActOnNote } from "./access.js"
import { tellNoteChanged } from "./events.js"
import type { Refusal } from "./live.js"
import { addPerson, isDeleted, nameOfWriter, peopleOf, removePerson, setRole, type ShareRole } from "./note-rows.js"
import {
  access, fields, holding, listed, refused, refusedAction, whileDeleted, writer, type NoteAsk,
} from "./route-ask.js"
import { mayBeGivenBy, toldApart } from "./share-who.js"

/**
 * The shares asked for and not yet made. Whatever is asked of the same person afterwards takes this away, so that access
 * taken back while a share waits for the note is not then given.
 */
const pending = new Map<string, symbol>()

const keyOf = ({ noteId }: NoteAsk, person: string): string => `${noteId} ${person}`

const ownerOf = ({ gateway: { db }, noteId }: NoteAsk): string | null =>
  db.prepare("SELECT owner FROM human_notes WHERE id = ?").pluck().get(noteId) as string | null

const ownsIt = (ask: NoteAsk, userId: string): boolean => {
  const owner = ownerOf(ask)
  return owner !== null && personSlots(ask.gateway.db, userId).includes(owner)
}

/** The accounts the note's owner may pick from now (share-who.ts). */
function pickable(ask: NoteAsk): ReturnType<typeof mayBeGivenBy> {
  const owner = ownerOf(ask)
  return owner === null ? [] : mayBeGivenBy(ask.gateway.db, owner)
}

/** Who has the note and who else could, as its owner is shown them. */
function shownTo(ask: NoteAsk) {
  const { db, operatorName } = ask.gateway
  const people = peopleOf(db, ask.noteId, operatorName)
  const have = new Set(people.map((one) => one.id))
  const others = pickable(ask).filter((user) => !have.has(user.id))
    .map((user) => ({ id: user.id, name: nameOfWriter(db, memberIdentity(user.id), operatorName) }))
  const owner = ownerOf(ask)
  const apart = owner === null ? undefined : toldApart(db, owner, [...people, ...others])
  const told = <T extends { id: string }>(one: T) => ({ ...one, ...apart?.get(one.id) })
  return { people: people.map(told), others: others.map(told) }
}

/** Whether the owner may pick them: "alike" where they cannot be told from somebody else of their name. */
function mayPick(ask: NoteAsk, userId: string): "yes" | "no" | "alike" {
  if (!pickable(ask).some((user) => user.id === userId)) return "no"
  return shownTo(ask).others.find((one) => one.id === userId)?.alike ? "alike" : "yes"
}

const ALIKE = "Someone else has the same name and boards. Ask an owner to change one of the names."

/** What was true when it was asked for, asked again as the access is given. */
const stillToGive = (ask: NoteAsk, userId: string): boolean => {
  const { gateway, req, noteId } = ask
  return mayActOnNote(gateway.db, { ...gateway, req }, noteId, "share") && !isDeleted(gateway.db, noteId) && mayPick(ask, userId) === "yes"
}

const hasIt = ({ gateway: { db }, noteId }: NoteAsk, person: string): boolean =>
  db.prepare("SELECT 1 FROM human_note_people WHERE note_id = ? AND person = ?").get(noteId, person) !== undefined

/** Why it was not given. `overtaken`: what it rested on changed while it waited for the note. */
async function give(ask: NoteAsk, userId: string, role: ShareRole): Promise<Refusal | "overtaken" | undefined> {
  const person = memberIdentity(userId)
  const key = keyOf(ask, person)
  const mine = Symbol()
  pending.set(key, mine)
  let given = false
  try {
    const cut = await holding(ask, (note) => note.cut({ person: writer(ask) }, (since) => {
      if (pending.get(key) !== mine || !stillToGive(ask, userId)) return
      addPerson(ask.gateway.db, ask.noteId, person, role, since)
      given = true
    }))
    if ("refused" in cut) return cut.refused
    // A share asked for since this one answers for itself, and may already have given it.
    const later = pending.has(key) && pending.get(key) !== mine
    return given || later || hasIt(ask, person) ? undefined : "overtaken"
  } finally {
    if (pending.get(key) === mine) pending.delete(key)
  }
}

function notShared({ res }: NoteAsk, why: Refusal | "overtaken"): void {
  if (why === "overtaken") {
    const error = "The note was not shared with them, as something changed while this waited. "
      + "Check who has it, and share it again if you still want to."
    return json(res, { error }, 409)
  }
  if (why !== "closed") return refused(res, why)
  const error = "This note cannot be opened just now, so it cannot be shared yet. "
    + "Restore an earlier version from its history, or try again later."
  json(res, { error, refused: why }, 422)
}

/** The note, and who has it now. */
function answerShared(ask: NoteAsk): void {
  const held = access(ask)
  if (held === "none") return notFound(ask.res)
  const { db, operatorName } = ask.gateway
  const people = held === "owner" ? { people: peopleOf(db, ask.noteId, operatorName) } : {}
  json(ask.res, { note: listed(ask, ask.noteId, held), ...people })
}

/**
 * Who has the note, and who else has an account to give it to, for the owner's share dialog. Asked by the same rule as
 * sharing itself, and told by name alone.
 */
export function sharing(ask: NoteAsk): void {
  if (refusedAction(ask, "share")) return
  json(ask.res, shownTo(ask))
}

const roleFrom = (value: unknown): ShareRole | null => (value === "read" || value === "edit" ? value : null)

/** Why the note may not be shared with them, once that is answered. */
function mayNotShare(ask: NoteAsk, userId: string): boolean {
  if (access(ask) === "none") notFound(ask.res)
  else if (refusedAction(ask, "share")) return true
  else if (isDeleted(ask.gateway.db, ask.noteId)) whileDeleted(ask.res)
  // What somebody who has it already may do with it can always be changed.
  else if (hasIt(ask, memberIdentity(userId))) return false
  else if (ownsIt(ask, userId)) json(ask.res, { error: "This is the note's owner, who has it already" }, 409)
  else return mayNotPick(ask, userId)
  return true
}

function mayNotPick(ask: NoteAsk, userId: string): boolean {
  const may = mayPick(ask, userId)
  // An account the owner is not offered is answered exactly as one that is not there.
  if (may === "no") json(ask.res, { error: "There is no such person" }, 404)
  else if (may === "alike") json(ask.res, { error: ALIKE }, 409)
  return may !== "yes"
}

export async function share(ask: NoteAsk, userId: string): Promise<void> {
  const body = await fields(ask)
  if (!body || mayNotShare(ask, userId)) return
  const role = roleFrom(body.role)
  if (!role) return badRequest(ask.res, 'role is "read" or "edit"')
  const person = memberIdentity(userId)
  pending.delete(keyOf(ask, person))
  // Somebody who has it already keeps the history they have had, whatever they may now do with it.
  if (!setRole(ask.gateway.db, ask.noteId, person, role)) {
    const why = await give(ask, userId, role)
    if (why) return notShared(ask, why)
  }
  tellNoteChanged(ask.gateway.emit, ask.noteId, "updated")
  answerShared(ask)
}

export function unshare(ask: NoteAsk, userId: string): void {
  if (refusedAction(ask, "share")) return
  const person = memberIdentity(userId)
  pending.delete(keyOf(ask, person))
  // Who is told that the note is gone is only somebody who had it.
  if (removePerson(ask.gateway.db, ask.noteId, person)) tellNoteChanged(ask.gateway.emit, ask.noteId, "updated", [person])
  answerShared(ask)
}
