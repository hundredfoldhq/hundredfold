/** Reads what one closing transaction did to a note. The rules are in `changes.ts`. */
import { isDeepStrictEqual } from "node:util"
import * as Y from "yjs"
import type { Cut, GoneText, Mark, Path, Snap, Span, Step, UnitId } from "./change-types.js"
import type { TextRun } from "./change-match.js"
import {
  addSpan,
  append,
  contentEntries,
  createdBefore,
  eachSpan,
  entry,
  itemValue,
  formatted,
  markOn,
  runsOf,
  snapshot,
  stretchOf,
  unitKey,
  visibleAfter,
  visibleBefore,
  writtenSince,
  type Sequence,
  type Stretch,
  type Visible,
} from "./change-values.js"
import { IdRanges } from "./id-ranges.js"
import { ChildList, listOn } from "./change-list.js"
import type { Blocks } from "./change-tree.js"

/** A child list that lost references, as it was. */
export interface Gone {
  parent: string
  before: ChildList
  index: number
}

export interface Reading {
  step: Step
  /** By child: the references this transaction took away, and the ones it made. */
  lost: Map<string, Gone>
  made: Map<string, { parent: string; after: ChildList; index: number }>
  /** Each child list this transaction touched or removed, as it was. */
  lists: Map<string, ChildList>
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
  own: IdRanges
  /** Units in the note that the writer had not seen. Copies are looked for as if they were not there. */
  unseen?: ReadonlySet<string>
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

function textRun(list: Stretch[], of: Sequence): TextRun | null {
  if (!list.length || list.some((stretch) => typeof stretch.value !== "string")) return null
  return {
    text: list.map((stretch) => stretch.value).join(""),
    parts: list.map(({ client, clock, value, attributes }) => [client, clock, value.length, attributes]),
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

function notePuts(step: Step, snap: Snap): void {
  eachSpan(snap, (id, length) => addSpan(step.puts, id, length))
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
    notePuts(reading.step, contentEntries(snap))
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
      notePuts(reading.step, after)
      noteElements(reading.step, after)
    }
    reading.step.values.push({ path, key, before, after })
  }
}

/** The formatting in force after an item, seen the way it is or is not part of. */
const through = (attributes: Record<string, unknown>, item: Y.Item, seen: boolean): Record<string, unknown> =>
  seen && item.content instanceof Y.ContentFormat ? formatted(attributes, item.content) : attributes

/** A stretch of one item, as it was, as it is, or both. */
interface Seen {
  old?: Stretch
  now?: Stretch
}

/** The parts of an item that are not among `skip`. */
function partsBut(item: Y.Item, skip?: ReadonlySet<string>): [from: number, to: number][] {
  if (!skip) return [[0, item.length]]
  const parts: [number, number][] = []
  for (let i = 0; i < item.length; i++) {
    if (skip.has(unitKey([item.id.client, item.id.clock + i]))) continue
    const last = parts.at(-1)
    if (last && last[1] === i) last[1] = i + 1
    else parts.push([i, i + 1])
  }
  return parts
}

/** Every countable unit, seen both ways, in document order, but for those in `skip`. */
function* bothViews(type: Sequence, was: Visible, is: Visible, skip?: ReadonlySet<string>): Generator<Seen> {
  let before: Record<string, unknown> = {}
  let after: Record<string, unknown> = {}
  for (let item = type._start; item; item = item.right) {
    const inOld = was(item)
    const inNow = is(item)
    before = through(before, item, inOld)
    after = through(after, item, inNow)
    if (!item.countable || (!inOld && !inNow)) continue
    const content = stretchOf(item)
    const { client, clock } = item.id
    for (const [from, to] of partsBut(item, skip)) {
      const value = to - from === item.length ? content : content.slice(from, to)
      const stretch = { client, clock: clock + from, value }
      yield {
        old: inOld ? { ...stretch, attributes: before } : undefined,
        now: inNow ? { ...stretch, attributes: after } : undefined,
      }
    }
  }
}

const idOf = ({ client, clock }: { client: number; clock: number }): UnitId => [client, clock]

/** Units as they were and as they are, one stretch of them. */
export interface Kept {
  old: Pick<Stretch, "attributes">
  now: Pick<Stretch, "client" | "clock" | "attributes">
  length: number
}

interface SequenceDiff {
  cuts: { units: Stretch[]; left?: UnitId; right?: UnitId; atEnd: boolean }[]
  /** Units put in after the last one that stayed. */
  tail: Stretch[]
  puts: Stretch[]
  kept: Kept[]
}

/** The first and the last unit of a stretch that the change had not put in itself. */
function ends({ client, clock, value }: Stretch, own: IdRanges): { first: UnitId; last: UnitId } | undefined {
  const others = own.without([client, clock], value.length)
  if (!others.length) return undefined
  return { first: [client, others[0][0]], last: [client, others[others.length - 1][1] - 1] }
}

/** Anchors are what stood there before the change, so `own`, what it has typed so far, is not one. */
function diffSequence(type: Sequence, { was, is, own }: Context, skip?: ReadonlySet<string>): SequenceDiff {
  const diff: SequenceDiff = { cuts: [], tail: [], puts: [], kept: [] }
  let last: UnitId | undefined
  let open: SequenceDiff["cuts"][number] | undefined
  let unanchored: SequenceDiff["cuts"] = []
  let ending: SequenceDiff["cuts"] = []
  for (const { old, now } of bothViews(type, was, is, skip)) {
    if (old && now) {
      open = undefined
      ending.forEach((cut) => (cut.atEnd = false))
      ending = []
      const anchor = ends(now, own)
      if (anchor) {
        unanchored.forEach((cut) => (cut.right = anchor.first))
        unanchored = []
        last = anchor.last
      }
      diff.tail = []
      diff.kept.push({ old, now, length: now.value.length })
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

function addMark(marks: Map<string, Mark>, { now, length }: Kept, key: string, before: unknown, after: unknown): void {
  const name = JSON.stringify([key, before, after])
  const mark = marks.get(name) ?? { spans: [], key, before, after }
  marks.set(name, mark)
  addSpan(mark.spans, idOf(now), length)
}

/** The formatting that differs between each character as it was and as it is, told of it as it is now. */
export function marksOf(stayed: Kept[]): Mark[] {
  const marks = new Map<string, Mark>()
  for (const one of stayed) {
    const { old, now } = one
    if (old.attributes === now.attributes) continue
    for (const key of new Set([...Object.keys(old.attributes), ...Object.keys(now.attributes)])) {
      const before = markOn(old.attributes, key)
      const after = markOn(now.attributes, key)
      if (!isDeepStrictEqual(before, after)) addMark(marks, one, key, before, after)
    }
  }
  return [...marks.values()]
}

/** List entries that are themselves maps or text, so that undo can tell whether somebody changed one. */
function noteElements(step: Step, snap: Snap): void {
  if (snap.kind === "map") return snap.entries.forEach(([, value]) => noteElements(step, value))
  if (snap.kind === "json") return
  for (const [client, clock, items] of snap.runs) {
    if (typeof items === "string") continue
    items.forEach((value, i) => {
      if (value.kind === "json") return
      if (snap.kind === "list") step.elements.push([client, clock + i, value])
      noteElements(step, value)
    })
  }
}

/** Only a block's own text is split and joined. */
const isBody = (type: Sequence, path: Path): boolean =>
  type instanceof Y.Text && path.length === 2 && path[1] === "prop:text"

function readCuts(cuts: SequenceDiff["cuts"], type: Sequence, path: Path, { was, reading }: Context): void {
  const isText = type instanceof Y.Text
  for (const { units: taken, left, right } of cuts) {
    const cut: Cut = { path, kind: isText ? "text" : "list", runs: runsOf(taken, isText, was), left, right }
    reading.step.cuts.push(cut)
  }
}

/**
 * What was taken from the end of a block's text and what was put there, as the writer saw it: it may turn up as
 * another's, as a split makes it do, or have been another's, as a join does.
 */
function readEnds(diff: SequenceDiff, type: Sequence, path: Path, context: Context): void {
  if (!isBody(type, path)) return
  const { unseen, reading } = context
  const saw = unseen?.size ? diffSequence(type, context, unseen) : diff
  for (const { units: taken, atEnd } of saw.cuts) {
    const end = atEnd ? textRun(taken, type) : null
    if (end) reading.cuts.set(path[0], end)
  }
  const tail = textRun(saw.tail, type)
  if (tail) reading.tails.set(path[0], tail)
}

function readSequence(type: Sequence, path: Path, context: Context): void {
  const { is, reading } = context
  const isText = type instanceof Y.Text
  const diff = diffSequence(type, context)
  readCuts(diff.cuts, type, path, context)
  const put: Snap = { kind: isText ? "text" : "list", runs: runsOf(diff.puts, isText, is) }
  notePuts(reading.step, put)
  noteElements(reading.step, put)
  readEnds(diff, type, path, context)
  append(reading.step.marks, marksOf(diff.kept))
}

function readChildren(parent: string, list: Sequence, context: Context): void {
  const { tr, reading } = context
  const before = listOn(tr, list as Y.Array<unknown>, "was")
  const after = listOn(tr, list as Y.Array<unknown>, "is")
  reading.lists.set(parent, before)
  const [start, end] = ChildList.alike(before, after)
  const [old, now] = [before.slice(start, before.length - end), after.slice(start, after.length - end)]
  const [had, has] = [before.ids(start, before.length - end), after.ids(start, after.length - end)]
  old.forEach(({ child, ref }, i) => {
    if (!has.has(ref)) reading.lost.set(child, { parent, before, index: start + i })
  })
  now.forEach(({ child, ref }, i) => {
    if (!had.has(ref)) reading.made.set(child, { parent, after, index: start + i })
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
export function readTransaction(
  blocks: Blocks,
  tr: Y.Transaction,
  own: IdRanges,
  unseen?: ReadonlySet<string>,
): Reading {
  const reading: Reading = {
    step: emptyStep(),
    lost: new Map(),
    made: new Map(),
    lists: new Map(),
    cuts: new Map(),
    tails: new Map(),
  }
  const [next] = writtenSince(tr)
  const context: Context = { tr, was: visibleBefore(tr), is: visibleAfter(tr), next, own, unseen, reading }
  for (const [type, keys] of tr.changed) {
    readType(blocks, type as Y.AbstractType<unknown>, keys, context)
  }
  return reading
}

/** Where a removed text stood: its block, and the keys that led to it. */
function homeOf(blocks: Blocks, struct: Y.Item): { block: string; path: string[] } | null {
  const path: string[] = []
  let item: Y.Item | null = struct
  while (item && !isBlocks(blocks, item.parent as Y.AbstractType<unknown>)) {
    path.unshift(item.parentSub ?? "")
    item = (item.parent as Y.AbstractType<unknown>)._item
  }
  return item?.parentSub ? { block: item.parentSub, path } : null
}

/** The ids of `type` in their order, and which of them were gone before `tr` took the text out. */
function orderOf(type: Y.Text, tr: Y.Transaction): Pick<GoneText, "order" | "erased"> {
  const order: Span[] = []
  const erased: [number, number][] = []
  let at = 0
  for (let one: Y.Item | null = type._start; one; one = one.right) {
    addSpan(order, [one.id.client, one.id.clock], one.length)
    if (one.deleted && !Y.isDeleted(tr.deleteSet, one.id)) {
      const last = erased.at(-1)
      if (last && last[0] + last[1] === at) last[1] += one.length
      else erased.push([at, one.length])
    }
    at += one.length
  }
  return erased.length ? { order, erased } : { order }
}

/** The order of the ids in each text `tr` took out of the note. Read before Yjs drops it, as the rest is. */
export function removedTexts(blocks: Blocks, tr: Y.Transaction): GoneText[] {
  const gone: GoneText[] = []
  Y.iterateDeletedStructs(tr, tr.deleteSet, (struct) => {
    if (!(struct instanceof Y.Item) || !(struct.content instanceof Y.ContentType)) return
    const type: unknown = struct.content.type
    // An empty one too: its id is all that says where words typed into it were going.
    if (!(type instanceof Y.Text)) return
    const home = homeOf(blocks, struct)
    if (home) gone.push({ ...home, text: [struct.id.client, struct.id.clock], ...orderOf(type, tr) })
  })
  return gone
}
