/**
 * A copy of a note for whoever may read it (specs/025-notes-canvas, contracts/gateway.md): theirs, holding what the note
 * holds now and the files that is shown with, and nothing of what it held before, its history, whom it is shared with or
 * who was stopped in it.
 */
import { json, notFound } from "../../gateway/route-helpers.js"
import { logger } from "../../shared/logger.js"
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js"
import { tellNoteChanged } from "./events.js"
import { copyNoteFiles, isNoRoom } from "./files.js"
import { contentOfNote, copyOfNote, type Refusal } from "./live.js"
import { addNote, isDeleted, markCopied, markCopying } from "./note-rows.js"
import { dropCopy } from "./purge.js"
import { access, answerNote, holding, listed, mayEdit, refused, whileDeleted, writer, type Ask, type NoteAsk } from "./route-ask.js"

const mayCopy = (ask: NoteAsk) => (): boolean => access(ask) !== "none" && !isDeleted(ask.gateway.db, ask.noteId)

/**
 * The new note's row. It is open to the company's agents only where the note was, and then only as the operator's new notes
 * are: a copy never shows agents what they could not read before.
 */
function newRow(ask: NoteAsk): string {
  const slots = ask.slots()
  const owner = slots.includes(OPERATOR_ASSIGNEE) ? OPERATOR_ASSIGNEE : writer(ask)
  const held = access(ask)
  const of = listed(ask, ask.noteId, held)
  return addNote(ask.gateway.db, {
    owner, title: of.title, folder: held === "owner" ? of.folder : "",
    open: owner === OPERATOR_ASSIGNEE && !of.closedToAgents,
  })
}

export interface Filling {
  /** Adds the new note's row. */
  row: () => string
  /** Gives the new note its files. */
  files: (to: string) => Promise<void>
  /** The new note's document. */
  state: Uint8Array
  /** Whether it may still be made, asked as it is written. */
  may: () => boolean
}

/** Writes the content and its files into the new note. Why it did not, or nothing. */
async function fill(to: NoteAsk, { files, state, may }: Filling): Promise<Refusal | undefined> {
  await files(to.noteId)
  const by = { person: writer(to) }
  return holding(to, async (note) => {
    // What is being copied can be taken back while this waits.
    const written = await note.write(by, contentOfNote(state), () => mayEdit(to) && may(), "made")
    if ("refused" in written) return written.refused
    // If the words cannot be read now they are when the note is next open.
    await note.recordFiles(by)
    return undefined
  })
}

/** Makes a new note that holds all of what is given, and leaves nothing of it where that fails. */
export async function makeWhole(ask: Ask, filling: Filling): Promise<void> {
  const { db, home, notes, emit } = ask.gateway
  const to = db.transaction((): NoteAsk => {
    const noteId = filling.row()
    markCopying(db, noteId)
    return { ...ask, noteId }
  }).immediate()
  let made = false
  try {
    const why = await fill(to, filling)
    if (why) return refused(ask.res, why)
    // A copy left marked is cleared at the next start, so one whose mark cannot be taken off is not made.
    markCopied(db, to.noteId)
    made = true
  } catch (error) {
    if (!isNoRoom(error)) throw error
    logger.error(`A note was not copied: there is no room on the disk`)
    return json(ask.res, { error: "There is no room on the disk for a copy of this note" }, 507)
  } finally {
    if (!made) {
      notes().discard(to.noteId)
      dropCopy(db, home, to.noteId)
    }
  }
  tellNoteChanged(emit, to.noteId, "made")
  answerNote(to, 201)
}

export async function copy(ask: NoteAsk): Promise<void> {
  if (isDeleted(ask.gateway.db, ask.noteId)) return whileDeleted(ask.res)
  const read = await holding(ask, (note) => note.read({ person: writer(ask) }, copyOfNote(), mayCopy(ask)))
  if ("refused" in read) return refused(ask.res, read.refused)
  if (!mayCopy(ask)()) return notFound(ask.res)
  const { db, home } = ask.gateway
  const { state, files } = read.result
  return makeWhole(ask, {
    row: () => newRow(ask),
    files: (to) => copyNoteFiles(db, home, { from: ask.noteId, to, sources: files }),
    state,
    may: mayCopy(ask),
  })
}
