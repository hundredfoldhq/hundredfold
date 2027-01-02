/**
 * What an editor leaves behind for the next one over the same note, so that showing it as a canvas and back keeps what
 * can be undone. Nothing of the editor is imported here: the screen holds a note before the editor is fetched.
 */
import type * as Y from 'yjs'
import type { openWorkspace } from './workspace'

type Opened = ReturnType<typeof openWorkspace>

const held = new Map<Y.Doc, { holders: number; left?: Opened }>()

/** Keeps the note's history from one editor to the next until the returned function is called. */
export function holdHistory(doc: Y.Doc): () => void {
  const one = held.get(doc) ?? { holders: 0 }
  held.set(doc, one)
  one.holders++
  return () => {
    if (--one.holders) return
    held.delete(doc)
    one.left?.close()
  }
}

/** What the editor before left, where there was one. */
export function takeHeld(doc: Y.Doc): Opened | undefined {
  const one = held.get(doc)
  const left = one?.left
  if (one) one.left = undefined
  return left
}

/** Leaves it for the next editor, or closes it where nobody holds the note. */
export function putAway(doc: Y.Doc, workspace: Opened): void {
  const one = held.get(doc)
  if (!one || one.left) return workspace.close()
  // What is done next is a step of its own.
  workspace.store.history.undoManager.stopCapturing()
  one.left = workspace
}
