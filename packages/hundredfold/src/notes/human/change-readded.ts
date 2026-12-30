/**
 * A block taken out and put back within one change, as the editor's own undo does, was never gone: what is in it
 * has new ids. Whatever came back different was edited on the way, which one update holding all of it does not
 * show, so it is read off the two and recorded as any other edit.
 */
import { isDeepStrictEqual } from "node:util"
import type { Path, Snap, Step, UnitId } from "./change-types.js"
import { marksOf } from "./change-diff.js"
import { edited, unbroken, type Pair } from "./change-match.js"
import { append, plain, unitKey, unitsIn } from "./change-values.js"

type MapSnap = Extract<Snap, { kind: "map" }>
type SequenceSnap = Extract<Snap, { kind: "text" | "list" }>
export type Item = ReturnType<typeof unitsIn>[number]

export interface Readded {
  step: Step
  /** `old` is called `fresh` now, and nothing else about it has changed. */
  rename: (old: UnitId, fresh: UnitId) => void
  /** What went from the end of a block's own text and what came there, either of which may be a copy. */
  ends: (went: Item[], came: Item[]) => void
}

const signature = ({ value }: Item): string => JSON.stringify(typeof value === "string" ? value : plain(value))

function aligned(before: Item[], after: Item[]): Pair[] {
  const [gone, come] = [before.map(signature), after.map(signature)]
  const whole = unbroken(gone, come)
  return whole.length ? whole : edited(gone, come)
}

const unit = ({ id: [client, clock], attributes }: Item) => ({ client, clock, value: null, attributes })

/** What was there and is not now, as cuts between what stayed. */
function cutsFrom(readded: Readded, path: Path, kind: SequenceSnap["kind"], before: Item[], stayed: Map<number, UnitId>) {
  let left: UnitId | undefined
  let open: Item[] = []
  const close = (right?: UnitId) => {
    if (!open.length) return
    const runs = open.map((item) => [...item.id, typeof item.value === "string" ? item.value : [item.value], item.attributes])
    readded.step.cuts.push({ path, kind, runs: runs as SequenceSnap["runs"], left, right })
    open = []
  }
  before.forEach((item, i) => {
    const fresh = stayed.get(i)
    if (!fresh) return void open.push(item)
    close(fresh)
    left = fresh
  })
  close()
}

function compareSequences(readded: Readded, path: Path, before: SequenceSnap, after: SequenceSnap): void {
  const [old, now] = [unitsIn(before), unitsIn(after)]
  const stayed = new Map<number, UnitId>()
  const pairs = aligned(old, now)
  for (const [from, to] of pairs) {
    const [was, is] = [old[from], now[to]]
    readded.rename(was.id, is.id)
    append(readded.step.marks, marksOf([{ old: unit(was), now: unit(is) }]))
    stayed.set(from, is.id)
    if (typeof was.value !== "string" && typeof is.value !== "string") {
      compareSnaps(readded, [...path, is.id] as Path, was.value, is.value)
    }
  }
  cutsFrom(readded, path, before.kind, old, stayed)
  if (path.length !== 2 || path[1] !== "prop:text") return
  const [from, to] = pairs.at(-1) ?? [-1, -1]
  readded.ends(old.slice(from + 1), now.slice(to + 1))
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
 * what was there all along: by its new id, the old one and the new.
 */
export function takenBack(
  block: string,
  before: Snap,
  after: Snap,
  { step, ends }: Omit<Readded, "rename">,
): Map<string, [UnitId, UnitId]> {
  const renamed = new Map<string, [UnitId, UnitId]>()
  const rename = (old: UnitId, fresh: UnitId) => void renamed.set(unitKey(fresh), [old, fresh])
  if (before.kind === "map" && after.kind === "map") compareMaps({ step, ends, rename }, [block], before, after)
  return renamed
}
