/**
 * Where a late character belongs: beside the copy of what it was typed beside, by the links of the change records.
 * Everything here only reads the note. Writes that are planned and not yet made are held as placeholders, so that
 * what was typed after them can be planned beside them.
 */
import * as Y from "yjs"
import type { ChangeRecord, Copy, GoneText, Snap, Step, UnitId } from "./change-types.js"
import { addSpan, unitKey } from "./change-values.js"
import { blocksOf, flavourOf, parentsRead, type Parents } from "./change-tree.js"
import { idsAt, IdRanges, type Range } from "./id-ranges.js"
import { Sequenced } from "./kept-order.js"
import type { Seen } from "./forward-seen.js"
import type { Recorded } from "./live-types.js"
import { OutOfWork, spend } from "./change-work.js"
import { unseenCell } from "./stranded.js"
import { charIn, type Unit } from "./taken-out.js"

/** Where to put something: in `text`, before or after the character `id`; without one, at that end of it. */
export interface Spot {
  text: Y.Text
  id?: UnitId
  side: "after" | "before"
  /** Found by looking around in a text that has gone itself, where erased characters are not copied on. */
  approximate?: boolean
}

/** A stretch of ids that one change moved, and where the one asked about went. */
export interface Move {
  from: UnitId
  length: number
  to: UnitId
  /** An undo, a restore or a repair copied it: it brought back what was gone. */
  back: boolean
  /** No record had it by itself: it was put together from what an action took out and wrote, or from late words. */
  found?: boolean
}

/** Whether what the record copied it brought back. A repair is nobody's. */
const bringsBack = ({ by, restores }: Recorded): boolean => !by || !!restores

/** Every stretch of ids in what a snapshot holds, however deep. */
function runsIn(snap: Snap, found: (id: UnitId, length: number) => void): void {
  if (snap.kind === "json") return
  if (snap.kind === "map") return snap.entries.forEach(([, value]) => runsIn(value, found))
  for (const [client, clock, items] of snap.runs) {
    found([client, clock], items.length)
    if (typeof items !== "string") items.forEach((item) => runsIn(item, found))
  }
}

/** Everything the steps of a record took out, replaced or removed. */
function takenIn(steps: Step[], found: (id: UnitId, length: number) => void): void {
  for (const step of steps) {
    for (const { kind, runs } of step.cuts) runsIn({ kind, runs }, found)
    for (const { snap } of step.removed) runsIn(snap, found)
    for (const { before } of step.values) if (before) runsIn(before, found)
  }
}

/** What was found out of a change, that it moved or that the note had already. */
const sameBy = ({ moved = [], same = [] }: ChangeRecord): Copy[] => [...moved.flat(), ...same]

/** What a change took out for good: what it removed and made no copy of. */
function addErased(record: ChangeRecord, erased: IdRanges): void {
  const { steps, copies, carried = [] } = record
  const copied = new IdRanges()
  for (const [client, clock, , , length] of [...copies, ...carried, ...sameBy(record)]) copied.add([client, clock], length)
  takenIn(steps, (id, length) => {
    for (const [from, to] of copied.without(id, length)) erased.add([id[0], from], to - from)
  })
}

/** The client of the ids of characters that are planned and not written. Yjs gives no client a negative id. */
const PLANNED = -1

export const isPlanned = ([client]: UnitId): boolean => client === PLANNED

/**
 * How much may be looked up, for one update, to tell which of its characters the note has already: what a move of
 * 100,000 takes. Past it they are taken for new: written again or reported, never left out.
 */
export const FORWARD_LIMITS = { lookUps: 2_000_000 }

/** How many clocks share a bucket: small enough to look through, large enough that a long range is in few. */
const BUCKET = 128

/** How much of a stretch is searched in both indexes before going on. */
const LINKED_STRETCH = 1024

/** Values kept by ranges of ids, found without going through them all: a long past has tens of thousands. */
class Ranges<T> {
  private readonly buckets = new Map<string, { clock: number; length: number; value: T }[]>()
  add([client, clock]: UnitId, length: number, value: T): void {
    const range = { clock, length, value }
    this.last = undefined
    for (let at = Math.floor(clock / BUCKET); at * BUCKET < clock + length; at++) {
      const list = this.buckets.get(`${client}:${at}`)
      if (list) list.push(range)
      else this.buckets.set(`${client}:${at}`, [range])
    }
  }
  /** The bucket last asked for: ids are mostly looked up in order. */
  private last?: { client: number; at: number; list: { clock: number; length: number; value: T }[] | undefined }
  private bucket(client: number, at: number): { clock: number; length: number; value: T }[] | undefined {
    if (this.last?.client !== client || this.last.at !== at) this.last = { client, at, list: this.buckets.get(`${client}:${at}`) }
    return this.last.list
  }

  /** Newest first, each with how far into its range `id` is, and how much of it is left from there. */
  find([client, clock]: UnitId): { value: T; offset: number; left: number }[] {
    const found: { value: T; offset: number; left: number }[] = []
    const list = this.bucket(client, Math.floor(clock / BUCKET))
    for (let i = (list?.length ?? 0) - 1; i >= 0; i--) {
      const range = list![i]
      const offset = clock - range.clock
      if (offset >= 0 && offset < range.length) found.push({ value: range.value, offset, left: range.length - offset })
    }
    return found
  }

  /** How many of the `length` ids from `id` on come before the next range that starts after it. */
  unstarted([client, clock]: UnitId, length: number): number {
    for (let at = Math.floor(clock / BUCKET); at * BUCKET < clock + length; at++) {
      for (const range of this.buckets.get(`${client}:${at}`) ?? []) {
        if (range.clock > clock && range.clock < clock + length) length = range.clock - clock
      }
    }
    return length
  }

  /** The first clock from `clock` on, short of `end`, that some range holds. */
  first(client: number, clock: number, end: number): number | undefined {
    for (let at = Math.floor(clock / BUCKET); at * BUCKET < end; at++) {
      const from = Math.max(clock, at * BUCKET)
      const to = Math.min(end, (at + 1) * BUCKET)
      let found = to
      for (const range of this.buckets.get(`${client}:${at}`) ?? []) {
        if (range.clock < found && range.clock + range.length > from) found = Math.max(range.clock, from)
      }
      if (found < to) return found
    }
    return undefined
  }
}

/** Whether `type` is still in the note. */
export function attached(doc: Y.Doc, type: Y.AbstractType<unknown>): boolean {
  const blocks = blocksOf(doc) as unknown
  let current = type
  while (current !== blocks) {
    const item = current._item
    if (!item || item.deleted) return false
    current = item.parent as Y.AbstractType<unknown>
  }
  return true
}

/** The item holding `id`, if it is in a text that is still in the note. */
export function itemAt(doc: Y.Doc, id: UnitId): Y.Item | null {
  if (Y.getState(doc.store, id[0]) <= id[1]) return null
  const item: unknown = Y.getItem(doc.store, Y.createID(id[0], id[1]))
  if (!(item instanceof Y.Item) || !(item.parent instanceof Y.Text)) return null
  return attached(doc, item.parent as unknown as Y.AbstractType<unknown>) ? item : null
}

/** The ids from `id` on, going left or right through the items of its text, erased ones too. */
function* along(item: Y.Item, id: UnitId, step: -1 | 1): Generator<UnitId> {
  let offset = id[1] - item.id.clock
  for (let one: Y.Item | null = item; one; ) {
    for (let i = offset; i >= 0 && i < one.length; i += step) yield [one.id.client, one.id.clock + i]
    one = step < 0 ? one.left : one.right
    offset = one && step < 0 ? one.length - 1 : 0
  }
}

interface Search {
  side: Spot["side"]
  seen: Set<string>
  /** A link was followed that no record had by itself: nothing is put where nobody can see it for such a link. */
  found?: boolean
}

/** A stretch of typing as it is kept with the order of the text that has gone. */
function typedAt(run: Unit[]): Omit<GoneText, "block" | "path" | "text"> {
  const [{ erased, format, origin, right }] = run
  const order: GoneText["order"] = []
  for (const { id } of run) addSpan(order, id, 1)
  return {
    order,
    ...(erased && { erased: [[0, run.length]] }),
    ...(format && { marks: [[0, run.length]] }),
    ...(origin && { after: origin }),
    ...(right && { before: right }),
    ...(!origin && !right && { alone: true }),
  }
}

export class Places {
  private links?: Ranges<Move>
  private ours?: IdRanges
  /** The same by where they went. */
  private sources?: Ranges<Move>
  private readonly moves: Move[] = []
  /** What had been erased before its text went, and the format marks there. */
  readonly erasedFirst = new IdRanges()
  readonly marksGone = new IdRanges()
  private readonly held = new IdRanges()
  private orders?: Ranges<Sequenced>
  private byText?: Map<string, Sequenced>
  private erasures?: IdRanges
  private readonly planned = new Map<string, Spot>()
  private plannedCount = 0
  /**
   * Gone texts in which nothing was found for a word taken out unseen. Nothing will be for the others in them either,
   * until something is copied, and each would otherwise be looked for through the whole text.
   */
  readonly nowhere = new Set<Sequenced>()
  /** Originals that a planned write takes out of the text they are in. */
  private readonly leaving = new Set<string>()

  /** Where words go is asked only of what the records say was copied, not of what was found to be the same. */
  writtenOnly = false

  /** What the sender is known to have had as they typed. */
  seen: Seen = () => false

  /** By key, the units of the sender's that this update added and that are to be placed. */
  typed: ReadonlyMap<string, unknown> = new Map()
  private readonly settled = new Set<string>()
  private lookUps = FORWARD_LIMITS.lookUps

  /** `records` is asked for only once something has to be looked up: an ordinary key never does. */
  constructor(
    readonly doc: Y.Doc,
    private readonly records: () => readonly Recorded[],
  ) {}

  /** The item last found: the next character is mostly in the same one. Only while the note is read, and not written to. */
  private lastShown?: Y.Item

  /** The note has been written to since it was read. */
  written(): void {
    this.lastShown = undefined
  }

  /** The item of `id`, if it can be seen and no planned write takes it away. */
  shown(id: UnitId): Y.Item | null {
    const near = this.lastShown
    const held = near && near.id.client === id[0] && id[1] >= near.id.clock && id[1] < near.id.clock + near.length
    const item = held ? near : itemAt(this.doc, id)
    if (!item || item.deleted) return null
    this.lastShown = item
    return this.leaving.size && this.leaving.has(unitKey(id)) ? null : item
  }

  /** Whether what is in `text` can be seen: its block can be reached from the page, and a cell's row and column are there. */
  private onShow(text: Y.Text): boolean {
    let on = this.texts.get(text)
    if (on === undefined) this.texts.set(text, (on = this.reached(text) && !unseenCell(blocksOf(this.doc), text)))
    return on
  }
  private readonly texts = new Map<Y.Text, boolean>()
  private parents?: Parents

  private reached(text: Y.Text): boolean {
    const blocks = blocksOf(this.doc)
    let item = text._item
    while (item && (item.parent as unknown) !== blocks) item = (item.parent as Y.AbstractType<unknown>)._item
    this.parents ??= parentsRead(blocks)
    const seen = new Set<string>()
    for (let block = item?.parentSub ?? undefined; block !== undefined && !seen.has(block); block = this.parents(block)) {
      if (flavourOf(blocks.get(block)) === "affine:page") return true
      seen.add(block)
    }
    return false
  }

  /**
   * The item of `id`, if somebody looking at the note can see it. What only hangs in the document, in a block that nothing
   * lists or a cell of no row, is not in the note to anybody: no word is left out for it, and none is put there.
   */
  inView(id: UnitId): Y.Item | null {
    const item = this.shown(id)
    return item && this.onShow(item.parent as Y.Text) ? item : null
  }

  /** What stands there, as it is compared, if it can be seen. */
  charAt(id: UnitId): string | undefined {
    const item = this.shown(id)
    return item ? charIn(item.content, id[1] - item.id.clock) : undefined
  }

  /** A format mark in a text of the note: it takes no room, and nothing is copied from it. */
  private mark(id: UnitId): boolean {
    return itemAt(this.doc, id)?.content instanceof Y.ContentFormat
  }

  /**
   * The character `id`, or in a text of the note the first from it on that says where it stands: one that is there, or
   * that was copied. A mark does not, nor does what went and has no copy, which a mark that was taken out is too.
   * Records are read only once something there has gone, which an ordinary key does not meet.
   */
  next(id: UnitId): UnitId | undefined {
    const item = itemAt(this.doc, id)
    if (!item) return id
    // An item at a time, as what lies ahead may be a very large erasure.
    let offset = id[1] - item.id.clock
    for (let one: Y.Item | null = item; one; one = one.right, offset = 0) {
      const { client, clock } = one.id
      if (!one.deleted) {
        if (one.content instanceof Y.ContentFormat) continue
        return [client, clock + offset]
      }
      this.indexLinks()
      const copied = this.links!.first(client, clock + offset, clock + one.length)
      if (copied !== undefined) return [client, copied]
    }
    return undefined
  }

  /** It has been decided where these go, or that they stay. */
  settle(ids: readonly { id: UnitId }[]): void {
    for (const { id } of ids) this.settled.add(unitKey(id))
  }

  /**
   * A unit of the sender's that nothing has been decided of. It may have been typed since the one being placed, where
   * it now stands between that one and what that one was typed beside, so it says nothing about where that goes.
   */
  private undecided(id: UnitId): boolean {
    const key = unitKey(id)
    return this.typed.has(key) && !this.settled.has(key)
  }

  /** Whether `id` is in a text of the note and no longer to be seen there. */
  dropped(id: UnitId): boolean {
    return !!itemAt(this.doc, id) && !this.shown(id)
  }

  private addLink([client, clock, toClient, toClock, length]: Copy, back = false, found = false): void {
    const move: Move = { from: [client, clock], length, to: [toClient, toClock], back, found }
    this.moves.push(move)
    this.links!.add(move.from, length, move)
    this.sources!.add(move.to, length, move)
  }

  private indexLinks(): void {
    if (this.links) return
    this.links = new Ranges()
    this.sources = new Ranges()
    const all = this.records()
    for (const one of all) for (const copy of one.record.copies) this.addLink(copy, bringsBack(one))
    for (const one of all) for (const copy of one.record.carried ?? []) this.addLink(copy, bringsBack(one))
    for (const { record } of all) for (const copy of sameBy(record)) this.addLink(copy, false, true)
  }

  /** The characters the gateway wrote for late words. */
  forwarded(): IdRanges {
    if (!this.ours) {
      this.ours = new IdRanges()
      for (const { record } of this.records()) for (const [client, clock, length] of record.forwarded ?? []) this.ours.add([client, clock], length)
    }
    return this.ours
  }

  /** The characters that stayed where the gateway took the second copy of them out, at `since` or later. */
  keptOfTwo(since: number): IdRanges {
    const kept = new IdRanges()
    const twins = this.records().flatMap(({ record }) => record.twins ?? [])
    for (const { pairs } of twins.filter(({ at }) => at >= since)) {
      for (const [, , client, clock, length] of pairs) kept.add([client, clock], length)
    }
    return kept
  }

  /** The first clock from `clock` on, short of `end`, of a character that anything was copied from or to. */
  linked(client: number, clock: number, end: number): number | undefined {
    this.indexLinks()
    // A stretch at a time: the side that holds none of them would otherwise be searched to the end at every call.
    for (let at = clock; at < end; ) {
      const to = Math.min(end, at - (at % LINKED_STRETCH) + LINKED_STRETCH)
      const from = this.links!.first(client, at, to)
      const found = this.sources!.first(client, at, from ?? to) ?? from
      if (found !== undefined) return found
      at = to
    }
    return undefined
  }

  /**
   * How many characters from `id` on are as it is: held in the same item, and copied from and to the same places one
   * along. What is found of the first holds for all of them.
   */
  alike(id: UnitId): number {
    if (isPlanned(id) || Y.getState(this.doc.store, id[0]) <= id[1]) return 1
    // Whatever is held there, which may be no more than that something was.
    const held = Y.getItem(this.doc.store, Y.createID(id[0], id[1]))
    this.indexLinks()
    let length = held.id.clock + held.length - id[1]
    for (const { left } of this.links!.find(id)) length = Math.min(length, left)
    for (const { left } of this.sources!.find(id)) length = Math.min(length, left)
    return this.sources!.unstarted(id, this.links!.unstarted(id, length))
  }

  /** Whether `id`, or one it was copied from, is among `ids`. No, once there has been too much to look up. */
  isFrom(ids: IdRanges, id: UnitId): boolean {
    this.indexLinks()
    const seen = new Set<string>()
    for (const next = [id]; next.length && this.lookUps >= 0; this.lookUps--) {
      const one = next.pop()!
      if (ids.has(one)) return true
      if (seen.has(unitKey(one))) continue
      seen.add(unitKey(one))
      for (const { value: { from }, offset } of this.sources!.find(one)) next.push([from[0], from[1] + offset])
    }
    return false
  }

  /** From now on these are known to be the same characters. */
  link(copies: readonly Copy[]): void {
    this.indexLinks()
    for (const copy of copies) this.addLink(copy, false, true)
  }

  /** What each action took out to write it elsewhere, by the records: its deletion has been answered. */
  movedAway(): Copy[][] {
    return this.records().flatMap(({ record }) => record.moved ?? [])
  }

  /** Counts what is looked up to tell which characters are the same. */
  look(steps = 1): void {
    spend(steps)
    if ((this.lookUps -= steps) < 0) throw new OutOfWork()
  }

  /** What the character was copied from, and to, in one step. */
  private nextTo(id: UnitId): UnitId[] {
    this.indexLinks()
    const near: UnitId[] = []
    for (const { value: { to }, offset } of this.links!.find(id)) near.push([to[0], to[1] + offset])
    for (const { value: { from }, offset } of this.sources!.find(id)) near.push([from[0], from[1] + offset])
    this.look(1 + near.length)
    return near
  }

  private out?: IdRanges
  /** Whether an action has taken `id` out to write it elsewhere. */
  away(id: UnitId): boolean {
    if (!this.out) {
      this.out = new IdRanges()
      for (const [client, clock, , , length] of this.movedAway().flat()) this.out.add([client, clock], length)
    }
    return this.out.has(id)
  }

  /** Every other id the character has, or had: the nearest first. */
  *others(id: UnitId): Generator<UnitId> {
    const first = this.nextTo(id)
    // As a rule it has one or none, and that is the one looked for.
    yield* first
    if (!first.length) return
    const seen = new Set([id, ...first].map(unitKey))
    for (const next = [...first]; next.length; ) {
      for (const other of this.nextTo(next.pop()!)) {
        const key = unitKey(other)
        if (seen.has(key)) continue
        seen.add(key)
        next.push(other)
        yield other
      }
    }
  }

  /** The first of them that `test` holds for, or none once there has been more to look up than one update may have. */
  other(id: UnitId, test: (other: UnitId) => boolean): UnitId | undefined {
    if (this.lookUps < 0) return undefined
    try {
      for (const other of this.others(id)) if (test(other)) return other
    } catch (error) {
      if (!(error instanceof OutOfWork)) throw error
    }
    return undefined
  }

  /** The character `id` as it can be seen, or is about to be, under another id. */
  inSight(id: UnitId): UnitId | undefined {
    return this.other(id, (other) => isPlanned(other) || !!this.inView(other))
  }

  /** What the character `id` is, if it or any of its copies can be seen, or is among what `taken` can still read. */
  charOf(id: UnitId, taken: (id: UnitId) => string | undefined): string | undefined {
    const read = (one: UnitId): string | undefined => {
      const char = taken(one)
      const item = char === undefined ? this.shown(one) : null
      return item ? charIn(item.content, one[1] - item.id.clock) : char
    }
    const own = read(id)
    if (own !== undefined) return own
    for (const other of this.others(id)) {
      const char = read(other)
      if (char !== undefined) return char
    }
    return undefined
  }

  /** Every stretch that was moved, those planned too. */
  allMoves(): readonly Move[] {
    this.indexLinks()
    return this.moves
  }

  movesOf(id: UnitId): Move[] {
    this.indexLinks()
    return this.links!.find(id)
      .filter(({ value: { found } }) => !(found && this.writtenOnly))
      .map(({ value: { to, ...move }, offset }) => ({ ...move, to: [to[0], to[1] + offset] }))
  }

  copiesOf(id: UnitId): UnitId[] {
    return this.movesOf(id).map((move) => move.to)
  }

  /** Plans `ids` as copied to `spot`, one after another, and answers with what stands for the copies until then. */
  plan(ids: UnitId[], spot: Spot): UnitId[] {
    this.indexLinks()
    this.nowhere.clear()
    let beside = spot
    return ids.map((id) => {
      const stand: UnitId = [PLANNED, this.plannedCount++]
      this.planned.set(unitKey(stand), beside)
      this.addLink([...id, ...stand, 1])
      if (this.shown(id)) this.leaving.add(unitKey(id))
      beside = { text: spot.text, id: stand, side: "after" }
      return stand
    })
  }

  /** What the changes made before the update that has just arrived, the last of the records, took out for good. */
  private erasedEarlier(): IdRanges {
    if (!this.erasures) {
      const erasures = new IdRanges()
      for (const { record } of this.records().slice(0, -1)) addErased(record, erasures)
      this.erasures = erasures
    }
    return this.erasures
  }

  /**
   * The stretches of the `length` ids from `id` on that are not known to have been erased already, by the order kept of
   * their text or by an earlier change.
   */
  unerased(id: UnitId, length: number): Range[] {
    this.indexGone()
    return this.erasedFirst.without(id, length).flatMap(([from, to]) => this.erasedEarlier().without([id[0], from], to - from))
  }

  erasedBefore(id: UnitId): boolean {
    return this.unerased(id, 1).length === 0
  }

  /** Those ids in stretches, each with the gone text that holds it, if one does. */
  holders(id: UnitId, length: number): { from: number; to: number; gone?: Sequenced }[] {
    this.indexGone()
    const found: { from: number; to: number; gone?: Sequenced }[] = this.held.without(id, length).map(([from, to]) => ({ from, to }))
    for (const [start, end] of this.held.within(id, length)) {
      for (let from = start; from < end; ) {
        const { value: gone, left } = this.orders!.find([id[0], from])[0]
        const to = Math.min(end, from + left)
        found.push({ from, to, gone })
        from = to
      }
    }
    return found.sort((a, b) => a.from - b.from)
  }

  /** The order of each gone text, as the records have it. */
  private indexGone(): void {
    if (this.orders) return
    this.orders = new Ranges()
    this.byText = new Map()
    for (const { record } of this.records()) for (const gone of record.gone ?? []) this.list(gone)
  }

  private list(entry: GoneText): Sequenced {
    const key = unitKey(entry.text)
    let text = this.byText!.get(key)
    if (!text) this.byText!.set(key, (text = new Sequenced(entry.block, entry.path, entry.text)))
    text.add(entry)
    for (const [client, clock, length] of entry.order) {
      this.orders!.add([client, clock], length, text)
      this.held.add([client, clock], length)
    }
    for (const [client, clock, length] of idsAt(entry.order, entry.erased ?? [])) this.erasedFirst.add([client, clock], length)
    for (const [client, clock, length] of idsAt(entry.order, entry.marks ?? [])) this.marksGone.add([client, clock], length)
    return text
  }

  goneHolding(id: UnitId): Sequenced | undefined {
    this.indexGone()
    return this.orders!.find(id)[0]?.value
  }

  /** The text of `block` that went last, if it has one that did. */
  lastOf(block: string): Sequenced | undefined {
    this.indexGone()
    return [...this.byText!.values()].filter((text) => text.block === block && String(text.path) === "prop:text").at(-1)
  }

  goneText(id: UnitId): Sequenced | undefined {
    this.indexGone()
    return this.byText!.get(unitKey(id))
  }

  /**
   * Keeps the order of a gone text as the page that typed saw it, so that what follows finds its neighbours.
   * `run` is one stretch of typing, and `listed` is told of it, to be kept with the update's record.
   */
  extend(run: Unit[], listed: GoneText[]): Sequenced | undefined {
    const [first] = run
    const near = first.origin ?? first.right
    const gone = near ? this.goneHolding(near) : first.parent ? this.goneText(first.parent) : undefined
    if (!gone || this.goneHolding(first.id)) return gone
    const entry: GoneText = { block: gone.block, path: gone.path, text: gone.text, ...typedAt(run) }
    listed.push(entry)
    return this.list(entry)
  }

  /** The ids from `id` on, going left or right in the text that holds it, or held it. */
  *from(id: UnitId, step: -1 | 1): Generator<UnitId> {
    const item = itemAt(this.doc, id)
    if (item) return yield* along(item, id, step)
    const ids = this.goneHolding(id)?.ids
    if (!ids) return yield id
    yield* ids.from(id, step)
  }

  /** Where `id` itself stands, seen or not, or if a link was `found` to it, where it can be seen. */
  private own(id: UnitId, { side, found }: Pick<Search, "side" | "found">): Spot | null {
    const stand = isPlanned(id) ? this.planned.get(unitKey(id)) : undefined
    if (stand) return { text: stand.text, id, side }
    const item = itemAt(this.doc, id)
    return item && (!found || this.onShow(item.parent as Y.Text)) ? { text: item.parent as Y.Text, id, side } : null
  }

  /** A copy in a text that has gone since has its neighbours there to go by. */
  private aroundGone(copy: UnitId, search: Search): Spot | null {
    return this.nearBy(copy, search) ?? this.nearBy(copy, { ...search, side: search.side === "after" ? "before" : "after" })
  }

  /** Where a character that is, or was, `id` can be seen, or where a copy of it stands. */
  private spotOf(id: UnitId, search: Search, exact: boolean, copied = false): Spot | null {
    const here = this.own(id, search)
    if (here && (isPlanned(id) || this.shown(id))) return here
    const through = this.throughCopies(id, search, exact)
    if (through && !through.approximate) return through
    // A copy that was erased since still says where it stood.
    return (copied && here) || through
  }

  /** A spot found by looking around: the one `copy` led to, or else its neighbours' where nothing exact is held. */
  private roundabout(spot: Spot | null, copy: UnitId, search: Search, held: boolean): Spot | null {
    const near = spot ?? (held ? null : this.aroundGone(copy, search))
    return near && { ...near, approximate: true }
  }

  /** The spot of a copy of `id`: an exact one, or else the first found by looking around. */
  private throughCopies(id: UnitId, search: Search, exact: boolean): Spot | null {
    let around: Spot | null = null
    for (const { to: copy, found } of this.movesOf(id)) {
      const key = unitKey(copy)
      if (search.seen.has(key)) continue
      search.seen.add(key)
      const onward = found ? { ...search, found } : search
      const spot = this.spotOf(copy, onward, exact || !!around, true)
      if (spot && !spot.approximate) return spot
      around ??= this.roundabout(spot, copy, onward, exact || !!around)
    }
    return around
  }

  /** How many ids stand before the one `spot` names. */
  private depth({ text, id }: Spot): number {
    if (isPlanned(id!)) {
      const beside = this.planned.get(unitKey(id!))!
      return beside.id ? this.depth(beside) + 0.5 : beside.side === "after" ? Infinity : -1
    }
    let before = 0
    for (let item = text._start; item; item = item.right) {
      const offset = id![1] - item.id.clock
      if (item.id.client === id![0] && offset >= 0 && offset < item.length) return before + offset
      before += item.length
    }
    return before
  }

  /**
   * Of an exact spot and a nearer character's roundabout one, that which is further towards what was typed: the
   * words between them in the old text are only known to be in this order where the exact one is.
   */
  private further(exact: Spot, around: Spot): Spot {
    if (exact.text !== around.text || !exact.id || !around.id) return around
    const past = this.depth(exact) - this.depth(around)
    return (exact.side === "after" ? past > 0 : past < 0) ? exact : around
  }

  /** A mark is nothing to stand beside, nor is a word not yet placed: what was typed after it may have moved. */
  private noGuide(id: UnitId): boolean {
    return !!this.mark(id) || this.undecided(id)
  }

  /** The nearest spot from `id` towards the side it is wanted on: one that is exact, if there is any. */
  near(id: UnitId, side: Spot["side"]): Spot | null {
    return this.nearBy(id, { side, seen: new Set() })
  }

  private nearBy(id: UnitId, search: Search): Spot | null {
    let around: Spot | null = null
    for (const one of this.from(id, search.side === "after" ? -1 : 1)) {
      if (this.noGuide(one)) continue
      const spot = this.spotOf(one, search, !!around)
      if (spot && !spot.approximate) return around ? this.further(spot, around) : spot
      around ??= spot
    }
    return around ?? this.own(id, search)
  }

  /** What of `id`'s has been taken elsewhere, looking left past what was only erased. */
  moved(id: UnitId): UnitId | undefined {
    for (const one of this.from(id, -1)) {
      if (this.undecided(one)) continue
      if (this.shown(one)?.countable) return undefined
      if (this.copiesOf(one).length) return one
    }
    return undefined
  }

  /** Whether `at` was typed by somebody who had seen `id` taken elsewhere. */
  knewOfMove(at: UnitId, id: UnitId): boolean {
    return this.movesOf(id).some(({ to }) => this.seen(at, to))
  }

  /** For a text with nothing in it to go by: the one in the block that a change of kind put in its place. */
  successor(gone: Sequenced): Spot | null {
    const renames = new Map(this.records().flatMap(({ record }) => record.replaced))
    const seen = new Set<string>()
    let block = gone.block
    while (renames.has(block) && !seen.has(block)) {
      seen.add(block)
      block = renames.get(block)!
    }
    if (!seen.size || gone.path.length !== 1) return null
    const text = blocksOf(this.doc).get(block)?.get(gone.path[0])
    return text instanceof Y.Text ? { text, side: "after" } : null
  }

  /** The same for a text whose words all went elsewhere first and were erased there: of the text they were in last. */
  successorOfCopies(gone: Sequenced, seen = new Set<Sequenced>()): Spot | null {
    if (seen.has(gone)) return null
    seen.add(gone)
    const here = this.successor(gone)
    if (here) return here
    for (const id of gone.ids.all()) {
      this.look()
      for (const copy of this.copiesOf(id)) {
        const next = this.goneHolding(copy)
        const spot = next && this.successorOfCopies(next, seen)
        if (spot) return spot
      }
    }
    return null
  }
}

/**
 * In a text that is still there, only what was typed strictly inside a moved part moves: at its end, somebody who
 * had seen it taken away writes the very same. So does somebody who typed inside it knowing it had gone, as an undo
 * does, and what they typed is where they meant it.
 */
function insideMoved(places: Places, unit: Unit): boolean {
  const { origin } = unit
  const right = unit.right && places.next(unit.right)
  if (!right || !places.dropped(right) || !places.copiesOf(right).length) return false
  const moved = origin ? places.moved(origin) : right
  return !!moved && !places.knewOfMove(unit.id, moved)
}

/** In a text that has gone, the unit has its own place in the kept order, to look left and right from. */
function amongGone(places: Places, unit: Unit, gone: Sequenced): Spot | null {
  // What was typed at the start of a text goes with what stood after it.
  const sides = unit.origin || unit.taken ? (["after", "before"] as const) : (["before", "after"] as const)
  const first = places.near(unit.id, sides[0])
  if (first && !first.approximate) return first
  const second = places.near(unit.id, sides[1])
  // A neighbour found exactly, on the other side, is better than one found roundabout.
  if (second && !second.approximate) return second
  return first ?? second ?? places.successorOfCopies(gone)
}

/** Without the order, its two neighbours are all there is to go by. */
function besideNeighbours(places: Places, { origin, right }: Unit): Spot | null {
  return (origin && places.near(origin, "after")) || (right && places.near(right, "before")) || null
}

/** Where in a text that has gone `unit` belongs, asked of each such text only until it is known to have no such place. */
function inGone(places: Places, unit: Unit, gone: Sequenced): Spot | null {
  if (!unit.taken) return amongGone(places, unit, gone)
  if (places.nowhere.has(gone)) return null
  const spot = amongGone(places, unit, gone)
  if (!spot) places.nowhere.add(gone)
  return spot
}

/** Where `unit` belongs: `false` if it is where it should be, `null` if nowhere can be found. */
export function destination(places: Places, unit: Unit): Spot | false | null {
  if (places.shown(unit.id)) {
    if (unit.format || !insideMoved(places, unit)) return false
  } else if (itemAt(places.doc, unit.id) && !places.copiesOf(unit.id).length) {
    // Erased by somebody who saw it.
    return false
  }
  const gone = places.goneHolding(unit.id)
  return gone ? inGone(places, unit, gone) : besideNeighbours(places, unit)
}
