/**
 * The characters a change took out, and what else was copied from the same place, by a split, a restore or an undo.
 * Worked by stretches of ids, never one id at a time, and only outwards from what was taken out: a long history copies
 * millions.
 */
import * as Y from "yjs"
import type { Copy, UnitId } from "./change-types.js"

/** Ids in a row from one writer. */
export interface Stretch {
  client: number
  clock: number
  length: number
}

interface Link extends Stretch {
  toClient: number
  toClock: number
  /** Which of the records made since the change stated this copy, counted from 1. 0 for one made before that. */
  made: number
  /** Stated by the change itself. */
  own: boolean
}

/** What one record says was copied. */
export type Stated = { copies: Copy[]; carried?: Copy[] }

interface Entry<T> extends Stretch {
  of: T
}

/** Stretches that can be asked which of them touch another, whether or not they overlap each other. */
class Index<T> {
  private readonly writers = new Map<number, Writer<T>>()

  constructor(entries: readonly Entry<T>[]) {
    for (const entry of entries) {
      const writer = this.writers.get(entry.client)
      if (writer) writer.sorted.push(entry)
      else this.writers.set(entry.client, { sorted: [entry], ends: [] })
    }
    for (const writer of this.writers.values()) {
      writer.sorted.sort((a, b) => a.clock - b.clock)
      furthest(writer, 1, 0, writer.sorted.length)
    }
  }

  touching(client: number, start: number, end: number): Entry<T>[] {
    const writer = this.writers.get(client)
    const found: Entry<T>[] = []
    if (writer) search(writer, { start, end, found }, 1, [0, writer.sorted.length])
    return found
  }
}

/** One writer's stretches in order of their start, and for each node of a tree over them the furthest end. */
interface Writer<T> {
  sorted: Entry<T>[]
  ends: number[]
}

function furthest<T>(writer: Writer<T>, node: number, from: number, to: number): number {
  const { sorted, ends } = writer
  if (to - from === 1) return (ends[node] = sorted[from].clock + sorted[from].length)
  const mid = (from + to) >> 1
  const left = furthest(writer, node * 2, from, mid)
  return (ends[node] = Math.max(left, furthest(writer, node * 2 + 1, mid, to)))
}

interface Search<T> {
  start: number
  end: number
  found: Entry<T>[]
}

function search<T>(writer: Writer<T>, asked: Search<T>, node: number, [from, to]: Range): void {
  const { sorted, ends } = writer
  if (ends[node] <= asked.start || sorted[from].clock >= asked.end) return
  if (to - from === 1) {
    asked.found.push(sorted[from])
    return
  }
  const mid = (from + to) >> 1
  search(writer, asked, node * 2, [from, mid])
  search(writer, asked, node * 2 + 1, [mid, to])
}

type Range = [start: number, end: number]

/** The ids gone through so far. */
class Seen {
  /** By writer: ranges that neither touch nor overlap, in order. */
  private readonly writers = new Map<number, Range[]>()

  /** Takes the range, and answers with the parts of it that had not been taken. */
  take(client: number, start: number, end: number): Range[] {
    let ranges = this.writers.get(client)
    if (!ranges) this.writers.set(client, (ranges = []))
    const first = firstEndingFrom(ranges, start)
    let from = start
    let low = start
    let high = end
    let past = first
    const fresh: Range[] = []
    for (; past < ranges.length && ranges[past][0] <= end; past++) {
      const [taken, until] = ranges[past]
      if (taken > from) fresh.push([from, taken])
      from = Math.max(from, until)
      low = Math.min(low, taken)
      high = Math.max(high, until)
    }
    if (from < end) fresh.push([from, end])
    ranges.splice(first, past - first, [low, high])
    return fresh
  }
}

function firstEndingFrom(ranges: readonly Range[], start: number): number {
  let low = 0
  let high = ranges.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (ranges[mid][1] < start) low = mid + 1
    else high = mid
  }
  return low
}

/** A stretch of what the change took out, or part of one, and the first place it was copied from. */
interface Rooted extends Stretch {
  rootClient: number
  rootClock: number
  /** The newest of the copies between the two, as a link's `made`. */
  made: number
}

interface Step extends Rooted {
  /** Where it has been followed back to. */
  hops: number
}

function linksOf(record: Stated, made: number, own: boolean, links: Link[]): void {
  for (const copies of [record.copies, record.carried ?? []]) {
    for (const [client, clock, toClient, toClock, length] of copies) {
      links.push({ client, clock, toClient, toClock, length, made, own })
    }
  }
}

/** One copy back from `step`: where each part of it came from, by the last copy listed that made the part. */
function backFrom(step: Step, back: Index<[Link, number]>, rooted: Rooted[]): Step[] {
  const before: Step[] = []
  const claimed = new Seen()
  const end = step.rootClock + step.length
  const made = back.touching(step.rootClient, step.rootClock, end).sort((a, b) => b.of[1] - a.of[1])
  for (const { clock, length, of: [link] } of made) {
    const parts = claimed.take(0, Math.max(step.rootClock, clock), Math.min(end, clock + length))
    for (const [start, stop] of parts) {
      before.push({
        ...part(step, start - step.rootClock, stop - start),
        rootClient: link.client,
        rootClock: link.clock + (start - link.toClock),
        made: Math.max(step.made, link.made),
        hops: step.hops + 1,
      })
    }
  }
  for (const [start, stop] of claimed.take(0, step.rootClock, end)) rooted.push(part(step, start - step.rootClock, stop - start))
  return before
}

const part = <T extends Rooted>(whole: T, offset: number, length: number): T => ({
  ...whole,
  clock: whole.clock + offset,
  rootClock: whole.rootClock + offset,
  length,
})

/** Each part of what was taken out, followed back to what it was first copied from. */
function rootsOf(taken: readonly Stretch[], links: readonly Link[]): Rooted[] {
  const back = new Index(links.map((link, i): Entry<[Link, number]> =>
    ({ client: link.toClient, clock: link.toClock, length: link.length, of: [link, i] })))
  const rooted: Rooted[] = []
  const steps: Step[] = taken.map((one) => ({ ...one, rootClient: one.client, rootClock: one.clock, made: 0, hops: 0 }))
  for (let step = steps.pop(); step; step = steps.pop()) {
    // A stored record is data from outside this run: a loop in it must not hang the helper.
    if (step.hops > links.length) rooted.push(step)
    else for (const one of backFrom(step, back, rooted)) steps.push(one)
  }
  return rooted
}

/** A stretch of ids, and what it was copied from in the first place. */
interface Copied extends Stretch {
  rootClient: number
  rootClock: number
  made: number
}

/** What was taken out was first copied from, and every copy of that and of those, but not through the change's own. */
function familyOf(rooted: readonly Rooted[], links: readonly Link[]): Copied[] {
  const onward = new Index(links.map((link): Entry<Link> =>
    ({ client: link.client, clock: link.clock, length: link.length, of: link })))
  // What the change made itself counts as gone through: whoever else states the same copy, as the write that made a
  // carried one does, it is the words where the change put them.
  const seen = new Seen()
  for (const link of links) if (link.own) seen.take(link.toClient, link.toClock, link.toClock + link.length)
  const family: Copied[] = []
  for (const { rootClient, rootClock, length } of rooted) {
    for (const [start, stop] of seen.take(rootClient, rootClock, rootClock + length)) {
      family.push({ client: rootClient, clock: start, length: stop - start, rootClient, rootClock: start, made: 0 })
    }
  }
  // The list grows as it is gone through.
  for (let i = 0; i < family.length; i++) {
    const from = family[i]
    for (const { of: link } of onward.touching(from.client, from.clock, from.clock + from.length)) {
      const start = Math.max(from.clock, link.clock)
      const stop = Math.min(from.clock + from.length, link.clock + link.length)
      const to = link.toClock + (start - link.clock)
      for (const [low, high] of seen.take(link.toClient, to, to + (stop - start))) {
        family.push({
          client: link.toClient,
          clock: low,
          length: high - low,
          rootClient: from.rootClient,
          rootClock: from.rootClock + (start - from.clock) + (low - to),
          made: Math.max(from.made, link.made),
        })
      }
    }
  }
  return family
}

/** The parts of `stretch` that are in the note, by `there`. */
function inTheNote(doc: Y.Doc, stretch: Copied, there: (item: Y.Item) => boolean): Copied[] {
  const found: Copied[] = []
  const end = Math.min(stretch.clock + stretch.length, Y.getState(doc.store, stretch.client))
  for (let clock = stretch.clock; clock < end;) {
    const struct: unknown = Y.getItem(doc.store, Y.createID(stretch.client, clock))
    const { id, length } = struct as Y.Item
    const next = Math.min(end, id.clock + length)
    if (struct instanceof Y.Item && !struct.deleted && there(struct)) {
      const offset = clock - stretch.clock
      found.push({ ...stretch, clock, rootClock: stretch.rootClock + offset, length: next - clock })
    }
    clock = next
  }
  return found
}

/** Calls `each` for every pair of ids, one from `one` and one from `other`, that have the same root. */
function paired(one: Rooted, other: Entry<Copied>, each: (mine: UnitId, theirs: UnitId) => void): void {
  const start = Math.max(one.rootClock, other.clock)
  const stop = Math.min(one.rootClock + one.length, other.clock + other.length)
  for (let root = start; root < stop; root++) {
    each([one.client, one.clock + (root - one.rootClock)], [other.of.client, other.of.clock + (root - other.clock)])
  }
}

const byRoot = (all: readonly Copied[]): Index<Copied> =>
  new Index(all.map((one) => ({ client: one.rootClient, clock: one.rootClock, length: one.length, of: one })))

export interface Doubles {
  /** By an id the change took out, one that holds the same in the note now, made since the change took it. */
  standing: Map<string, UnitId>
  /**
   * Ids the change took out of which it also took out a newer copy, as it does where a restore or an undo falls within
   * it: the newer one comes back, and these do not.
   */
  twice: Set<string>
}

export interface Since {
  doc: Y.Doc
  record: Stated
  later: readonly Stated[]
  earlier: readonly Stated[]
  /** Whether the item is where the note shows it. */
  there: (item: Y.Item) => boolean
}

/** What of `taken` is in the note again, or was taken out again under a newer id. */
export function doublesOf(taken: readonly Stretch[], { doc, record, later, earlier, there }: Since): Doubles {
  const doubles: Doubles = { standing: new Map(), twice: new Set() }
  if (!taken.length) return doubles
  const links: Link[] = []
  for (const one of earlier) linksOf(one, 0, false, links)
  later.forEach((one, i) => linksOf(one, i + 1, false, links))
  // Last, so that it is the one gone by where another record states the same copy.
  linksOf(record, 0, true, links)
  const rooted = rootsOf(taken, links)
  const held = familyOf(rooted, links).filter((one) => one.made > 0).flatMap((one) => inTheNote(doc, one, there))
  markStanding(rooted, byRoot(held), doubles.standing)
  markTwice(rooted, doubles.twice)
  return doubles
}

function markStanding(rooted: readonly Rooted[], held: Index<Copied>, standing: Map<string, UnitId>): void {
  for (const one of rooted) {
    for (const other of held.touching(one.rootClient, one.rootClock, one.rootClock + one.length)) {
      paired(one, other, (mine, theirs) => {
        const key = `${mine[0]}:${mine[1]}`
        if (key !== `${theirs[0]}:${theirs[1]}`) standing.set(key, theirs)
      })
    }
  }
}

/** Of what was copied from one place, only what was made last comes back. Copies made together all do. */
function markTwice(rooted: readonly Rooted[], twice: Set<string>): void {
  const taken = byRoot(rooted)
  for (const one of rooted) {
    for (const other of taken.touching(one.rootClient, one.rootClock, one.rootClock + one.length)) {
      if (other.of.made > one.made) paired(one, other, (mine) => twice.add(`${mine[0]}:${mine[1]}`))
    }
  }
}
