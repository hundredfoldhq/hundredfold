/**
 * Makes a note hold what a kept version of it held (specs/025-notes-canvas: FR-017). It is written into the document that
 * is there, not put in its place: what both have, told by the ids in it, stays where it is, so that somebody typing in
 * what the restore leaves alone goes on typing, and only the rest is taken out or written again. What is written again
 * has new ids, and is stated as a copy of what it was, so that an undo and words that arrive late can follow it.
 */
import { isDeepStrictEqual } from "node:util"
import * as Y from "yjs"
import type { Stated } from "./change-record.js"
import type { Copy, Snap } from "./change-types.js"
import {
  addCopy, build, formatAs, insertText, linkCopies, live, snapshot, unitKey, units, unitsIn, type Sequence,
} from "./change-values.js"
import { applyUpdate } from "./live-apply.js"

type MapSnap = Extract<Snap, { kind: "map" }>
type SequenceSnap = Extract<Snap, { kind: "text" | "list" }>
type Wanted = ReturnType<typeof unitsIn>

export class TooMuchToRestore extends Error {
  override name = "TooMuchToRestore"
}

/** What putting a version back may come to, as `tooMuch` counts it. Past it a version is not begun on. */
export const MOST_RESTORED = { marks: 8_000_000, anew: 15 }

/** The marks on each stretch of `value`, and of all that is in it, added up, each stretch weighed. */
function marksOn(value: unknown, weigh: (item: Y.Item) => number): number {
  if (value instanceof Y.Map) return [...value.values()].reduce((sum: number, one) => sum + marksOn(one, weigh), 0)
  if (!(value instanceof Y.Text || value instanceof Y.Array)) return 0
  const on = new Set<string>()
  let total = 0
  for (let item = value._start; item; item = item.right) {
    if (item.deleted) continue
    const { content } = item
    if (content instanceof Y.ContentFormat) {
      if (content.value === null) on.delete(content.key)
      else on.add(content.key)
    } else if (on.size) total += on.size * weigh(item)
    if (content instanceof Y.ContentType) total += marksOn(content.type, weigh)
  }
  return total
}

/** Whether `doc` still has what `item` begins with. */
const stands = (doc: Y.Doc, { id }: Y.Item): boolean =>
  id.clock < Y.getState(doc.store, id.client) && !(Y.getItem(doc.store, id) as Y.Item).deleted

function tooMuch(doc: Y.Doc, version: Y.Doc): boolean {
  const { marks, anew } = MOST_RESTORED
  const inNote = marksOn(doc.getMap("blocks"), () => 1)
  return inNote + marksOn(version.getMap("blocks"), (item) => (stands(doc, item) ? 1 : anew)) > marks
}

/**
 * Writes into `doc`, inside the caller's transaction, what `state` holds, and answers with the copies that made. Both are
 * documents of the same note. Throws `TooMuchToRestore`, having written nothing, where that is too much to finish.
 */
export function restoreState(doc: Y.Doc, state: Uint8Array): Stated {
  const version = new Y.Doc()
  applyUpdate(version, state)
  if (tooMuch(doc, version)) throw new TooMuchToRestore()
  const copies: Copy[] = []
  intoMap(doc.getMap("blocks"), snapshot(version.getMap("blocks"), live) as MapSnap, copies)
  return { copies, replaced: [] }
}

/** Whether `now` is a shared type that `want` can be written into. */
const fits = (now: unknown, want: Snap): boolean =>
  (want.kind === "text" && now instanceof Y.Text) ||
  (want.kind === "list" && now instanceof Y.Array) ||
  (want.kind === "map" && now instanceof Y.Map)

function into(type: unknown, want: Snap, copies: Copy[]): void {
  if (want.kind === "map") intoMap(type as Y.Map<unknown>, want, copies)
  else if (want.kind !== "json") intoSequence(type as Sequence, want, copies)
}

const linked = (copies: Copy[]) => (from: [number, number], to: [number, number]): void => addCopy(copies, from, to)

function intoMap(map: Y.Map<unknown>, want: MapSnap, copies: Copy[]): void {
  const wanted = new Set(want.entries.map(([key]) => key))
  for (const key of [...map.keys()]) if (!wanted.has(key)) map.delete(key)
  for (const [key, value] of want.entries) intoEntry(map, key, value, copies)
}

function intoEntry(map: Y.Map<unknown>, key: string, want: Snap, copies: Copy[]): void {
  const now = map.get(key)
  if (want.kind === "json") {
    if (!map.has(key) || !isDeepStrictEqual(now, want.value)) map.set(key, structuredClone(want.value))
  } else if (fits(now, want)) {
    into(now, want, copies)
  } else {
    map.set(key, build(want))
    linkCopies(want, map.get(key), linked(copies))
  }
}

/** By place in `want`, those of its units that the sequence still has, in the order it has them. */
function stillThere(seq: Sequence, want: Wanted): { places: Set<number>; kept: Set<number>; length: number } {
  const at = new Map([...units(seq, live)].map((unit, j) => [unitKey([unit.client, unit.clock]), j]))
  const places = new Set<number>()
  const kept = new Set<number>()
  let last = -1
  want.forEach(({ id }, i) => {
    const j = at.get(unitKey(id))
    if (j === undefined || j <= last) return
    places.add(j)
    kept.add(i)
    last = j
  })
  return { places, kept, length: at.size }
}

/** Takes out every unit but those at `stay`, a run at a time, the last first. */
function takeOut(seq: Sequence, length: number, stay: ReadonlySet<number>): void {
  for (let end = length; end > 0;) {
    let start = end
    while (start > 0 && !stay.has(start - 1)) start--
    if (start < end) seq.delete(start, end - start)
    end = start - 1
  }
}

/** Puts in the units of `want` that are not kept, each run at its own place. */
function putIn(seq: Sequence, want: Wanted, kept: ReadonlySet<number>): void {
  for (let from = 0; from < want.length; from++) {
    if (kept.has(from)) continue
    let to = from + 1
    while (to < want.length && !kept.has(to)) to++
    const run = want.slice(from, to)
    if (seq instanceof Y.Text) insertText(seq, from, run)
    else seq.insert(from, run.map(({ value }) => build(value as Snap)))
    from = to - 1
  }
}

/** The new ids of what was put in, and what a kept list entry or embed holds. */
function follow(seq: Sequence, want: Wanted, kept: ReadonlySet<number>, copies: Copy[]): void {
  const now = [...units(seq, live)]
  want.forEach(({ id, value }, i) => {
    if (!kept.has(i)) {
      addCopy(copies, id, [now[i].client, now[i].clock])
      if (typeof value !== "string") linkCopies(value, now[i].value, linked(copies))
    } else if (typeof value !== "string") {
      into(now[i].value, value, copies)
    }
  })
}

function intoSequence(seq: Sequence, snap: SequenceSnap, copies: Copy[]): void {
  const want = unitsIn(snap)
  const { places, kept, length } = stillThere(seq, want)
  takeOut(seq, length, places)
  putIn(seq, want, kept)
  follow(seq, want, kept, copies)
  if (seq instanceof Y.Text) formatAs(seq, want)
}
