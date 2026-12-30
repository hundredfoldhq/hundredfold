/** Undoes what a step did to text, lists and settings. The rules are in `changes.ts`. */
import { isDeepStrictEqual } from "node:util"
import * as Y from "yjs"
import type { Cut, Mark, Run, Snap, Step, UnitId, ValueChange } from "./change-types.js"
import {
  addCopy,
  addSpan,
  build,
  filtered,
  linkCopies,
  live,
  plain,
  snapshot,
  spanIds,
  unitKey,
  units,
  unitsIn,
  untouched,
  type Sequence,
} from "./change-values.js"
import type { Found, UndoContext } from "./change-context.js"

interface Spot {
  seq: Sequence
  index: number
}

type Item = ReturnType<typeof unitsIn>[number]

/** A unit the change copied elsewhere comes back as its copy is now, and not at all if that is gone. */
export function current(context: UndoContext): (id: UnitId, run: Run) => Run | null {
  return (id, run) => {
    const original = context.movedByChange.get(unitKey(id))
    if (original && context.restoring.has(unitKey(original))) return null
    const atStart = context.copiedByChange.get(unitKey(id))
    if (atStart === undefined) return run
    if (!atStart) return null
    const copy = context.find(context.follow(id)) ?? atStart
    const items = typeof copy.value === "string" ? copy.value : [snapshot(copy.value, live)]
    return [id[0], id[1], items, copy.attributes]
  }
}

const fits = (seq: unknown, kind: Cut["kind"]): seq is Sequence =>
  kind === "text" ? seq instanceof Y.Text : seq instanceof Y.Array

function beside(context: UndoContext, id: UnitId | undefined, kind: Cut["kind"], offset: number): Spot | null {
  const found = id && context.find(context.follow(id))
  return found && fits(found.seq, kind) ? { seq: found.seq, index: found.index + offset } : null
}

/** Where the removed units' own empty place still is. */
function tombstone(context: UndoContext, id: UnitId, kind: Cut["kind"]): Spot | null {
  const target = context.item(id)
  if (!target || !fits(target.parent, kind)) return null
  let index = 0
  for (let item = target.parent._start; item && item !== target; item = item.right) {
    if (!item.deleted && item.countable) index += item.length
  }
  return { seq: target.parent, index }
}

/** After what stood before, else where they were, else before what stood after, else at the end. */
function spotFor(context: UndoContext, cut: Cut): Spot | null {
  const at =
    beside(context, cut.left, cut.kind, 1) ??
    tombstone(context, [cut.runs[0][0], cut.runs[0][1]], cut.kind) ??
    beside(context, cut.right, cut.kind, 0)
  if (at) return at
  const seq = context.resolve(cut.path)
  return fits(seq, cut.kind) ? { seq, index: seq.length } : null
}

function insertText(text: Y.Text, index: number, items: Item[]): void {
  let at = index
  for (let i = 0; i < items.length; ) {
    const { value, attributes } = items[i]
    if (typeof value !== "string") {
      text.insertEmbed(at, build(value) as object, attributes)
      at++
      i++
      continue
    }
    let chunk = ""
    while (i < items.length && typeof items[i].value === "string" && isDeepStrictEqual(items[i].attributes, attributes)) {
      chunk += items[i++].value as string
    }
    text.insert(at, chunk, attributes)
    at += chunk.length
  }
}

function insertUnits(context: UndoContext, { seq, index }: Spot, items: Item[]): void {
  if (seq instanceof Y.Text) insertText(seq, index, items)
  else seq.insert(index, items.map((item) => build(item.value as Snap)))
  const fresh = [...units(seq, live)].slice(index, index + items.length)
  items.forEach((item, i) => {
    context.restored(item.id, [fresh[i].client, fresh[i].clock])
    if (typeof item.value !== "string") linkCopies(item.value, fresh[i].value, context.restored)
  })
}

function restoreCut(context: UndoContext, cut: Cut): void {
  const items = unitsIn(filtered({ kind: cut.kind, runs: cut.runs }, current(context)))
  if (!items.length) return
  const spot = spotFor(context, cut)
  if (spot) insertUnits(context, spot, items)
}

/** Neighbouring indexes in one sequence, as ranges, last first. */
function ranges(found: Iterable<Found>): Map<Sequence, [number, number][]> {
  const indexes = new Map<Sequence, number[]>()
  for (const { seq, index } of found) {
    const list = indexes.get(seq)
    if (list) list.push(index)
    else indexes.set(seq, [index])
  }
  return new Map(
    [...indexes].map(([seq, list]) => {
      const out: [number, number][] = []
      for (const index of list.sort((a, b) => b - a)) {
        const last = out.at(-1)
        if (last && last[0] === index + 1) out[out.length - 1] = [index, last[1] + 1]
        else out.push([index, 1])
      }
      return [seq, out]
    }),
  )
}

function removeUnits(context: UndoContext, ids: UnitId[]): void {
  const found = context.locate(ids)
  for (const [seq, list] of ranges(found.values())) {
    for (const [index, length] of list) seq.delete(index, length)
  }
}

/** A list entry that is a map or text of its own goes only if nobody has added to it. */
function removePuts(context: UndoContext, step: Step): void {
  const elements = new Map(
    step.elements.map(([client, clock, snap]) => [unitKey(context.follow([client, clock])), snap]),
  )
  const own = spanIds(step.puts).filter((id) => !context.movedByChange.has(unitKey(id)))
  const ids = own.map((id) => context.follow(id))
  removeUnits(context, ids.filter((id) => !elements.has(unitKey(id))))
  const whole = ids.filter((id) => {
    const snap = elements.get(unitKey(id))
    const found = snap && context.find(id)
    return found ? untouched(found.value, snap) : false
  })
  removeUnits(context, whole)
}

function revertMark(context: UndoContext, mark: Mark): void {
  const found = context.locate(spanIds(mark.spans).map((id) => context.follow(id)))
  const still = [...found.values()].filter((unit) => isDeepStrictEqual(unit.attributes[mark.key] ?? null, mark.after))
  for (const [seq, list] of ranges(still)) {
    for (const [index, length] of list) (seq as Y.Text).format(index, length, { [mark.key]: mark.before })
  }
}

const same = (a: Snap | undefined, b: Snap | undefined): boolean =>
  a && b ? isDeepStrictEqual(plain(a), plain(b)) : a === b

function setBack(context: UndoContext, map: Y.Map<unknown>, { key, before }: ValueChange): void {
  if (!before) return void map.delete(key)
  const snap = filtered(before, current(context))
  map.set(key, build(snap))
  linkCopies(snap, map.get(key), context.restored)
}

/** A setting goes back only if it still holds what the change set. */
function revertValue(context: UndoContext, change: ValueChange): void {
  if (change.path.length === 1 && context.added.has(change.path[0])) return
  const map = context.resolve(change.path)
  if (!(map instanceof Y.Map)) return
  const now = map.has(change.key) ? snapshot(map.get(change.key), live) : undefined
  if (same(now, change.after)) return setBack(context, map, change)
  // A text put in place of another and typed in since: the old words go back in front of the new ones.
  const text = map.get(change.key)
  if (change.before?.kind !== "text" || change.after?.kind !== "text" || !(text instanceof Y.Text)) return
  const items = unitsIn(filtered(change.before, current(context)))
  insertUnits(context, { seq: text, index: 0 }, items)
}

/** Last of all: the copies of everything that is now back where it was. */
export function removeCopies(context: UndoContext): void {
  const copies: UnitId[] = []
  for (const [key, original] of context.movedByChange) {
    const back = context.back.get(unitKey(original))
    if (!back) continue
    const copy = context.follow(key.split(":").map(Number) as UnitId)
    // A copy that was itself put back is the text that is wanted.
    if (unitKey(copy) === unitKey(back)) continue
    addCopy(context.made, copy, back)
    copies.push(copy)
  }
  removeUnits(context, copies)
}

/**
 * Formatting goes back before anything is brought back from a copy, which carries its copy's formatting.
 * It goes back again with each step, for characters that were not there the first time.
 */
export function revertFormatting(context: UndoContext): void {
  for (const step of [...context.record.steps].reverse()) {
    for (const mark of [...step.marks].reverse()) revertMark(context, mark)
  }
}

/** The formatting of everything a step took out, by id. */
function formattingTaken(step: Step): Map<string, Record<string, unknown>> {
  const taken = new Map<string, Record<string, unknown>>()
  const note = (snap: Snap): void => {
    if (snap.kind === "map") return void snap.entries.forEach(([, value]) => note(value))
    for (const { id, value, attributes } of unitsIn(snap)) {
      if (typeof value !== "string") note(value)
      else if (snap.kind === "text") taken.set(unitKey(id), attributes)
    }
  }
  for (const { kind, runs } of step.cuts) note({ kind, runs })
  for (const { snap } of step.removed) note(snap)
  return taken
}

/**
 * Where the undo put something back formatted differently from what it took out to do so, its record says so
 * in marks. Without them, undoing the undo could not give the formatting back.
 */
export function noteReformatting(context: UndoContext, step: Step): void {
  const taken = formattingTaken(step)
  const copies = context.made.flatMap(([client, clock, toClient, toClock, length]) =>
    Array.from({ length }, (_, i) => ({ from: [client, clock + i] as UnitId, to: [toClient, toClock + i] as UnitId })),
  )
  const now = context.locate(copies.map((copy) => copy.to))
  for (const { from, to } of copies) {
    const before = taken.get(unitKey(from))
    const after = now.get(unitKey(to))?.attributes
    if (!before || !after) continue
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const mark = { spans: [] as Mark["spans"], key, before: before[key] ?? null, after: after[key] ?? null }
      if (isDeepStrictEqual(mark.before, mark.after)) continue
      addSpan(mark.spans, to)
      step.marks.push(mark)
    }
  }
}

export function undoContent(context: UndoContext, step: Step): void {
  for (const change of [...step.values].reverse()) revertValue(context, change)
  for (const cut of [...step.cuts].reverse()) restoreCut(context, cut)
  for (const mark of [...step.marks].reverse()) revertMark(context, mark)
  removePuts(context, step)
}
