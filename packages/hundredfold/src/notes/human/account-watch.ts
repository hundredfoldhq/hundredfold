/**
 * Tells what a change of an account means for notes (specs/025-notes-canvas: data-model.md, "States of a note"): who has
 * lost a note and who can read it now, so that open pages, the line under the title and the sidebar are right at once. It
 * goes by the one watch of account changes, and compares who may read each note before the write and after it, so that it
 * has no rule of its own (access.ts).
 */
import type { Database } from "better-sqlite3"
import { watchAccessWrites } from "../../accounts/board-members.js"
import { operatorMode } from "../../calendar/operator-mode.js"
import { personSlots } from "../../calendar/privacy/readable.js"
import type { GatewayEmit } from "../../shared/gateway-events.js"
import { memberIdentity } from "../../work-items/member-identity.js"
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js"
import { isInstanceOwner, reachableNotes } from "./access.js"
import { tellNoteChanged } from "./events.js"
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

export interface NotesWatching {
  home: string
  emit: GatewayEmit
  /** The gateway's live notes, if any has been opened. */
  notes: () => LiveNotes | undefined
}

/** Answers with the way to stop. */
export function watchNotesOfAccounts({ home, emit, notes }: NotesWatching): () => void {
  return watchAccessWrites((db) => {
    const before = standing(db)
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
    }
  })
}
