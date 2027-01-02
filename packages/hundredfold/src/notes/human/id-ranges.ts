/**
 * Ids kept as ranges, sorted and merged when first asked, so that a stretch of them is asked about at once. A note with
 * a long past names tens of thousands, and one id at a time would hold up the whole gateway.
 */
import type { Span, UnitId } from "./change-types.js"

/** Clocks from the first up to, not including, the second. */
export type Range = [from: number, to: number]

export class IdRanges {
  private readonly clients = new Map<number, Range[]>()
  private readonly unsorted = new Set<number>()

  /** Whether it holds nothing. */
  get none(): boolean {
    return !this.clients.size
  }

  add([client, clock]: UnitId, length = 1): void {
    const list = this.clients.get(client)
    if (!list) return void this.clients.set(client, [[clock, clock + length]])
    const last = list.at(-1)
    // Ids mostly come in order, and then there is nothing to put in order later.
    if (!this.unsorted.has(client) && (!last || clock >= last[0])) {
      if (last && clock <= last[1]) last[1] = Math.max(last[1], clock + length)
      else list.push([clock, clock + length])
      return
    }
    list.push([clock, clock + length])
    this.unsorted.add(client)
  }

  remove(id: UnitId, length = 1): void {
    const held = this.within(id, length)
    if (!held.length) return
    const list = this.of(id[0])
    const first = this.from(list, id[1])
    const [from, to] = [id[1], id[1] + length]
    const left: Range[] = []
    if (list[first][0] < from) left.push([list[first][0], from])
    const end = list[first + held.length - 1][1]
    if (end > to) left.push([to, end])
    list.splice(first, held.length, ...left)
  }

  /** The place in `list` of the first range that ends after `clock`. */
  private from(list: Range[], clock: number): number {
    let low = 0
    for (let high = list.length; low < high; ) {
      const middle = (low + high) >> 1
      if (list[middle][1] <= clock) low = middle + 1
      else high = middle
    }
    return low
  }

  private of(client: number): Range[] {
    const list = this.clients.get(client) ?? []
    if (!this.unsorted.delete(client)) return list
    list.sort((a, b) => a[0] - b[0])
    const merged: Range[] = []
    for (const [from, to] of list) {
      const last = merged.at(-1)
      if (last && from <= last[1]) last[1] = Math.max(last[1], to)
      else merged.push([from, to])
    }
    this.clients.set(client, merged)
    return merged
  }

  /** The stretches of the `length` ids from `id` on that are held, in order. */
  within([client, clock]: UnitId, length: number): Range[] {
    const list = this.of(client)
    const found: Range[] = []
    for (let i = this.from(list, clock); i < list.length && list[i][0] < clock + length; i++) {
      found.push([Math.max(clock, list[i][0]), Math.min(clock + length, list[i][1])])
    }
    return found
  }

  /** The stretches of them that are not. */
  without(id: UnitId, length: number): Range[] {
    const found: Range[] = []
    let at = id[1]
    for (const [from, to] of this.within(id, length)) {
      if (from > at) found.push([at, from])
      at = to
    }
    if (at < id[1] + length) found.push([at, id[1] + length])
    return found
  }

  /** How many of the `length` ids from `id` on are held, or not, as `id` is. */
  alike([client, clock]: UnitId, length: number): number {
    const list = this.of(client)
    const next = list[this.from(list, clock)]
    if (!next) return length
    return Math.min(length, next[0] > clock ? next[0] - clock : next[1] - clock)
  }

  has(id: UnitId): boolean {
    return this.within(id, 1).length > 0
  }
}

/** The stretches of ids that stand at the places `stretches` names in `order`, each `[at, length]`, in order. */
export function idsAt(order: readonly Span[], stretches: readonly [at: number, length: number][]): Span[] {
  const found: Span[] = []
  let span = 0
  let start = 0
  for (const [at, length] of stretches) {
    for (let from = at; from < at + length && span < order.length; ) {
      const [client, clock, size] = order[span]
      if (from >= start + size) {
        start += size
        span++
        continue
      }
      const take = Math.min(at + length, start + size) - from
      found.push([client, clock + from - start, take])
      from += take
    }
  }
  return found
}
