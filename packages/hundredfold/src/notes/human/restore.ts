/**
 * Makes a note hold what a kept version of it held (specs/025-notes-canvas: FR-017). It is written into the document that
 * is there, not put in its place: what both have, told by the ids in it, stays where it is, so that somebody typing in
 * what the restore leaves alone goes on typing, and only the rest is taken out or written again. What is written again
 * has new ids, and is stated as a copy of what it was, so that an undo and words that arrive late can follow it.
 */
import { isDeepStrictEqual } from "node:util"
import * as Y from "yjs"
import type { Stated } from "./change-record.js"
import type { Attributes, Copy, Snap } from "./change-types.js"
import {
  addCopy, build, formatTexts, insertText, linkCopies, live, markOn, snapshot, unitKey, units, unitsIn, type Formatting, type Sequence,
} from "./change-values.js"
import { applyUpdate } from "./live-apply.js"

type MapSnap = Extract<Snap, { kind: "map" }>
type SequenceSnap = Extract<Snap, { kind: "text" | "list" }>
type Wanted = ReturnType<typeof unitsIn>

/**
 * Writes into `doc`, inside the caller's transaction, what `state` holds, and answers with the copies that made. Both are
 * documents of the same note.
 */
export function restoreState(doc: Y.Doc, state: Uint8Array): Stated {
  const version = new Y.Doc()
  applyUpdate(version, state)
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

/** The formatting keys on which `now` differs from `want`, with what they are to be. */
function formatting(want: Attributes, now: Attributes): Attributes {
  const keys = new Set([...Object.keys(want), ...Object.keys(now)])
  const changed = [...keys].filter((key) => !isDeepStrictEqual(markOn(want, key), markOn(now, key)))
  return Object.fromEntries(changed.map((key) => [key, markOn(want, key)]))
}

/** Formats every unit as it was, neighbours that need the same together. */
function reformat(text: Y.Text, want: Wanted): void {
  const changes = [...units(text, live)].map((unit, i) => formatting(want[i].attributes, unit.attributes))
  const stretches: Formatting[] = []
  for (let from = 0; from < changes.length;) {
    let to = from + 1
    while (to < changes.length && isDeepStrictEqual(changes[to], changes[from])) to++
    if (Object.keys(changes[from]).length) stretches.push({ at: from, length: to - from, attributes: changes[from] })
    from = to
  }
  formatTexts(text, stretches)
}

function intoSequence(seq: Sequence, snap: SequenceSnap, copies: Copy[]): void {
  const want = unitsIn(snap)
  const { places, kept, length } = stillThere(seq, want)
  takeOut(seq, length, places)
  putIn(seq, want, kept)
  follow(seq, want, kept, copies)
  if (seq instanceof Y.Text) reformat(seq, want)
}
