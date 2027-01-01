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

interface Records {
  target: readonly Uint8Array[]
  later: readonly Uint8Array[]
  earlier: readonly Uint8Array[]
}

/** What a record did, where that is one thing that several records can be taken back for together. */
function sortOf({ steps, copies, replaced, returned, gone, carried, stated }: ChangeRecord): string | undefined {
  if (copies.length || replaced.length || returned.was.length || gone?.length || carried?.length || stated) return undefined
  const more = steps.some((step) => step.removed.length || step.moves.length || step.values.length || step.marks.length)
  const out = steps.some((step) => step.cuts.length)
  const into = steps.some((step) => step.puts.length || step.added.length)
  return more || out === into ? undefined : out ? "out" : "into"
}

/** How much one record may hold that was made of several, far under what may be taken back at once. */
const TOGETHER = 2_000

const holds = ({ steps }: ChangeRecord): number =>
  steps.reduce((sum, { added, cuts, puts }) =>
    sum + added.length + cuts.length + puts.reduce((length, [, , one]) => length + one, 0), 0)

/**
 * `records`, the newest first, with those next to each other that only put characters or blocks in, or only took
 * characters out, as one record with the steps of all of them. It is taken back as they are one by one, and each one
 * read by itself would read the whole note.
 */
export function together(records: readonly ChangeRecord[]): ChangeRecord[] {
  const joined: { sort: string | undefined; size: number; record: ChangeRecord }[] = []
  for (const record of [...records].reverse()) {
    const [sort, size, last] = [sortOf(record), holds(record), joined.at(-1)]
    if (sort && last?.sort === sort && last.size + size <= TOGETHER) {
      last.size += size
      const { steps, returned } = last.record
      // Without what was there before: taken back by the rules, which for these ends the same.
      last.record = { version: 1, steps: [...steps, ...record.steps], copies: [], replaced: [], returned }
    } else {
      joined.push({ sort, size, record })
    }
  }
  return joined.map((one) => one.record).reverse()
}

const read = (records: readonly Uint8Array[]): ChangeRecord[] => records.flatMap((data) => unpack(data) ?? [])

/**
 * `target` is the change's records, the newest first: more than one where it was left by a stop as what its updates did,
 * some of them joined. `later` is every other record made since the first of them, and `earlier` the traces of those made before. A change
 * one of whose records cannot be read is not undone at all. Where the taking back itself gives up, the note has not been
 * touched: it is refused as `large`.
 */
export function undoRecords(
  doc: NoteDoc, { target, later, earlier }: Records, log: Log,
): Undone | { refused: Refusal } | { gap: true } {
  const written = read(target)
  if (written.length !== target.length) return { refused: "unreadable" }
  const own = together(written)
  const others = read(later)
  // One of these that cannot be read costs only knowing that words are in the note again.
  const before = read(earlier)
  // Without one of those, what became of the change's words cannot be known.
  if (others.length !== later.length) return { gap: true }
  const records: ChangeRecord[] = []
  const left = new Map<string, Left>()
  let exact = true
  const takeBack = (copy: Y.Doc): void => {
    own.forEach((record, i) => {
      // Those of the change made after this one are later too, and so is what was done in taking them back.
      const since = [...others, ...own.slice(0, i).reverse(), ...records]
      const undone = undoChange(copy, record, since, {}, before)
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
