/** Reads what one closing transaction did to a note. The rules are in `changes.ts`. */
import { isDeepStrictEqual } from "node:util"
import * as Y from "yjs"
import type { Cut, Mark, Path, Snap, Step, UnitId } from "./change-types.js"
import type { TextRun } from "./change-match.js"
import {
  addSpan,
  append,
  contentIds,
  createdBefore,
  entry,
  idsIn,
  itemValue,
  runsOf,
  snapshot,
  unitKey,
  units,
  unitsIn,
  visibleAfter,
  visibleBefore,
  writtenSince,
  type Sequence,
  type Unit,
  type Visible,
} from "./change-values.js"
import type { Blocks, ChildRef } from "./change-tree.js"

/** A child list that lost references, as it was. */
export interface Gone {
  parent: string
  before: ChildRef[]
  index: number
}

export interface Reading {
  step: Step
  /** By child: the references this transaction took away, and the ones it made. */
  lost: Map<string, Gone>
  made: Map<string, { parent: string; after: ChildRef[]; index: number }>
  /** Each child list this transaction touched or removed, as it was. */
  lists: Map<string, ChildRef[]>
  /** By block, what was taken from the end of its text, and what was put there. */
  cuts: Map<string, TextRun>
  tails: Map<string, TextRun>
}

interface Context {
  tr: Y.Transaction
  was: Visible
  /** As this transaction left it, which an observer may have written to since. */
  is: Visible
  /** The first transaction to do so, whose map entries are not this one's. */
  next?: Y.Transaction
  /** Units the change put in with its earlier transactions. */
  own: Set<string>
  reading: Reading
}

const emptyStep = (): Step => ({
  oneAction: false,
  removed: [],
  added: [],
  moves: [],
  values: [],
  cuts: [],
  puts: [],
  elements: [],
  marks: [],
})

function textRun(list: Unit[], of: Sequence): TextRun | null {
  if (!list.length || list.some((unit) => typeof unit.value !== "string")) return null
  return {
    text: list.map((unit) => unit.value).join(""),
    ids: list.map(idOf),
    formats: list.map((unit) => unit.attributes),
    of,
  }
}

/**
 * A root type that nothing has asked for yet is a placeholder, which `getMap` replaces. A transaction that was
 * already open still names the placeholder; the two share their entries.
 */
export const isBlocks = (blocks: Blocks, type: Y.AbstractType<unknown>): boolean =>
  !type._item && type._map === (blocks._map as unknown)

function pathOf(blocks: Blocks, type: Y.AbstractType<unknown>, tr: Y.Transaction): (string | UnitId)[] | null {
  const path: (string | UnitId)[] = []
  let current = type
  while (!isBlocks(blocks, current)) {
    const item = current._item
    // New things are read whole from what holds them, and removed ones are read as they were.
    if (!item || item.deleted || !createdBefore(item, tr)) return null
    path.unshift(item.parentSub ?? [item.id.client, item.id.clock])
    current = item.parent as Y.AbstractType<unknown>
  }
  return path
}

function notePuts(step: Step, ids: UnitId[]): void {
  for (const id of ids) addSpan(step.puts, id)
}

function readBlockKeys(blocks: Blocks, keys: Set<string | null>, context: Context): void {
  const { tr, was, is, next, reading } = context
  for (const id of keys as Set<string>) {
    const old = entry(blocks as Y.Map<unknown>, id, was, tr)
    const now = entry(blocks as Y.Map<unknown>, id, is, next)
    if (old === now) continue
    if (old) reading.step.removed.push({ id, snap: snapshot(itemValue(old), was), up: [] })
    if (!now) continue
    const snap = snapshot(itemValue(now), is)
    reading.step.added.push({ id, snap })
    notePuts(reading.step, contentIds(snap))
    noteElements(reading.step, snap)
  }
}

function readMapKeys(map: Y.Map<unknown>, path: Path, keys: Set<string | null>, context: Context): void {
  const { tr, was, is, next, reading } = context
  for (const key of keys as Set<string>) {
    const old = entry(map, key, was, tr)
    const now = entry(map, key, is, next)
    if (old === now) continue
    const before = old ? snapshot(itemValue(old), was) : undefined
    const after = now ? snapshot(itemValue(now), is) : undefined
    if (after && key !== "sys:children") {
      notePuts(reading.step, idsIn(after))
      noteElements(reading.step, after)
    }
    reading.step.values.push({ path, key, before, after })
  }
}

function formatted(attributes: Record<string, unknown>, format: Y.ContentFormat): Record<string, unknown> {
  const next = { ...attributes }
  if (format.value === null) delete next[format.key]
  else next[format.key] = format.value
  return next
}

/** The formatting in force after an item, seen the way it is or is not part of. */
const through = (attributes: Record<string, unknown>, item: Y.Item, seen: boolean): Record<string, unknown> =>
  seen && item.content instanceof Y.ContentFormat ? formatted(attributes, item.content) : attributes

/** Every countable unit, seen both ways, in document order. */
function* bothViews(type: Sequence, was: Visible, is: Visible): Generator<{ old?: Unit; now?: Unit; item: Y.Item }> {
  let before: Record<string, unknown> = {}
  let after: Record<string, unknown> = {}
  for (let item = type._start; item; item = item.right) {
    const inOld = was(item)
    const inNow = is(item)
    before = through(before, item, inOld)
    after = through(after, item, inNow)
    if (!item.countable || (!inOld && !inNow)) continue
    const content = item.content.getContent()
    for (let i = 0; i < content.length; i++) {
      const unit = { client: item.id.client, clock: item.id.clock + i, value: content[i] as unknown }
      yield {
        item,
        old: inOld ? { ...unit, attributes: before } : undefined,
        now: inNow ? { ...unit, attributes: after } : undefined,
      }
    }
  }
}

const idOf = (unit: Unit): UnitId => [unit.client, unit.clock]

interface SequenceDiff {
  cuts: { units: Unit[]; left?: UnitId; right?: UnitId; atEnd: boolean }[]
  /** Units put in after the last one that stayed. */
  tail: Unit[]
  puts: Unit[]
  kept: { old: Unit; now: Unit }[]
}

/** Anchors are what stood there before the change, so `own`, what it has typed so far, is not one. */
function diffSequence(type: Sequence, { was, is, own }: Context): SequenceDiff {
  const diff: SequenceDiff = { cuts: [], tail: [], puts: [], kept: [] }
  let last: UnitId | undefined
  let open: SequenceDiff["cuts"][number] | undefined
  let unanchored: SequenceDiff["cuts"] = []
  let ending: SequenceDiff["cuts"] = []
  for (const { old, now } of bothViews(type, was, is)) {
    if (old && now) {
      open = undefined
      ending.forEach((cut) => (cut.atEnd = false))
      ending = []
      if (!own.has(unitKey(idOf(now)))) {
        last = idOf(now)
        unanchored.forEach((cut) => (cut.right = last))
        unanchored = []
      }
      diff.tail = []
      diff.kept.push({ old, now })
    } else if (old) {
      if (!open) {
        open = { units: [], left: last, atEnd: true }
        diff.cuts.push(open)
        unanchored.push(open)
        ending.push(open)
      }
      open.units.push(old)
    } else if (now) {
      diff.puts.push(now)
      diff.tail.push(now)
    }
  }
  return diff
}

function addMark(marks: Map<string, Mark>, unit: Unit, key: string, before: unknown, after: unknown): void {
  const name = JSON.stringify([key, before, after])
  const mark = marks.get(name) ?? { spans: [], key, before, after }
  marks.set(name, mark)
  addSpan(mark.spans, idOf(unit))
}

/** The formatting that differs between each character as it was and as it is, told of it as it is now. */
export function marksOf(kept: SequenceDiff["kept"]): Mark[] {
  const marks = new Map<string, Mark>()
  for (const { old, now } of kept) {
    if (old.attributes === now.attributes) continue
    for (const key of new Set([...Object.keys(old.attributes), ...Object.keys(now.attributes)])) {
      const before = old.attributes[key] ?? null
      const after = now.attributes[key] ?? null
      if (!isDeepStrictEqual(before, after)) addMark(marks, now, key, before, after)
    }
  }
  return [...marks.values()]
}

/** List entries that are themselves maps or text, so that undo can tell whether somebody changed one. */
function noteElements(step: Step, snap: Snap): void {
  if (snap.kind === "map") return snap.entries.forEach(([, value]) => noteElements(step, value))
  if (snap.kind === "json") return
  for (const { id, value } of unitsIn(snap)) {
    if (typeof value === "string" || value.kind === "json") continue
    if (snap.kind === "list") step.elements.push([id[0], id[1], value])
    noteElements(step, value)
  }
}

/** Only a block's own text is split and joined. */
const isBody = (type: Sequence, path: Path): boolean =>
  type instanceof Y.Text && path.length === 2 && path[1] === "prop:text"

function readCuts(cuts: SequenceDiff["cuts"], type: Sequence, path: Path, { was, reading }: Context): void {
  const isText = type instanceof Y.Text
  for (const { units: taken, left, right, atEnd } of cuts) {
    const cut: Cut = { path, kind: isText ? "text" : "list", runs: runsOf(taken, isText, was), left, right }
    reading.step.cuts.push(cut)
    // Taken from the end of its text: it may turn up as another's, as a split makes it do.
    const end = atEnd && isBody(type, path) ? textRun(taken, type) : null
    if (end) reading.cuts.set(path[0], end)
  }
}

function readSequence(type: Sequence, path: Path, context: Context): void {
  const { is, reading } = context
  const isText = type instanceof Y.Text
  const diff = diffSequence(type, context)
  readCuts(diff.cuts, type, path, context)
  const put: Snap = { kind: isText ? "text" : "list", runs: runsOf(diff.puts, isText, is) }
  notePuts(reading.step, idsIn(put))
  noteElements(reading.step, put)
  const tail = isBody(type, path) ? textRun(diff.tail, type) : null
  if (tail) reading.tails.set(path[0], tail)
  append(reading.step.marks, marksOf(diff.kept))
}

function refsIn(list: Sequence, visible: Visible): ChildRef[] {
  return [...units(list, visible)].map((unit) => ({ child: unit.value as string, ref: idOf(unit) }))
}

function readChildren(parent: string, list: Sequence, context: Context): void {
  const { was, is, reading } = context
  const before = refsIn(list, was)
  const after = refsIn(list, is)
  reading.lists.set(parent, before)
  const key = (entry: ChildRef) => `${entry.ref[0]}:${entry.ref[1]}`
  const old = new Set(before.map(key))
  const now = new Set(after.map(key))
  before.forEach((ref, index) => {
    if (!now.has(key(ref))) reading.lost.set(ref.child, { parent, before, index })
  })
  after.forEach((ref, index) => {
    if (!old.has(key(ref))) reading.made.set(ref.child, { parent, after, index })
  })
}

function readType(blocks: Blocks, type: Y.AbstractType<unknown>, keys: Set<string | null>, context: Context): void {
  if (isBlocks(blocks, type)) return readBlockKeys(blocks, keys, context)
  const path = pathOf(blocks, type, context.tr) as Path | null
  if (!path) return
  if (path.length === 2 && path[1] === "sys:children") {
    return readChildren(path[0], type as Sequence, context)
  }
  if (type instanceof Y.Map) return readMapKeys(type as Y.Map<unknown>, path, keys, context)
  if (type instanceof Y.Text || type instanceof Y.Array) readSequence(type as Sequence, path, context)
}

/** Call only while `tr` is closing, in its document's `afterTransaction`: what it deleted is gone after that. */
export function readTransaction(blocks: Blocks, tr: Y.Transaction, own: Set<string>): Reading {
  const reading: Reading = {
    step: emptyStep(),
    lost: new Map(),
    made: new Map(),
    lists: new Map(),
    cuts: new Map(),
    tails: new Map(),
  }
  const [next] = writtenSince(tr)
  const context: Context = { tr, was: visibleBefore(tr), is: visibleAfter(tr), next, own, reading }
  for (const [type, keys] of tr.changed) {
    readType(blocks, type as Y.AbstractType<unknown>, keys, context)
  }
  return reading
}
