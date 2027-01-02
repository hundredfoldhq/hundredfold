/**
 * Tells what a change of an account means for notes (specs/025-notes-canvas: data-model.md, "States of a note"): who has
 * lost a note and who can read it now, so that open pages, the line under the title and the sidebar are right at once. It
 * goes by the one watch of account changes, and compares who may read each note before the write and after it, so that it
 * has no rule of its own (access.ts).
 */
import type { Database } from "better-sqlite3"
import { watchAccessWrites } from "../../accounts/board-members.js"
import { operatorMode } from "../../calendar/operator-mode.js"
import { personSlots, type Reader } from "../../calendar/privacy/readable.js"
import type { GatewayEmit } from "../../shared/gateway-events.js"
import { memberIdentity } from "../../work-items/member-identity.js"
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js"
import { isInstanceOwner, reachableNotes } from "./access.js"
import { HUMAN_NOTES_CHANGED, tellNoteChanged } from "./events.js"
import type { LiveNotes } from "./live-types.js"
import { clearPurged } from "./purge.js"

interface Standing {
  /** The accounts that may read it, as person slots. */
  readers: string[]
  /** Everything about the note that an account change can alter for somebody looking at it. */
  told: string[]
}

/** Every note there is, as it stands. */
function standing(db: Database): Map<string, Standing> {
  const notes = db.prepare("SELECT id, owner, open_to_company AS open FROM human_notes WHERE purged_at IS NULL")
    .all() as { id: string; owner: string | null; open: number }[]
  const owners = new Map<string | null, boolean>()
  const ofOwner = (owner: string | null): boolean => {
    let is = owners.get(owner)
    if (is === undefined) owners.set(owner, is = isInstanceOwner(db, owner))
    return is
  }
  // Until somebody is confirmed, a browser with no account opens the operator's notes, and their readers are told so.
  const confirmed = String(operatorMode(db).closed)
  const held = new Map<string, Standing>(notes.map(({ id, owner, open }) => [id, {
    readers: [],
    told: [owner === OPERATOR_ASSIGNEE ? confirmed : "", String(owner), String(open === 1 && ofOwner(owner))],
  }]))
  const accounts = db.prepare("SELECT id, display_name AS name FROM users ORDER BY id").all() as { id: string; name: string }[]
  for (const { id: userId, name } of accounts) {
    const slot = memberIdentity(userId)
    for (const { id, access } of reachableNotes(db, { kind: "person", slots: personSlots(db, userId) })) {
      const note = held.get(id)
      if (!note) continue
      note.readers.push(slot)
      note.told.push(`${slot} ${access} ${name}`)
    }
  }
  return held
}

/** The open sockets of the operator's app. A member's are read by their own account alone, which the event covers. */
export interface AppSockets<Socket> {
  sockets: () => Iterable<Socket>
  /** Who the socket is read by as things stand when asked. */
  readerOf: (socket: Socket) => (() => Reader) | undefined
  send: (socket: Socket, text: string) => void
}

const slotsOf = (reader: (() => Reader) | undefined): readonly string[] => {
  const who = reader?.()
  return who?.kind === "person" ? who.slots : []
}

/**
 * Tells a socket that a write leaves with no reader that what it had is gone. The event is judged on who reads a socket
 * now, so this is decided by who read it before.
 */
function lettingGo<Socket>(db: Database, { sockets, readerOf, send }: AppSockets<Socket>): () => void {
  const reached = new Map<string, string[]>()
  const held = [...sockets()].flatMap((socket) => {
    const slots = slotsOf(readerOf(socket))
    if (slots.length === 0) return []
    const who = slots.join("\n")
    let ids = reached.get(who)
    if (!ids) reached.set(who, ids = reachableNotes(db, { kind: "person", slots: [...slots] }).map((note) => note.id))
    return [{ socket, ids }]
  })
  return () => {
    for (const { socket, ids } of held) {
      if (slotsOf(readerOf(socket)).length > 0) continue
      for (const id of ids) send(socket, JSON.stringify({ event: HUMAN_NOTES_CHANGED, payload: { id, action: "gone" }, ts: Date.now() }))
    }
  }
}

export interface NotesWatching<Socket> extends AppSockets<Socket> {
  home: string
  emit: GatewayEmit
  /** The gateway's live notes, if any has been opened. */
  notes: () => LiveNotes | undefined
}

/** Answers with the way to stop. */
export function watchNotesOfAccounts<Socket>({ home, emit, notes, ...app }: NotesWatching<Socket>): () => void {
  return watchAccessWrites((db) => {
    const before = standing(db)
    const letGo = lettingGo(db, app)
    return () => {
      const after = standing(db)
      for (const [id, was] of before) {
        const now = after.get(id)
        if (!now) {
          // Its pages are judged first, each closed for what is true of whoever is at it, before the note is let go.
          tellNoteChanged(emit, id, "purged", was.readers)
          clearPurged({ db, home, notes: notes() }, id)
        } else if (now.told.join("\n") !== was.told.join("\n")) {
          tellNoteChanged(emit, id, "updated", was.readers.filter((reader) => !now.readers.includes(reader)))
        }
      }
      letGo()
    }
  })
}
