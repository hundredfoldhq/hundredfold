/** How much work a record is to take back, from what is in it: known before anything is read from the note. */
import type { ChangeRecord, Snap, Step, ValueChange } from "./change-types.js"

/** A long stretch of characters counts for what it holds. */
const stretch = (length: number): number => 1 + (length >> 6)

function held(snap: Snap): number {
  if (snap.kind === "json") return 0
  if (snap.kind === "map") return snap.entries.reduce((sum, [, value]) => sum + 1 + held(value), 0)
  return snap.runs.reduce((sum, [, , items]) => {
    if (typeof items === "string") return sum + stretch(items.length)
    return items.reduce((inside, item) => inside + 1 + held(item), sum)
  }, 0)
}

/** A block to be moved is looked for, taken out and listed again. */
const MOVE = 8

const copied = ({ copies }: ChangeRecord): number => copies.reduce((sum, [, , , , length]) => sum + stretch(length), 0)

/** What the change made: the blocks it added, what it put in, and the copies. */
function madeIn(record: ChangeRecord): number {
  let size = copied(record)
  for (const step of record.steps) {
    for (const { snap } of step.added) size += 1 + held(snap)
    for (const [, , length] of step.puts) size += stretch(length)
  }
  return size
}

const value = ({ before, after }: ValueChange): number =>
  1 + (before ? held(before) : 0) + (after ? held(after) : 0)

function inStep({ removed, added, values, cuts, puts, marks, moves }: Step): number {
  let size = moves.length * MOVE
  for (const { snap } of [...removed, ...added]) size += 1 + held(snap)
  for (const one of values) size += value(one)
  for (const { runs } of cuts) size += held({ kind: "text", runs })
  for (const [, , length] of puts) size += stretch(length)
  for (const { spans } of marks) for (const [, , length] of spans) size += stretch(length)
  return size
}

const stepsIn = (record: ChangeRecord): number =>
  record.steps.reduce((sum, step) => sum + inStep(step), copied(record))

/** What one record may hold and still be taken back. */
export const UNDO_SIZE = 125_000

/**
 * Finding out what has become of what a change made takes this many times as long as putting back what it removed.
 * That is done where somebody else has been at what the change altered, so that it is not simply put back.
 */
const LOOKING = 6

/** Taking a change back would take too long. Nothing has been written. */
export class UndoTooLarge extends Error {
  override name = "UndoTooLarge"
}

/**
 * Throws where `record` is too large to take back, counted from what it and the records made since hold. `asItWas`
 * says that what it altered can be put back as it was; left out, that is not known yet.
 */
export function refuseLarge(record: ChangeRecord, later: readonly ChangeRecord[], asItWas = true): void {
  const size = later.reduce((sum, one) => sum + copied(one), stepsIn(record))
  if (size + (asItWas ? 0 : LOOKING * madeIn(record)) > UNDO_SIZE) {
    throw new UndoTooLarge("This change is too large to take back")
  }
}
