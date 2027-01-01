/**
 * A child list as it stood, read without making anything for each entry. A note's list holds every block of it, and
 * a key press changes one place in it: what is asked of a list is asked about that place and its neighbours.
 */
import type * as Y from "yjs"
import type { UnitId } from "./change-types.js"
import { unitKey, visibleAfter, visibleBefore, type Visible } from "./change-values.js"
import type { ChildRef } from "./change-tree.js"
import { IdRanges } from "./id-ranges.js"

/** The entries of one item. `values` is Yjs's own array, which it replaces and never writes into. */
interface Part {
  client: number
  clock: number
  values: unknown[]
  length: number
  /** Where the first of them is in the list. */
  at: number
}

/** A list as a transaction found it and as it left it. */
interface Sides {
  was?: ChildList
  is?: ChildList
}

const read = new WeakMap<Y.Transaction, WeakMap<Y.Array<unknown>, Sides>>()

/**
 * `list` on one side of `tr`, which stays what it was whatever is written afterwards. A long list takes a while to
 * go through and several ask for the same side of it, so it is gone through once.
 */
export function listOn(tr: Y.Transaction, list: Y.Array<unknown> | null, side: keyof Sides): ChildList {
  if (!list) return ChildList.of([])
  const lists = read.get(tr) ?? new WeakMap<Y.Array<unknown>, Sides>()
  read.set(tr, lists)
  const sides = lists.get(list) ?? {}
  lists.set(list, sides)
  sides[side] ??= ChildList.read(list, side === "was" ? visibleBefore(tr) : visibleAfter(tr))
  return sides[side].shared()
}

/** The clock of the entry `done` in from one end of a part. */
const clockAt = ({ clock, length }: Part, done: number, fromEnd: boolean): number =>
  fromEnd ? clock + length - 1 - done : clock + done

export class ChildList {
  /**
   * Entries that are known by another reference than the one they had when read: the reference by where the entry
   * is, and where it is by the reference.
   */
  private renamed?: { refs: Map<number, UnitId>; at: Map<string, number> }
  /** By client, its parts in clock order. */
  private byId?: Map<number, Part[]>

  private constructor(private readonly parts: Part[], readonly length: number) {}

  static read(list: Y.Array<unknown> | null, visible: Visible): ChildList {
    const parts: Part[] = []
    let at = 0
    for (let item = list?._start ?? null; item; item = item.right) {
      if (!visible(item) || !item.countable) continue
      const values = item.content.getContent()
      parts.push({ client: item.id.client, clock: item.id.clock, values, length: values.length, at })
      at += values.length
    }
    return new ChildList(parts, at)
  }

  /** The same entries, to be renamed without it showing in this list. */
  shared(): ChildList {
    return new ChildList(this.parts, this.length)
  }

  static of(entries: ChildRef[]): ChildList {
    const parts = entries.map(({ child, ref: [client, clock] }, at): Part => ({
      client, clock, values: [child], length: 1, at,
    }))
    return new ChildList(parts, parts.length)
  }

  private partAt(index: number): number {
    let low = 0
    for (let high = this.parts.length; low < high; ) {
      const middle = (low + high) >> 1
      if (this.parts[middle].at <= index) low = middle + 1
      else high = middle
    }
    return low - 1
  }

  private entry(part: Part, index: number): ChildRef {
    const ref: UnitId = [part.client, part.clock + index - part.at]
    return { child: part.values[index - part.at] as string, ref: this.renamed?.refs.get(index) ?? ref }
  }

  at(index: number): ChildRef {
    return this.entry(this.parts[this.partAt(index)], index)
  }

  /** The children alone from `from` up to `to`, for the many places that keep their neighbours. */
  names(from: number, to: number): string[] {
    const found: string[] = []
    const end = Math.min(to, this.length)
    let index = Math.max(from, 0)
    for (let i = this.partAt(index); index < end; i++) {
      const part = this.parts[i]
      const stop = Math.min(end, part.at + part.length)
      for (; index < stop; index++) found.push(part.values[index - part.at] as string)
    }
    return found
  }

  /** The entries from `from` up to `to`, or as many of them as there are. */
  slice(from = 0, to = this.length): ChildRef[] {
    const found: ChildRef[] = []
    const end = Math.min(to, this.length)
    let index = Math.max(from, 0)
    for (let i = this.partAt(index); index < end; i++) {
      const part = this.parts[i]
      for (const stop = Math.min(end, part.at + part.length); index < stop; index++) found.push(this.entry(part, index))
    }
    return found
  }

  /** Where the entry with this reference is. */
  indexOf(ref: UnitId): number | undefined {
    const renamed = this.renamed?.at.get(unitKey(ref))
    if (renamed !== undefined) return renamed
    const [client, clock] = ref
    const part = this.partHolding(client, clock)
    if (!part) return undefined
    const index = part.at + clock - part.clock
    return this.renamed?.refs.has(index) ? undefined : index
  }

  /** The part that read the entry with this id. */
  private partHolding(client: number, clock: number): Part | undefined {
    const held = this.clients().get(client) ?? []
    let low = 0
    for (let high = held.length; low < high; ) {
      const middle = (low + high) >> 1
      if (held[middle].clock <= clock) low = middle + 1
      else high = middle
    }
    const part = held[low - 1]
    return part && clock < part.clock + part.length ? part : undefined
  }

  private clients(): Map<number, Part[]> {
    if (this.byId) return this.byId
    const found = new Map<number, Part[]>()
    for (const part of this.parts) {
      const held = found.get(part.client)
      if (held) held.push(part)
      else found.set(part.client, [part])
    }
    for (const held of found.values()) held.sort((a, b) => a.clock - b.clock)
    return (this.byId = found)
  }

  rename(old: UnitId, fresh: UnitId): void {
    const index = this.indexOf(old)
    if (index === undefined) return
    this.renamed ??= { refs: new Map(), at: new Map() }
    this.renamed.at.delete(unitKey(old))
    this.renamed.refs.set(index, fresh)
    this.renamed.at.set(unitKey(fresh), index)
  }

  /** The references of the entries from `from` up to `to`. */
  ids(from: number, to: number): IdRanges {
    const found = new IdRanges()
    for (const { ref } of this.slice(from, to)) found.add(ref, 1)
    return found
  }

  /**
   * How many entries two lists begin with that have the same references, and how many they end with besides those.
   * Nothing changed there: an entry taken out of a list is never listed again by the same reference.
   */
  static alike(a: ChildList, b: ChildList): [start: number, end: number] {
    const limit = Math.min(a.length, b.length)
    const start = ChildList.run(a, b, limit, false)
    return [start, ChildList.run(a, b, limit - start, true)]
  }

  /** As many of the first entries, or of the last, as have the same references, a part at a time. */
  private static run(a: ChildList, b: ChildList, limit: number, fromEnd: boolean): number {
    const by = fromEnd ? -1 : 1
    let same = 0
    let i = fromEnd ? a.parts.length - 1 : 0
    let j = fromEnd ? b.parts.length - 1 : 0
    // How many entries of the part at hand have been gone through, on each side.
    let used = 0
    let taken = 0
    while (same < limit) {
      const one = a.parts[i]
      const other = b.parts[j]
      if (one.client !== other.client || clockAt(one, used, fromEnd) !== clockAt(other, taken, fromEnd)) break
      const step = Math.min(one.length - used, other.length - taken, limit - same)
      same += step
      used += step
      taken += step
      if (used === one.length) {
        i += by
        used = 0
      }
      if (taken === other.length) {
        j += by
        taken = 0
      }
    }
    return same
  }
}
