// A note's tab that is behind another is not drawn, so its editor is gone while its last save may still be on its way.
// Saves are sent and followed here, so the next editor of that note waits for them instead of racing them.
import { api } from "@/lib/api"
import { clearNoteDraft, loadNoteDraft, persistNoteDraft } from "./note-content"
import type { NoteDocument } from "./types"

export interface NoteText {
  title: string
  body: string
}

/** What a save wrote, and the revision that made. */
interface NoteSave extends NoteText {
  revision: string
}

const onTheWay = new Map<string, Promise<NoteSave | null>>()

export const sameText = (a: NoteText, b: NoteText): boolean => a.title === b.title && a.body === b.body

export const isSaving = (path: string): boolean => onTheWay.has(path)

/** The stored draft is done with if it holds what was sent; words typed since stay, on the revision just made. */
function settleDraft(path: string, sent: NoteText, revision: string): void {
  const stored = loadNoteDraft(path)
  if (!stored) return
  if (sameText(stored, sent)) clearNoteDraft(path)
  else persistNoteDraft(path, { ...stored, baseRevision: revision })
}

export function sendNoteSave(path: string, from: string, { title, body }: NoteText): Promise<NoteDocument> {
  const request = api.updateNote({ path, expectedRevision: from, title, body }).then(({ note }) => {
    settleDraft(path, { title, body }, note.revision)
    return note
  })
  const outcome = request.then((note) => ({ revision: note.revision, title, body }), () => null)
  onTheWay.set(path, outcome)
  void outcome.then(() => { if (onTheWay.get(path) === outcome) onTheWay.delete(path) })
  return request
}

/**
 * Waits out the saves on their way and answers the last that landed. Only this note's own editors send them, so a draft
 * picked up meanwhile carries on from the revision it made.
 */
export async function afterSaves(path: string): Promise<NoteSave | null> {
  let landed: NoteSave | null = null
  for (let save = onTheWay.get(path); save; save = onTheWay.get(path)) {
    const done = await save
    if (!done) break
    landed = done
  }
  return landed
}
