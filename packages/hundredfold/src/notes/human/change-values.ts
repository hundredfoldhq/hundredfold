/** Reading Yjs values with the ids in them, building them again, and comparing them. */
import { isDeepStrictEqual } from "node:util"
import * as Y from "yjs"
import type { Attributes, Copy, Run, Snap, Span, UnitId } from "./change-types.js"
import { spend } from "./change-work.js"
import type { IdRanges } from "./id-ranges.js"

export type Sequence = Y.Text | Y.Array<unknown>
export type Visible = (item: Y.Item) => boolean

export interface Unit {
  client: number
  clock: number
  value: unknown
  attributes: Attributes
}

export const live: Visible = (item) => !item.deleted

export const unitKey = (id: UnitId): string => `${id[0]}:${id[1]}`

export function createdBefore(item: Y.Item, tr: Y.Transaction): boolean {
  return item.id.clock < (tr.beforeState.get(item.id.client) ?? 0)
}

/**
 * The transactions that have written since `tr` did, as its observers may while it is closing. Yjs holds their
 * events back until `tr` has had all of its own.
 */
export function writtenSince(tr: Y.Transaction): Y.Transaction[] {
  const queued = tr.doc._transactionCleanups
  const at = queued.indexOf(tr)
  return at < 0 ? [] : queued.slice(at + 1)
}

/** Read off the ranges one by one: a transaction that is still open has not sorted them yet. */
const deletedIn = ({ deleteSet }: Y.Transaction, { id: { client, clock } }: Y.Item): boolean =>
  !!deleteSet.clients.get(client)?.some((range) => range.clock <= clock && clock < range.clock + range.len)

/** What could be seen before `tr`. Only right while `tr` is closing, before Yjs drops what it deleted. */
export function visibleBefore(tr: Y.Transaction): Visible {
  const since = writtenSince(tr)
  return (item) => {
    if (!createdBefore(item, tr)) return false
    return !item.deleted || Y.isDeleted(tr.deleteSet, item.id) || since.some((one) => deletedIn(one, item))
  }
}

/** What could be seen when `tr` had written and nobody since. Right as long as `visibleBefore` is. */
export function visibleAfter(tr: Y.Transaction): Visible {
  const since = writtenSince(tr)
  if (!since.length) return live
  return (item) => createdBefore(item, since[0]) && (!item.deleted || since.some((one) => deletedIn(one, item)))
}

/** A map entry's value, which is the last one its item holds. */
export const itemValue = (item: Y.Item): unknown => item.content.getContent()[item.length - 1]

/** The mark `key`, or null. Only one that is there: a mark's name can be that of something every object has. */
export const markOn = (attributes: Attributes, key: string): unknown =>
  (Object.hasOwn(attributes, key) ? attributes[key] : null) ?? null

/** `attributes` as Yjs is handed them: with no prototype, so that a mark's name only ever means the mark. */
export const bare = (attributes: Attributes): Attributes => Object.assign(Object.create(null) as Attributes, attributes)

/**
 * The formatting in force where a sequence is gone through. A mark costs what it changes: all of it is written out only
 * where something stands that has it, once for all that stands there, and is counted.
 */
export class InForce {
  private readonly marks = new Map<string, unknown>()
  private written: Attributes | undefined = {}

  apply({ key, value }: Y.ContentFormat): void {
    // The value is copied, as a record holds it and the document must not be reached through a record.
    if (value === null) this.marks.delete(key)
    else this.marks.set(key, copyOf(value))
    this.written = undefined
  }

  /** What the mark `key` is, if it is on. */
  of(key: string): unknown {
    return this.marks.get(key)
  }

  get attributes(): Attributes {
    if (!this.written) {
      spend(this.marks.size >> 3)
      // Each is the object's own whatever the mark is called; assigning `__proto__` would set the prototype.
      this.written = Object.fromEntries(this.marks)
    }
    return this.written
  }
}

/** A copy of a JSON value. Most are words or numbers, which there is no need to hand to `structuredClone`. */
const copyOf = (value: unknown): unknown =>
  value === null || typeof value !== "object" ? value : structuredClone(value)

export function* units(type: Sequence, visible: Visible): Generator<Unit> {
  const force = new InForce()
  for (let item = type._start; item; item = item.right) {
    if (!visible(item)) continue
    if (item.content instanceof Y.ContentFormat) force.apply(item.content)
    if (!item.countable) continue
    const content = item.content.getContent()
    const { attributes } = force
    for (let i = 0; i < content.length; i++) {
      yield { client: item.id.client, clock: item.id.clock + i, value: content[i], attributes }
    }
  }
}

/**
 * Units that stand together in one item, with one formatting: characters, or whatever else a sequence holds. A long
 * text is gone through by these, since something for each character costs more than all the rest.
 */
export interface Stretch {
  client: number
  clock: number
  value: string | unknown[]
  attributes: Attributes
}

export function* stretches(type: Sequence, visible: Visible): Generator<Stretch> {
  const force = new InForce()
  for (let item = type._start; item; item = item.right) {
    if (!visible(item)) continue
    if (item.content instanceof Y.ContentFormat) force.apply(item.content)
    if (!item.countable) continue
    yield { client: item.id.client, clock: item.id.clock, value: stretchOf(item), attributes: force.attributes }
  }
}

/** What an item holds, its characters in one piece. */
export const stretchOf = (item: Y.Item): string | unknown[] =>
  item.content instanceof Y.ContentString ? item.content.str : item.content.getContent()

const unmarked = (attributes: Attributes): boolean => Object.keys(attributes).length === 0

function sameFormatting(a: Attributes | undefined, b: Attributes): boolean {
  // Neighbours mostly share one object, or have no formatting at all.
  if (a === b || (!a && unmarked(b))) return true
  return isDeepStrictEqual(a ?? {}, b)
}

/** Adds to the last run where the units follow it, and starts another where they do not. */
function addRun(runs: Run[], { client, clock, attributes }: Stretch, offset: number, items: string | Snap[]): void {
  const last = runs.at(-1)
  const asText = typeof items === "string"
  const follows =
    last && last[0] === client && last[1] + last[2].length === clock + offset && (typeof last[2] === "string") === asText
  if (follows && sameFormatting(last[3], attributes)) {
    if (asText) last[2] = (last[2] as string) + items
    else append(last[2] as Snap[], items)
    return
  }
  const run: Run = [client, clock + offset, items]
  const marked = Object.keys(attributes).length
  if (marked) run[3] = attributes
  // Listing them costs with each run, however many runs share them.
  spend(marked >> 3)
  runs.push(run)
}

export function runsOf(list: Iterable<Stretch>, isText: boolean, visible: Visible): Run[] {
  const runs: Run[] = []
  for (const stretch of list) {
    const { value } = stretch
    if (typeof value === "string") {
      addRun(runs, stretch, 0, value)
      continue
    }
    value.forEach((one, i) =>
      addRun(runs, stretch, i, isText && typeof one === "string" ? one : [snapshot(one, visible)]),
    )
  }
  return runs
}

/** `skip` leaves one key of a map out, for a caller that reads it another way. */
export function snapshot(value: unknown, visible: Visible, skip?: string): Snap {
  if (value instanceof Y.Text) return { kind: "text", runs: runsOf(stretches(value, visible), true, visible) }
  if (value instanceof Y.Array) return { kind: "list", runs: runsOf(stretches(value, visible), false, visible) }
  if (value instanceof Y.Map) return { kind: "map", entries: entriesOf(value, visible, skip) }
  if (value instanceof Y.AbstractType || value instanceof Y.Doc || value instanceof Uint8Array) {
    throw new Error("A note document holds only maps, lists, text and JSON values")
  }
  return value === undefined ? { kind: "json" } : { kind: "json", value: copyOf(value) }
}

/** The item that held `key` at the time `visible` describes. */
export function entry(map: Y.Map<unknown>, key: string, visible: Visible, tr?: Y.Transaction): Y.Item | null {
  let item = map._map.get(key) ?? null
  while (item && tr && !createdBefore(item, tr)) item = item.left
  return item && visible(item) ? item : null
}

function entriesOf(map: Y.Map<unknown>, visible: Visible, skip?: string): [string, Snap][] {
  const out: [string, Snap][] = []
  for (const key of map._map.keys()) {
    if (key === skip) continue
    let item = map._map.get(key) ?? null
    while (item && !visible(item)) item = item.left
    // A key's older items are all deleted, so the first visible one from the newest is its value.
    if (item) out.push([key, snapshot(itemValue(item), visible)])
  }
  return out
}

/** No marks. One object, so that what is worked out for a formatting is worked out once for all that has none. */
export const UNMARKED: Attributes = Object.freeze({})

/**
 * The marks on which `now` differs from `want`, with what `want` has of each: worked out once for all the characters that
 * share both.
 */
export function differences(): (want: Attributes, now: Attributes) => Attributes {
  const known = new WeakMap<Attributes, WeakMap<Attributes, Attributes>>()
  return (want, now) => {
    let against = known.get(want)
    if (!against) known.set(want, (against = new WeakMap()))
    let found = against.get(now)
    if (!found) {
      const keys = [...new Set([...Object.keys(want), ...Object.keys(now)])]
      spend(keys.length)
      const apart = keys.filter((key) => !isDeepStrictEqual(markOn(want, key), markOn(now, key)))
      against.set(now, (found = Object.fromEntries(apart.map((key) => [key, markOn(want, key)]))))
    }
    return found
  }
}

export function unitsIn(snap: Snap): { id: UnitId; value: string | Snap; attributes: Attributes }[] {
  if (snap.kind !== "text" && snap.kind !== "list") return []
  return snap.runs.flatMap(([client, clock, items, attributes]) =>
    Array.from({ length: items.length }, (_, i) => ({
      id: [client, clock + i] as UnitId,
      value: items[i],
      attributes: attributes ?? UNMARKED,
    })),
  )
}

/** Every unit id in `snap`, nested ones included, as stretches in the order `idsIn` gives them. */
export function eachSpan(snap: Snap, take: (id: UnitId, length: number) => void): void {
  if (snap.kind === "map") return snap.entries.forEach(([, value]) => eachSpan(value, take))
  if (snap.kind === "json") return
  for (const [client, clock, items] of snap.runs) {
    if (typeof items === "string") take([client, clock], items.length)
    else {
      items.forEach((item, i) => {
        take([client, clock + i], 1)
        eachSpan(item, take)
      })
    }
  }
}

/** Every unit id in `snap`, nested ones included. */
export function idsIn(snap: Snap): UnitId[] {
  if (snap.kind === "map") return snap.entries.flatMap(([, value]) => idsIn(value))
  return unitsIn(snap).flatMap((unit) =>
    typeof unit.value === "string" ? [unit.id] : [unit.id, ...idsIn(unit.value)],
  )
}

/** The characters of every text in `snap`, however deep. */
export function charsIn(snap: Snap): { id: UnitId; value: string }[] {
  if (snap.kind === "map") return snap.entries.flatMap(([, value]) => charsIn(value))
  return unitsIn(snap).flatMap(({ id, value }) => (typeof value === "string" ? [{ id, value }] : charsIn(value)))
}

/** The entries of a block that are its own content: all but the list of its children. */
export const contentEntries = (snap: Snap): Snap =>
  snap.kind === "map" ? { kind: "map", entries: snap.entries.filter(([key]) => key !== "sys:children") } : snap

/**
 * Every unit id of a block's own content. Its list of children is not content: where a child is listed is a
 * matter for the block tree, and an undo takes nothing out of it as typing.
 */
export function contentIds(snap: Snap): UnitId[] {
  if (snap.kind !== "map") return idsIn(snap)
  return snap.entries.flatMap(([key, value]) => (key === "sys:children" ? [] : idsIn(value)))
}

/** Like `push(...from)`, which runs out of stack on a long text. */
export function append<T>(into: T[], from: Iterable<T>): void {
  for (const one of from) into.push(one)
}

export function addSpan(spans: Span[], [client, clock]: UnitId, length = 1): void {
  const last = spans.at(-1)
  if (last && last[0] === client && last[1] + last[2] === clock) last[2] += length
  else spans.push([client, clock, length])
}

export function spanIds(spans: Span[]): UnitId[] {
  return spans.flatMap(([client, clock, length]) =>
    Array.from({ length }, (_, i) => [client, clock + i] as UnitId),
  )
}

/** `spans` without the ids in `ids`. */
export function without(spans: Span[], ids: IdRanges): Span[] {
  const left: Span[] = []
  for (const [client, clock, length] of spans) {
    for (const [from, to] of ids.without([client, clock], length)) addSpan(left, [client, from], to - from)
  }
  return left
}

/** As many calls for single units, one after another along both, would. */
export function addCopy(copies: Copy[], from: UnitId, to: UnitId, length = 1): void {
  const last = copies.at(-1)
  if (last && follows(last, from, to)) last[4] += length
  else copies.push([from[0], from[1], to[0], to[1], length])
}

function follows([client, clock, toClient, toClock, length]: Copy, from: UnitId, to: UnitId): boolean {
  return client === from[0] && clock + length === from[1] && toClient === to[0] && toClock + length === to[1]
}

/** The content of `snap` without any ids, for comparing two values. */
export function plain(snap: Snap): unknown {
  if (snap.kind === "json") return snap.value
  if (snap.kind === "map") return Object.fromEntries(snap.entries.map(([key, value]) => [key, plain(value)]))
  return unitsIn(snap).map((unit) => [
    typeof unit.value === "string" ? unit.value : plain(unit.value),
    unit.attributes,
  ])
}

/** `snap` with every sequence in it emptied. */
function emptied(snap: Snap): Snap {
  if (snap.kind === "json") return snap
  if (snap.kind === "map") {
    return { kind: "map", entries: snap.entries.map(([key, value]) => [key, emptied(value)]) }
  }
  return { kind: snap.kind, runs: [] }
}

/** True when `value` holds nothing but what it was made with, once the text and entries it came with are gone. */
export function untouched(value: unknown, initial: Snap): boolean {
  const now = snapshot(value, live)
  return idsIn(now).length === 0 && isDeepStrictEqual(plain(now), plain(emptied(initial)))
}

/** `snap` with only the units `keep` answers for, with the value and formatting it gives. */
export function filtered(snap: Snap, keep: (id: UnitId, run: Run) => Run | null): Snap {
  if (snap.kind === "json") return snap
  if (snap.kind === "map") {
    return { kind: "map", entries: snap.entries.map(([key, value]) => [key, filtered(value, keep)]) }
  }
  const runs: Run[] = []
  for (const unit of unitsIn(snap)) {
    const items = typeof unit.value === "string" ? unit.value : [filtered(unit.value, keep)]
    const kept = keep(unit.id, [unit.id[0], unit.id[1], items, unit.attributes])
    if (kept) runs.push(kept)
  }
  return { kind: snap.kind, runs }
}

export function build(snap: Snap): unknown {
  if (snap.kind === "json") return structuredClone(snap.value)
  if (snap.kind === "map") {
    return new Y.Map(snap.entries.map(([key, value]) => [key, build(value)]))
  }
  if (snap.kind === "list") {
    const list = new Y.Array<unknown>()
    const items = unitsIn(snap).map((unit) => build(unit.value as Snap))
    // So many at a time: Yjs passes what one call adds as arguments, of which there is a limit.
    for (let i = 0; i < items.length; i += 10_000) list.push(items.slice(i, i + 10_000))
    return list
  }
  const text = new Y.Text()
  // Characters go in a run at a time, anything else in a run one by one.
  text.applyDelta(
    snap.runs.flatMap(([, , items, attributes]) => {
      const inserts = typeof items === "string" ? [items] : items.map((item) => build(item) as object)
      return inserts.map((insert) => ({ insert, attributes: attributes ?? {} }))
    }),
  )
  return text
}

type Inserted = { value: unknown; attributes: Attributes }[]

/** What puts `items` in, characters formatted alike in one piece. */
function inserting(items: Inserted): { insert: string | object; attributes: Attributes }[] {
  const ops: { insert: string | object; attributes: Attributes }[] = []
  for (let i = 0; i < items.length; ) {
    const { value, attributes } = items[i]
    if (typeof value !== "string") {
      ops.push({ insert: build(value as Snap) as object, attributes: bare(attributes) })
      i++
      continue
    }
    let chunk = ""
    while (i < items.length && typeof items[i].value === "string" && isDeepStrictEqual(items[i].attributes, attributes)) {
      chunk += items[i++].value as string
    }
    ops.push({ insert: chunk, attributes: bare(attributes) })
  }
  return ops
}

/**
 * Puts characters and embeds into `text`, each with exactly the formatting it says: each lot at its place, counted
 * with those before it in, the places in order. Written in one pass, as each asked for by itself is looked for from
 * the start of the text.
 */
export function insertTexts(text: Y.Text, lots: [index: number, items: Inserted][]): void {
  const delta: object[] = []
  let at = 0
  for (const [index, items] of lots) {
    // No marks, said outright: what stands between is left as it is.
    if (index > at) delta.push({ retain: index - at, attributes: bare({}) })
    append(delta, inserting(items))
    at = index + items.reduce((sum, { value }) => sum + (typeof value === "string" ? value.length : 1), 0)
  }
  text.applyDelta(delta)
}

export function insertText(text: Y.Text, index: number, items: Inserted): void {
  // Where there is no formatting to heed, `insert` finds its place from where it has been before, not from the start.
  const plain = !(text as unknown as { _hasFormatting: boolean })._hasFormatting
    && items.every(({ value, attributes }) => typeof value === "string" && !Object.keys(attributes).length)
  if (!plain) return insertTexts(text, [[index, items]])
  text.insert(index, items.map(({ value }) => value as string).join(""))
}

export interface Formatting {
  at: number
  length: number
  attributes: Attributes
}

/** Formats each of `stretches`, which do not overlap. In one pass, for the reason `insertTexts` is. */
export function formatTexts(text: Y.Text, stretches: Formatting[]): void {
  const delta: object[] = []
  let done = 0
  for (const { at, length, attributes } of [...stretches].sort((a, b) => a.at - b.at)) {
    if (at > done) delta.push({ retain: at - done, attributes: bare({}) })
    delta.push({ retain: length, attributes: bare(attributes) })
    done = at + length
  }
  if (delta.length) text.applyDelta(delta)
}

/** Where each stretch of `snap` is in what was built of it, the two being cut at different places. */
function linkRuns(runs: Run[], made: Sequence, link: (from: UnitId, to: UnitId, length: number) => void): void {
  const fresh = stretches(made, live)
  let at: Stretch | undefined
  let used = 0
  for (const [client, clock, items] of runs) {
    for (let done = 0; done < items.length; ) {
      if (!at || used === at.value.length) {
        at = fresh.next().value as Stretch
        used = 0
      }
      const length = Math.min(items.length - done, at.value.length - used)
      const from: UnitId = [client, clock + done]
      link(from, [at.client, at.clock + used], length)
      done += length
      used += length
    }
  }
}

/** Notes which new ids stand for which old ones, a stretch at a time, after `snap` was built as `made`. */
export function linkStretches(snap: Snap, made: unknown, link: (from: UnitId, to: UnitId, length: number) => void): void {
  if (snap.kind === "map") {
    for (const [key, value] of snap.entries) linkStretches(value, (made as Y.Map<unknown>).get(key), link)
    return
  }
  if (snap.kind === "json") return
  linkRuns(snap.runs, made as Sequence, link)
  if (snap.runs.every(([, , items]) => typeof items === "string")) return
  const fresh = [...units(made as Sequence, live)]
  unitsIn(snap).forEach((unit, i) => {
    if (typeof unit.value !== "string") linkStretches(unit.value, fresh[i].value, link)
  })
}

/** The same, one by one. */
export function linkCopies(snap: Snap, made: unknown, link: (from: UnitId, to: UnitId) => void): void {
  linkStretches(snap, made, ([client, clock], [toClient, toClock], length) => {
    for (let i = 0; i < length; i++) link([client, clock + i], [toClient, toClock + i])
  })
}

/** What is to be set on `length` characters from `at`. */
export interface Setting {
  at: number
  length: number
  marks: [string, unknown][]
}

/** The characters from `at` up to `end`, which are to have `key` as `value`. */
interface MarkRun {
  at: number
  end: number
  key: string
  value: unknown
}

/**
 * Each mark over as many neighbours as are to have the same of it, whatever else they are to have: cut where another
 * mark begins or ends, it would be written once more there.
 */
function markRuns(found: Setting[]): MarkRun[] {
  const runs: MarkRun[] = []
  const latest = new Map<string, MarkRun>()
  for (const { at, length, marks } of found.sort((a, b) => a.at - b.at)) {
    for (const [key, value] of marks) {
      const last = latest.get(key)
      if (last?.end === at && (last.value === value || isDeepStrictEqual(last.value, value))) {
        last.end += length
        continue
      }
      const run = { at, end: at + length, key, value }
      latest.set(key, run)
      runs.push(run)
    }
  }
  return runs
}

/** Marks that stand over the same characters are put on them together. In the order of where they begin. */
function stretchesOf(runs: MarkRun[]): Formatting[] {
  const same = new Map<string, { at: number; length: number; marks: [string, unknown][] }>()
  for (const { at, end, key, value } of runs) {
    const held = same.get(`${at}:${end}`)
    if (held) held.marks.push([key, value])
    else same.set(`${at}:${end}`, { at, length: end - at, marks: [[key, value]] })
  }
  return [...same.values()]
    .sort((a, b) => a.at - b.at)
    .map(({ at, length, marks }) => ({ at, length, attributes: Object.fromEntries(marks) }))
}

/** What `formatTexts` is to be given, one after another: in no set do two stretches overlap. */
export function formattingPasses(found: Setting[]): Formatting[][] {
  const passes: Formatting[][] = []
  for (const stretch of stretchesOf(markRuns(found))) {
    const free = passes.find((pass) => pass.at(-1)!.at + pass.at(-1)!.length <= stretch.at)
    if (free) free.push(stretch)
    else passes.push([stretch])
  }
  return passes
}

/** How many items a text holds, which is what formatting it goes along. */
export function itemsIn(text: Y.Text): number {
  let items = 0
  for (let item = text._start; item; item = item.right) items++
  return items
}

/**
 * How many items `formatAs` will go past in going along a text again and again, which nothing else holds it to. Where
 * there are more than this, it writes once, and leaves more behind.
 */
export const MOST_FORMATTING = { itemsPast: 5_000_000 }

/** What of `text` is not as `want` has it, which holds its units in the order they stand. */
function unlike(text: Y.Text, want: readonly { attributes: Attributes }[]): Setting[] {
  const apart = differences()
  const found: Setting[] = []
  let last: Attributes | undefined
  let at = 0
  for (const unit of units(text, live)) {
    const differs = apart(want[at].attributes, unit.attributes)
    if (differs === last || isDeepStrictEqual(differs, last)) found[found.length - 1].length++
    else found.push({ at, length: 1, marks: Object.entries(differs) })
    last = differs
    at++
  }
  return found
}

/** Formats each unit of `text` as `want` has it. */
export function formatAs(text: Y.Text, want: readonly { attributes: Attributes }[]): void {
  const found = unlike(text, want)
  const passes = formattingPasses(found)
  if (passes.length * itemsIn(text) <= MOST_FORMATTING.itemsPast) {
    for (const pass of passes) formatTexts(text, pass)
    return
  }
  const once = found.filter(({ marks }) => marks.length)
  formatTexts(text, once.map(({ at, length, marks }) => ({ at, length, attributes: Object.fromEntries(marks) })))
}
