/**
 * The marks on late words (bold, a link, a mention): their copies are to have exactly those their typist saw. Put in
 * beside a neighbour alone, they would take whatever that neighbour's copy happens to stand inside.
 */
import { isDeepStrictEqual } from "node:util"
import * as Y from "yjs"
import type { Attributes, UnitId } from "./change-types.js"
import { bare, InForce, markOn, unitKey } from "./change-values.js"
import type { Places } from "./forward-places.js"
import type { Marks, Unit } from "./taken-out.js"

/** The marks in force at `item`, by what stands before it in its text. */
function marksAt(item: Y.Item): Marks {
  const found = new Map<string, unknown>()
  for (let one = item.left; one; one = one.left) {
    const { content } = one
    if (one.deleted || !(content instanceof Y.ContentFormat) || found.has(content.key)) continue
    found.set(content.key, content.value)
  }
  return Object.fromEntries([...found].filter(([, value]) => value !== null))
}

/** Characters just put in a text, by the ids they have there, and the marks they are to have. */
export interface Given {
  clock: number
  length: number
  marks: Marks
}

/** What is to be formatted: `length` from `at`. */
interface Change {
  at: number
  length: number
  attributes: Attributes
}

/** The first of `given`, which are in the order of their ids, that reaches past `clock`. */
function reaching(given: Given[], clock: number): number {
  let low = 0
  for (let high = given.length; low < high; ) {
    const middle = (low + high) >> 1
    if (given[middle].clock + given[middle].length <= clock) low = middle + 1
    else high = middle
  }
  return low
}

/** Notes what is to be done to `length` characters from `at` that have `now` on them and are to have `marks`. */
function toGive(changes: Change[], at: number, length: number, now: Attributes, marks: Marks): void {
  if (isDeepStrictEqual(now, marks)) return
  const off = Object.fromEntries(Object.keys(now).map((key) => [key, null]))
  const attributes = { ...off, ...marks }
  const last = changes.at(-1)
  if (last && last.at + last.length === at && isDeepStrictEqual(last.attributes, attributes)) last.length += length
  else changes.push({ at, length, attributes })
}

/**
 * What of `text` does not have the marks it is to have. `given` was written there by `client`, and what stands in one
 * item may be several of them, or part of one.
 */
function wanting(text: Y.Text, client: number, given: Given[]): Change[] {
  const changes: Change[] = []
  const force = new InForce()
  let at = 0
  for (let item = text._start; item; item = item.right) {
    if (item.deleted) continue
    if (item.content instanceof Y.ContentFormat) force.apply(item.content)
    if (!item.countable) continue
    const { client: by, clock } = item.id
    for (let i = by === client ? reaching(given, clock) : given.length; i < given.length; i++) {
      const from = Math.max(clock, given[i].clock)
      const to = Math.min(clock + item.length, given[i].clock + given[i].length)
      if (from >= to) break
      toGive(changes, at + from - clock, to - from, force.attributes, given[i].marks)
    }
    at += item.length
  }
  return changes
}

/**
 * Gives what `client` has just put in `text` exactly the marks it is to have. In one pass along the text for all of it:
 * each run marked by itself would be looked for, and its marks read, from the start of the text.
 */
export function giveMarks(text: Y.Text, client: number, given: Given[]): void {
  // A text that was never formatted has no marks to take off.
  const plain = !(text as unknown as { _hasFormatting: boolean })._hasFormatting
  if (plain && given.every(({ marks }) => !Object.keys(marks).length)) return
  let done = 0
  const delta: object[] = []
  for (const { at, length, attributes } of wanting(text, client, given)) {
    // No marks, said outright: what stands between is left as it is.
    if (at > done) delta.push({ retain: at - done, attributes: bare({}) })
    delta.push({ retain: length, attributes: bare(attributes) })
    done = at + length
  }
  if (delta.length) text.applyDelta(delta)
}

/** The marks on the character `id`, where it or a copy of it can be seen. Undefined for a mark, and for what is gone. */
function charMarks(places: Places, id: UnitId): Marks | undefined {
  const next = [id]
  const seen = new Set<string>()
  for (let one = next.pop(); one; one = next.pop()) {
    if (seen.has(unitKey(one))) continue
    seen.add(unitKey(one))
    const item = places.shown(one)
    if (item) return item.countable ? marksAt(item) : undefined
    next.push(...places.copiesOf(one))
  }
  return undefined
}

/** The marks of the nearest character from `id` in one direction of the text it was in. */
function nearest(places: Places, id: UnitId | null, step: -1 | 1): Marks {
  for (const one of id ? places.from(id, step) : []) {
    const marks = charMarks(places, one)
    if (marks) return marks
  }
  return {}
}

/**
 * Between marks, or at an end of the text: the marks in front of the character typed before, and failing one, what the
 * characters on both sides share.
 */
function between(places: Places, { origin, right }: Unit): Marks {
  const next = right && charMarks(places, right)
  if (next) return next
  const after = nearest(places, right, 1)
  return Object.fromEntries(
    Object.entries(nearest(places, origin, -1)).filter(([key, value]) => isDeepStrictEqual(markOn(after, key), value)),
  )
}

const changed = (marks: Marks, [key, value]: [string, unknown]): Marks => {
  const rest = Object.fromEntries(Object.entries(marks).filter(([name]) => name !== key))
  return value === null ? rest : { ...rest, [key]: value }
}

/** What marks are being worked out from: the units an update added, and what has been found out of them. */
interface Typing {
  places: Places
  units: Map<string, Unit>
  /** The marks in force after each unit already worked out. */
  after: Map<string, Marks>
  /** For each of the units gone past, what stands after all of the sender's there. */
  past: Map<string, Unit["right"]>
}

/**
 * What stood after `unit` before this update: past the sender's own words typed there since, which the note may show
 * without a mark that was on them when they were typed. Each word of a stretch is gone past once.
 */
function standingAfter({ units, past }: Typing, unit: Unit): Unit["right"] {
  let { right } = unit
  const through: string[] = []
  for (let steps = 0; right && steps < units.size; steps++) {
    const key = unitKey(right)
    const known = past.get(key)
    if (known !== undefined) {
      right = known
      break
    }
    const own = units.get(key)
    if (!own) break
    through.push(key)
    right = own.right
  }
  for (const key of through) past.set(key, right)
  return right
}

/**
 * `unit` and what this update typed back to where it started from, the earliest last, with the marks there: those of a
 * unit already worked out, or of what the note has.
 */
function typedBack(typing: Typing, unit: Unit): { chain: Unit[]; marks: Marks } {
  const { places, units, after } = typing
  const chain: Unit[] = []
  for (let one = unit; ; ) {
    const known = after.get(unitKey(one.id))
    if (known) return { chain, marks: known }
    chain.push(one)
    const next = one.origin ? units.get(unitKey(one.origin)) : undefined
    if (!next || chain.length > units.size) {
      const marks = (one.origin && charMarks(places, one.origin)) || between(places, { ...one, right: standingAfter(typing, one) })
      return { chain, marks }
    }
    one = next
  }
}

/**
 * What marks the sender saw on each unit of `units`, those their update added. A unit stands where its `origin` left
 * off, with what was in force there, and a mark of the sender's own changes that for what follows it.
 */
export function marksSeen(places: Places, units: Map<string, Unit>): (unit: Unit) => Marks {
  const typing: Typing = { places, units, after: new Map(), past: new Map() }
  const { after } = typing
  // Not by recursion: a long stretch of typing would run it out of stack.
  const afterUnit = (unit: Unit): Marks => {
    const back = typedBack(typing, unit)
    let { marks } = back
    for (let one = back.chain.pop(); one; one = back.chain.pop()) {
      if (one.format) marks = changed(marks, one.format)
      after.set(unitKey(one.id), marks)
    }
    return marks
  }
  return (unit) => unit.marks ?? afterUnit(unit)
}
