/**
 * How much work a record is to take back, from what is in it: known before anything is read from the note. It is
 * taken back in one of two ways (`changes.ts`), which differ widely in what they cost, so each is counted its own way.
 * The counts are set so that the same number of units takes about as long by either.
 */
import { childrenIn } from "./change-record.js"
import type { ChangeRecord, Snap, Step } from "./change-types.js"

interface Counting {
  /** What characters that stand together count for. */
  chars(length: number): number
  /** What a whole block counts for beside what it holds. */
  block: number
  /** What each stretch of a text taken out, put in or reformatted counts for beside its characters. */
  stretch: number
  /** And each text that something was taken out of, or reformatted in. */
  text: number
  /**
   * What the change made counts for beside what it took out, which is what comes back. Less, as it is only taken out
   * again, and what a new block holds is counted both there and as put in.
   */
  made: number
  /** What a stretch the change copied counts for: each character of it is followed to where it is now. */
  copy(length: number): number
  /** What a reformatted stretch counts for, as a part of one taken out. */
  reformatted: number
  /** What a setting counts for, beside what it held and holds. */
  setting: number
  /** And a text that something was only put into, which is gone to by itself however little that was. */
  written: number
}

/** Put back as it was, a text goes in a run at a time. */
const AS_IT_WAS: Counting = {
  chars: (length) => 1 + (length >> 5),
  block: 1,
  stretch: 2,
  text: 9,
  made: 3 / 4,
  copy: (length) => length / 4,
  // As much as bringing it back: every text is gone to either way.
  reformatted: 1,
  setting: 3.5,
  written: 1.8,
}

/** Taken back by the rules, something is done for each character: where it is now, and what has become of it. */
const BY_RULES: Counting = {
  chars: (length) => length,
  block: 20,
  stretch: 10,
  text: 0,
  made: 0.35,
  copy: (length) => (length * 2) / 3,
  // Less to do than bringing it back, as it is still there.
  reformatted: 2 / 3,
  setting: 3.5,
  written: 1.9,
}

/** A block to be moved is looked for, taken out and listed again. */
const MOVE = 8

/** Each block keeps all those above it, which for blocks deep in one another is their depth squared. This many count for one. */
const ANCESTORS = 16

/**
 * Each stretch taken out of one text is looked for by itself when the rules put it back, through all of that text, so
 * that many scattered in one take the square of their number. This many of those squared count for one.
 */
const SCATTERED = 30

/**
 * What a stretch copied since the change counts for, beside a part for its length: each is read and followed.
 */
const FOLLOWED = 3

/** What one record may hold and still be taken back. */
export const UNDO_SIZE = 150_000

function held(snap: Snap, counting: Counting): number {
  if (snap.kind === "json") return 0
  if (snap.kind === "map") return snap.entries.reduce((sum, [, value]) => sum + 1 + held(value, counting), 0)
  return snap.runs.reduce((sum, [, , items]) => {
    if (typeof items === "string") return sum + counting.chars(items.length)
    return items.reduce((inside, item) => inside + 1 + held(item, counting), sum)
  }, 0)
}

const inSpans = (spans: readonly (readonly [number, number, number])[], { chars, stretch }: Counting): number =>
  spans.reduce((sum, [, , length]) => sum + stretch + chars(length), 0)

const copied = ({ copies }: ChangeRecord, of: (length: number) => number): number =>
  copies.reduce((sum, [, , , , length]) => sum + of(length), 0)

/** For the blocks above one that went from where it stood, which are kept with it. */
const above = ({ up }: { up?: string[] }): number => Math.floor((up?.length ?? 0) / ANCESTORS)

/** The blocks that come back, and those that are moved. */
function blocksIn({ removed, moves }: Step, counting: Counting): number {
  let size = moves.length * MOVE
  for (const one of removed) size += counting.block + held(one.snap, counting) + above(one)
  for (const one of moves) size += above(one)
  return size
}

/** What goes back into settings and texts, and what is reformatted. */
function wordsIn({ values, cuts, marks }: Step, counting: Counting): number {
  let size = 0
  for (const { before, after } of values) {
    size += counting.setting + (before ? held(before, counting) : 0) + (after ? held(after, counting) : 0)
  }
  for (const { runs } of cuts) size += counting.stretch + held({ kind: "text", runs }, counting)
  for (const { spans } of marks) size += counting.reformatted * (inSpans(spans, counting) + counting.text * spans.length)
  return size
}

/**
 * How many texts the change only wrote into. The ids it put in run on from one text to the next, so they do not say; the
 * state kept for putting it back as it was does, and without that the note is asked (`holding`). Those with something
 * taken out or reformatted are counted there.
 */
function writtenIn({ steps, before }: ChangeRecord, holding?: number): number {
  const texts = holding ??
    (before?.blocks ?? []).reduce((sum, { was, now }) => sum + (was && now ? now.sequences.length : 0), 0)
  const counted = steps.reduce((sum, { cuts, marks }) => {
    return marks.reduce((spans, mark) => spans + mark.spans.length, sum + cuts.length)
  }, 0)
  return Math.max(0, texts - counted)
}

/** What the change made: the blocks it added and what it put in. */
function madeIn(record: ChangeRecord, counting: Counting): number {
  let size = 0
  for (const { added, puts } of record.steps) {
    for (const { snap } of added) size += counting.block + held(snap, counting)
    size += inSpans(puts, counting)
  }
  return size
}

/** By block the change listed somewhere, where: in a block it added, or by a move. */
function listedBy({ steps }: ChangeRecord): Map<string, string> {
  const parents = new Map<string, string>()
  for (const { added, moves } of steps) {
    for (const { id, snap } of added) {
      for (const { child } of childrenIn(snap)) parents.set(child, id)
    }
    for (const { id, to } of moves) if (to) parents.set(id, to.parent)
  }
  return parents
}

/**
 * How deep the change left what it listed, all told. Taking it back records where each stood, with all above it,
 * which costs as the record of a removal does.
 */
function depths(record: ChangeRecord): number {
  const parents = listedBy(record)
  const depth = new Map<string, number>()
  let all = 0
  for (const id of parents.keys()) {
    // Up to one already known, or the top. A record is data from outside this run: a loop in it ends the climb.
    const path = new Set<string>()
    let current: string | undefined = id
    while (current !== undefined && !depth.has(current) && !path.has(current)) {
      path.add(current)
      current = parents.get(current)
    }
    let above = (current !== undefined && depth.get(current)) || 0
    for (const one of [...path].reverse()) depth.set(one, ++above)
    all += depth.get(id) as number
  }
  return all
}

/** How many stretches were taken out of each text. */
function cutsByText({ steps }: ChangeRecord): number[] {
  const cuts = new Map<string, number>()
  for (const step of steps) {
    for (const { path } of step.cuts) {
      const text = JSON.stringify(path)
      cuts.set(text, (cuts.get(text) ?? 0) + 1)
    }
  }
  return [...cuts.values()]
}

/**
 * Taking a change back would take too long. Nothing has been written to the note: where this only shows part way
 * through, it was a copy that was written to.
 */
export class UndoTooLarge extends Error {
  override name = "UndoTooLarge"
}

export function tooLarge(): never {
  throw new UndoTooLarge("This change is too large to take back")
}

/** How many items of texts and lists may be gone past while one record is taken back, in looking things up. */
export const UNDO_ITEMS = 120_000_000

/**
 * Throws where `record` is too large to take back, counted from what it and the records made since hold. `asItWas`
 * says that what it altered can be put back as it was; left out, that is not known yet. `holding` is how many texts
 * hold what it put in, for a record with no state to tell by.
 */
export function refuseLarge(
  record: ChangeRecord, later: readonly ChangeRecord[], asItWas = true, holding?: number,
): void {
  const counting = asItWas ? AS_IT_WAS : BY_RULES
  // What has been copied since is followed, whichever way.
  let size = later.reduce((sum, one) => sum + copied(one, (length) => FOLLOWED + (length >> 5)), 0)
  // Put back as it was, the change's own copies are followed only where something comes back to stand for them.
  if (!asItWas || record.steps.some((step) => step.removed.length || step.cuts.length)) {
    size += copied(record, counting.copy)
  }
  for (const step of record.steps) size += blocksIn(step, counting) + wordsIn(step, counting)
  size += counting.made * madeIn(record, counting) + Math.floor(depths(record) / ANCESTORS)
  size += counting.written * writtenIn(record, holding)
  for (const cuts of cutsByText(record)) size += counting.text + (asItWas ? 0 : cuts ** 2 / SCATTERED)
  if (size > UNDO_SIZE) tooLarge()
}
