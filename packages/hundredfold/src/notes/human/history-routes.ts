/**
 * A note's history over HTTP (specs/025-notes-canvas: FR-008, FR-017, contracts/gateway.md): what changed, taking a change
 * back, its versions, restoring one, and dismissing late words. Every reading is told from when the asker has had the
 * note (`historyFrom`), and what is older is answered as what does not exist.
 */
import { json, notFound } from "../../gateway/route-helpers.js"
import { holdsOwnerRole, Visibility } from "../../calendar/privacy/readable.js"
import { canReadSession } from "../../calendar/privacy/session-access.js"
import { ownChatOf } from "../../accounts/member-chat-access.js"
import { getSession } from "../../sessions/registry.js"
import { memberIdOf } from "../../work-items/member-identity.js"
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js"
import { historyFrom, operatorShared } from "./access.js"
import type { ChangeEntry, NotUndone, Refusal, Undid } from "./live-types.js"
import { isDeleted, nameOfWriter } from "./note-rows.js"
import { access, holding, mayEdit, mayNotWrite, refused, writer, type NoteAsk } from "./route-ask.js"

const since = ({ gateway: { db }, slots, noteId }: NoteAsk): string | undefined => historyFrom(db, slots(), noteId)

/** Asked again after whatever was waited for: still allowed, and still from the same point on. */
const still = (ask: NoteAsk, from: string, may: () => boolean) => (): boolean => may() && since(ask) === from

const mayRead = (ask: NoteAsk) => (): boolean => access(ask) !== "none"

const mayWrite = (ask: NoteAsk) => (): boolean => mayEdit(ask) && !isDeleted(ask.gateway.db, ask.noteId)

/** Which chats the asker may open, by today's rules for a person: a board member's own, and what an owner may read. */
function chatsOpenTo({ gateway: { db }, slots }: NoteAsk): (sessionId: string) => boolean {
  const held = slots()
  if (held.some((slot) => holdsOwnerRole(db, slot))) {
    const visibility = new Visibility(db, () => ({ kind: "person", slots: held }))
    return (id) => {
      const session = getSession(id)
      return session !== undefined && canReadSession(visibility, session)
    }
  }
  const member = held.map(memberIdOf).find((id) => id !== undefined)
  return (id) => member !== undefined && ownChatOf(db, member, id) !== undefined
}

/** A change as a page is told of it: who by name and whether that is the reader, and the chat only to somebody who may open it. */
function shown(ask: NoteAsk): (entry: ChangeEntry) => object {
  const { db, operatorName } = ask.gateway
  const opens = chatsOpenTo(ask)
  const shared = operatorShared(db)
  const own = (by: string): boolean => ask.slots().includes(by) && !(shared && by === OPERATOR_ASSIGNEE)
  return ({ by, sessionId, ...entry }) => {
    if (sessionId === null) return { ...entry, by: nameOfWriter(db, by, operatorName), agent: false, ...(own(by) ? { you: true } : {}) }
    const name = by === "unrecorded" ? "An agent" : by
    return { ...entry, by: name, agent: true, ...(opens(sessionId) ? { sessionId } : {}) }
  }
}

export async function changes(ask: NoteAsk): Promise<void> {
  const from = since(ask)
  if (from === undefined) return notFound(ask.res)
  const list = await holding(ask, async (note) => note.changes(still(ask, from, mayRead(ask)), from))
  if (!list) return notFound(ask.res)
  json(ask.res, { changes: list.map(shown(ask)) })
}

export async function versions(ask: NoteAsk): Promise<void> {
  const from = since(ask)
  if (from === undefined) return notFound(ask.res)
  const list = await holding(ask, async (note) => note.versions(still(ask, from, mayRead(ask)), from))
  if (!list) return notFound(ask.res)
  json(ask.res, { versions: list })
}

export async function version(ask: NoteAsk, versionId: string): Promise<void> {
  const from = since(ask)
  if (from === undefined) return notFound(ask.res)
  const seen = await holding(ask, (note) => note.look(versionId, { person: writer(ask) }, still(ask, from, mayRead(ask)), from))
  if (!seen) return notFound(ask.res)
  // It holds the note's words, which no cache keeps (FR-032).
  ask.res.setHeader("Cache-Control", "no-store")
  json(ask.res, seen)
}

const WHY_NOT: Record<NotUndone["refused"], string> = {
  large: "This change is too big to take back at once.",
  unrecorded: "This change cannot be taken back, because part of the note's history since then was not recorded.",
}

/** Each with a code of its own. "large" is what a restore is refused with where the helper ended at it. */
const NOT_PUT_BACK: Partial<Record<Refusal, { code: string; error: string }>> = {
  large: { code: "version_not_restored", error: "This version could not be put back. Nothing was changed." },
  oversize: { code: "version_too_large", error: "This version is too large to put back." },
}

function answerTaken({ res }: NoteAsk, done: Undid | { refused: Refusal } | NotUndone | undefined): void {
  if (!done) return notFound(res)
  // A version is the way back instead, where there is one for this reader.
  if ("version" in done) {
    const way = done.version === null ? "There is no earlier version for you to restore." : "Restore the version from before it instead."
    return json(res, { error: `${WHY_NOT[done.refused]} ${way}`, refused: done.refused, version: done.version }, 409)
  }
  if ("refused" in done) return refused(res, done.refused)
  json(res, done)
}

export async function undo(ask: NoteAsk, changeId: string): Promise<void> {
  if (mayNotWrite(ask)) return
  const from = since(ask)
  if (from === undefined) return notFound(ask.res)
  answerTaken(ask, await holding(ask, (note) => note.undo(changeId, { person: writer(ask) }, still(ask, from, mayWrite(ask)), from)))
}

export async function restoreVersion(ask: NoteAsk, versionId: string): Promise<void> {
  if (mayNotWrite(ask)) return
  const from = since(ask)
  if (from === undefined) return notFound(ask.res)
  const done = await holding(ask, (note) => note.restore(versionId, { person: writer(ask) }, still(ask, from, mayWrite(ask)), from))
  const why = done && "refused" in done ? NOT_PUT_BACK[done.refused] : undefined
  if (why) return json(ask.res, why, 422)
  answerTaken(ask, done)
}

/** Only whoever typed them: to anybody else they are an id that names nothing. */
export async function dismiss(ask: NoteAsk, item: string): Promise<void> {
  const from = since(ask)
  const dismissed = from !== undefined && await holding(ask, async (note) =>
    ask.slots().some((person) => note.dismiss(item, { person }, mayRead(ask), from)))
  if (!dismissed) return notFound(ask.res)
  json(ask.res, { status: "dismissed" })
}
