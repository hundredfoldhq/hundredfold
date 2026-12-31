/**
 * Yjs merges edits that do not fit together: two people who move blocks into each other leave a loop, and there are
 * other ways to a tree with a block listed twice, missing or listed by nobody. Nothing here can be trusted to end or
 * to be right on one, so such a note is neither read nor saved. The gateway repairs it, not this module.
 */
import type * as Y from "yjs"
import { findBreaks } from "../repair.js"

/** The note's blocks do not form a tree just now. Nothing was done. */
export class BrokenNoteError extends Error {
  constructor() {
    super("the note is being put right after two changes that did not fit: try again in a moment")
    this.name = "BrokenNoteError"
  }
}

export function assertSound(doc: Y.Doc): void {
  if (findBreaks(doc).length) throw new BrokenNoteError()
}
