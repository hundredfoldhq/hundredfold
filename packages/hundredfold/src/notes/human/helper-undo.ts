/** Takes a change back, by its records (`changes.ts`), and lets what that wrote into the note as one write. */
import type * as Y from "yjs"
import { undoChange } from "./changes.js"
import type { ChangeRecord, Left } from "./change-types.js"
import type { Log, NoteDoc } from "./helper-note.js"
import type { Refusal } from "./live-types.js"
import { unpack } from "./record-codec.js"

export interface Undone {
  made: Uint8Array[]
  /** What each record's undo did, in the order they were made. */
  records: ChangeRecord[]
  left: Left[]
  /** Everything was put back as it was. */
  exact: boolean
}

const read = (records: readonly Uint8Array[]): ChangeRecord[] => records.flatMap((data) => unpack(data) ?? [])

/**
 * `target` is the change's records, the newest first: more than one where it was left by a stop as what each of its updates
 * did. `later` is every other record made since the first of them. A change one of whose records cannot be read is not
 * undone at all. Where the taking back itself gives up, the note has not been touched: it is refused as `large`.
 */
export function undoRecords(
  doc: NoteDoc, target: readonly Uint8Array[], later: readonly Uint8Array[], log: Log,
): Undone | { refused: Refusal } | { gap: true } {
  const own = read(target)
  if (own.length !== target.length) return { refused: "unreadable" }
  const others = read(later)
  // Without one of those, what became of the change's words cannot be known.
  if (others.length !== later.length) return { gap: true }
  const records: ChangeRecord[] = []
  const left = new Map<string, Left>()
  let exact = true
  const takeBack = (copy: Y.Doc): void => {
    own.forEach((record, i) => {
      // Those of the change made after this one are later too, and so is what was done in taking them back.
      const since = [...others, ...own.slice(0, i).reverse(), ...records]
      const undone = undoChange(copy, record, since, {})
      records.push(undone.record)
      for (const one of undone.left) left.set(`${one.block} ${one.what}`, one)
      exact &&= undone.exact
    })
  }
  let gaveUp = false
  let admitted
  try {
    // Never refused for size: it takes back what the note was given.
    ;({ admitted } = doc.commit({ unbounded: true }, (copy) => {
      try {
        takeBack(copy)
      } catch (error) {
        gaveUp = true
        throw error
      }
    }, true))
  } catch (error) {
    // What was written was a copy.
    if (!gaveUp) throw error
    log(`A change could not be taken back: ${String(error)}`)
    return { refused: "large" }
  }
  if (!("made" in admitted)) return { refused: "refused" in admitted ? admitted.refused : "unreadable" }
  return { made: admitted.made, records, left: [...left.values()], exact }
}
