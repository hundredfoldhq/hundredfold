/**
 * A block taken out and put back within one change, as the editor's own undo does, was never gone: what is in it
 * has new ids. Whatever came back different was edited on the way, which one update holding all of it does not
 * show, so it is read off the two: what stands the same at the start and at the end of a text is what was there
 * all along, and what lies between was cut and put.
 */
import { isDeepStrictEqual } from "node:util"
import type { Mark, Path, Run, Snap, Step, UnitId } from "./change-types.js"
import { marksOf } from "./change-diff.js"
import { append, plain } from "./change-values.js"

type MapSnap = Extract<Snap, { kind: "map" }>
type SequenceSnap = Extract<Snap, { kind: "text" | "list" }>

/** `length` units called `old` that are called `fresh` now, one after another along both. */
export type Renamed = [old: UnitId, fresh: UnitId, length: number]

export interface Readded {
  step: Step
  /** `old` is called `fresh` now, and nothing else about it has changed. */
  rename: (...renamed: Renamed) => void
}

/** Where a sequence has been gone through to: a run of it, and a unit of that run. */
class Place {
  private index = 0
  private inRun = 0

  /** At the unit `from`, or, going backwards, at the last but `from`. */
  constructor(private readonly runs: Run[], from: number, private readonly by: 1 | -1 = 1) {
    this.index = by === 1 ? 0 : runs.length - 1
    this.advance(from)
  }

  get run(): Run {
    return this.runs[this.index]
  }

  /** The unit at hand, by its place in its run. */
  get at(): number {
    return this.by === 1 ? this.inRun : this.run[2].length - 1 - this.inRun
  }

  /** How many units of the run are left, the one at hand included. */
  get left(): number {
    return this.run[2].length - this.inRun
  }

  get id(): UnitId {
    return [this.run[0], this.run[1] + this.at]
  }

  get attributes(): NonNullable<Run[3]> {
    return this.run[3] ?? {}
  }

  get value(): string | Snap {
    return this.run[2][this.at]
  }

  advance(count: number): void {
    let left = count
    while (left > 0 && left >= this.left) {
      left -= this.left
      this.index += this.by
      this.inRun = 0
    }
    this.inRun += left
  }
}

const signature = (value: string | Snap): string => JSON.stringify(typeof value === "string" ? value : plain(value))

/** The next `count` characters of the text run at hand, in the order they stand. */
function textAt({ run, at }: Place, count: number, by: 1 | -1): string {
  const from = by === 1 ? at : at - count + 1
  return (run[2] as string).slice(from, from + count)
}

/** How many units, of the next `count`, both sides begin with that hold the same. */
function alike(old: Place, now: Place, count: number, by: 1 | -1): number {
  // Characters are compared a stretch at a time, and one by one only where the stretches differ.
  const text = typeof old.run[2] === "string" && typeof now.run[2] === "string"
  if (text && textAt(old, count, by) === textAt(now, count, by)) {
    old.advance(count)
    now.advance(count)
    return count
  }
  let same = 0
  for (; same < count; same++) {
    const [a, b] = [old.value, now.value]
    if (a !== b && signature(a) !== signature(b)) break
    old.advance(1)
    now.advance(1)
  }
  return same
}

/** As many of the first units, or of the last, as hold the same, up to `limit`. */
function matched(before: Run[], after: Run[], limit: number, by: 1 | -1): number {
  const [old, now] = [new Place(before, 0, by), new Place(after, 0, by)]
  let same = 0
  while (same < limit) {
    const count = Math.min(old.left, now.left, limit - same)
    const found = alike(old, now, count, by)
    same += found
    if (found < count) break
  }
  return same
}

const unit = (place: Place) => {
  const [client, clock] = place.id
  return { client, clock, attributes: place.attributes }
}

const marksBetween = (old: Place, now: Place): Mark[] => marksOf([{ old: unit(old), now: unit(now), length: 1 }])

/** Text that stayed: `count` characters of one run on each side, taken together. */
function stayedText(readded: Readded, old: Place, now: Place, count: number): void {
  readded.rename(old.id, now.id, count)
  // The formatting is one for the whole of each run, and where it differs each character is told of.
  const differs = marksBetween(old, now).length > 0
  for (let i = 0; differs && i < count; i++) {
    append(readded.step.marks, marksBetween(old, now))
    old.advance(1)
    now.advance(1)
  }
  if (differs) return
  old.advance(count)
  now.advance(count)
}

/** An embed or an entry that stayed, which may have been written in on the way. */
function stayedValue(readded: Readded, path: Path, old: Place, now: Place): void {
  const [was, is] = [old.value, now.value]
  readded.rename(old.id, now.id, 1)
  append(readded.step.marks, marksBetween(old, now))
  if (typeof was !== "string" && typeof is !== "string") compareSnaps(readded, [...path, now.id] as Path, was, is)
  old.advance(1)
  now.advance(1)
}

/** Goes along the `count` units from `from` in the old sequence and from `to` in the new one, which hold the same. */
function stayed(readded: Readded, path: Path, [before, from]: [Run[], number], [after, to]: [Run[], number], count: number): void {
  const [old, now] = [new Place(before, from), new Place(after, to)]
  for (let done = 0; done < count; ) {
    if (typeof old.run[2] === "string" && typeof now.run[2] === "string") {
      const step = Math.min(old.left, now.left, count - done)
      stayedText(readded, old, now, step)
      done += step
    } else {
      stayedValue(readded, path, old, now)
      done++
    }
  }
}

/** What was there and is not now, as a cut between what stayed. */
function cutFrom(
  readded: Readded,
  path: Path,
  kind: SequenceSnap["kind"],
  [before, from, count]: [Run[], number, number],
  [left, right]: [UnitId | undefined, UnitId | undefined],
): void {
  if (!count) return
  const place = new Place(before, from)
  const runs = Array.from({ length: count }, () => {
    const value = place.value
    const run = [...place.id, typeof value === "string" ? value : [value], place.attributes]
    place.advance(1)
    return run
  })
  readded.step.cuts.push({ path, kind, runs: runs as SequenceSnap["runs"], left, right })
}

const lengthOf = (runs: Run[]): number => runs.reduce((sum, [, , items]) => sum + items.length, 0)

/** What stands the same at the two ends stayed, and what the old one holds between them was cut. */
function compareSequences(readded: Readded, path: Path, before: SequenceSnap, after: SequenceSnap): void {
  const [old, now] = [before.runs as Run[], after.runs as Run[]]
  const [had, has] = [lengthOf(old), lengthOf(now)]
  const shorter = Math.min(had, has)
  const start = matched(old, now, shorter, 1)
  const end = matched(old, now, shorter - start, -1)
  stayed(readded, path, [old, 0], [now, 0], start)
  stayed(readded, path, [old, had - end], [now, has - end], end)
  const left = start ? new Place(now, start - 1).id : undefined
  const right = end ? new Place(now, has - end).id : undefined
  cutFrom(readded, path, before.kind, [old, start, had - start - end], [left, right])
}

/** Compares what is at `path` with what was, where the two can be edited into each other. */
function compareSnaps(readded: Readded, path: Path, before: Snap, after: Snap): boolean {
  if (before.kind === "map" && after.kind === "map") compareMaps(readded, path, before, after)
  else if (before.kind !== "json" && before.kind === after.kind) {
    compareSequences(readded, path, before as SequenceSnap, after as SequenceSnap)
  } else return false
  return true
}

function compareMaps(readded: Readded, path: Path, before: MapSnap, after: MapSnap): void {
  const [old, now] = [new Map(before.entries), new Map(after.entries)]
  for (const key of new Set([...old.keys(), ...now.keys()])) {
    // Where a block's children are listed is the block tree's business.
    if (path.length === 1 && key === "sys:children") continue
    const [was, is] = [old.get(key), now.get(key)]
    if (was && is && compareSnaps(readded, [...path, key] as Path, was, is)) continue
    if (isDeepStrictEqual(was && plain(was), is && plain(is))) continue
    readded.step.values.push({ path, key, before: was, after: is })
  }
}

/**
 * Records in `step` what differs between the block as it was taken out and as it came back, and answers with
 * what was there all along, by its old ids and its new ones.
 */
export function takenBack(block: string, before: Snap, after: Snap, step: Step): Renamed[] {
  const renamed: Renamed[] = []
  const rename = (...one: Renamed) => void renamed.push(one)
  if (before.kind === "map" && after.kind === "map") compareMaps({ step, rename }, [block], before, after)
  return renamed
}
