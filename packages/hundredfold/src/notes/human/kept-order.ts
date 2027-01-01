/**
 * The order of the characters in a text that has gone, with those that arrive for it afterwards put where every page
 * that had the text shows them. Two people can type at one spot without having seen each other, and then it is what
 * each was typed between, and the numbers of their writers, that says whose comes first: the rule here is Yjs's own
 * (`Item.integrate`), so the order does not depend on which arrived first.
 */
import * as Y from "yjs"
import type { GoneText, Span, UnitId } from "./change-types.js"
import { addSpan, spanIds, unitKey } from "./change-values.js"

const idOf = (id: Y.ID | null): UnitId | null => (id ? [id.client, id.clock] : null)
const same = (a: UnitId | null | undefined, b: UnitId | null | undefined): boolean =>
  a && b ? a[0] === b[0] && a[1] === b[1] : !a && !b

/** Those of the lists that hold something. */
const some = <T extends Record<string, unknown[]>>(lists: T): Partial<T> =>
  Object.fromEntries(Object.entries(lists).filter(([, list]) => list.length)) as Partial<T>

/** Adds the `length` places from `at` on to `stretches`, which are in order. */
function addStretch(stretches: [at: number, length: number][], at: number, length: number): void {
  const last = stretches.at(-1)
  if (last && last[0] + last[1] === at) last[1] += length
  else stretches.push([at, length])
}

/** The ids of `type` in their order, which of them `gone` says had been erased, which are marks, and what each was typed between. */
export function orderOf(type: Y.Text, gone: (item: Y.Item) => boolean): Pick<GoneText, "order" | "erased" | "marks" | "typed"> {
  const order: Span[] = []
  const erased: [number, number][] = []
  const marks: [number, number][] = []
  const items: { item: Y.Item; at: number; span: number }[] = []
  let at = 0
  for (let item: Y.Item | null = type._start; item; item = item.right) {
    addSpan(order, [item.id.client, item.id.clock], item.length)
    items.push({ item, at, span: order.length - 1 })
    if (gone(item)) addStretch(erased, at, item.length)
    if (item.content instanceof Y.ContentFormat) addStretch(marks, at, item.length)
    at += item.length
  }
  let before: UnitId | null = null
  const typed: NonNullable<GoneText["typed"]> = []
  for (const { item, at: start, span } of items) {
    const next = order[span + 1]
    const [origin, right] = [idOf(item.origin), idOf(item.rightOrigin)]
    if (!same(origin, before) || !same(right, next && [next[0], next[1]])) typed.push([start, item.length, origin, right])
    before = [item.id.client, item.id.clock + item.length - 1]
  }
  return { order, ...some({ erased, marks, typed }) }
}

/** What one was typed between: nothing at the start or the end of the text. */
interface Between {
  origin?: string
  right?: string
}

/** Ids in an order into which more are put. */
class Chain {
  private readonly ids = new Map<string, UnitId>()
  private readonly next = new Map<string, string>()
  private readonly prev = new Map<string, string>()
  private readonly between = new Map<string, Between>()
  private head?: string

  has(id: UnitId): boolean {
    return this.ids.has(unitKey(id))
  }

  private put(key: string, id: UnitId, left: string | undefined): void {
    const right = left === undefined ? this.head : this.next.get(left)
    this.ids.set(key, id)
    if (left === undefined) this.head = key
    else {
      this.next.set(left, key)
      this.prev.set(key, left)
    }
    if (right !== undefined) {
      this.next.set(key, right)
      this.prev.set(right, key)
    }
  }

  /** A text as it stood when it went. */
  start({ order, typed = [] }: GoneText): void {
    let left: string | undefined
    for (const [i, span] of order.entries()) {
      const next = order[i + 1]
      const right = next && unitKey([next[0], next[1]])
      for (const id of spanIds([span])) {
        const key = unitKey(id)
        this.put(key, id, left)
        this.between.set(key, { origin: left, right })
        left = key
      }
    }
    const ids = [...this.ids.keys()]
    for (const [at, length, origin, right] of typed) {
      for (let i = at; i < at + length; i++) {
        this.between.set(ids[i], { origin: i > at ? ids[i - 1] : origin ? unitKey(origin) : undefined, right: right ? unitKey(right) : undefined })
      }
    }
  }

  /** What was typed in one stretch, between two of those held, or at an end. */
  insert(typed: readonly UnitId[], { after, before }: Pick<GoneText, "after" | "before">): void {
    // Told of twice, as by the record of an update and that of its change.
    const ids = typed.filter((id) => !this.has(id))
    if (!ids.length) return
    const right = before && unitKey(before)
    let origin = after && unitKey(after)
    let left = this.placeOf(ids[0][0], { origin, right })
    for (const id of ids) {
      const key = unitKey(id)
      this.put(key, id, left)
      this.between.set(key, { origin, right })
      left = origin = key
    }
  }

  /** What `client`'s goes after, there being others typed between the same two. */
  private placeOf(client: number, { origin, right }: Between): string | undefined {
    const passed = new Set<string>()
    const conflicting = new Set<string>()
    let left = origin
    for (let one = origin === undefined ? this.head : this.next.get(origin); one !== undefined && one !== right; one = this.next.get(one)) {
      passed.add(one)
      conflicting.add(one)
      const other = this.between.get(one)!
      if (other.origin === origin) {
        if (this.ids.get(one)![0] < client) {
          left = one
          conflicting.clear()
        } else if (other.right === right) break
      } else if (other.origin === undefined || !passed.has(other.origin)) break
      else if (!conflicting.has(other.origin)) {
        left = one
        conflicting.clear()
      }
    }
    return left
  }

  /** All of them, in order. */
  *all(): Generator<UnitId> {
    for (let key = this.head; key !== undefined; key = this.next.get(key)) yield this.ids.get(key)!
  }

  /** `id` and what follows it in one direction, or nothing where it is not held. */
  *from(id: UnitId, step: -1 | 1): Generator<UnitId> {
    const links = step < 0 ? this.prev : this.next
    for (let key = this.has(id) ? unitKey(id) : undefined; key !== undefined; key = links.get(key)) yield this.ids.get(key)!
  }
}

/** A gone text with its ids in order, which are put in order only once something is looked for among them. */
export class Sequenced {
  private chain?: Chain
  private waiting: GoneText[] = []
  private started = false

  constructor(
    readonly block: string,
    readonly path: string[],
    readonly text: UnitId,
  ) {}

  add(entry: GoneText): void {
    this.waiting.push(entry)
  }

  /**
   * The record of a change still being made can come before that of the change that took the text out, and what was
   * typed beside something before that is told of: so the text first, and then whatever has its neighbours.
   */
  get ids(): Chain {
    const chain = (this.chain ??= new Chain())
    if (!this.waiting.length) return chain
    const late = (entry: GoneText): boolean => !!(entry.after || entry.before || entry.alone)
    for (const entry of this.waiting) if (!late(entry)) this.begin(chain, entry)
    let left = this.waiting.filter(late)
    for (let held = Infinity; left.length && left.length < held; ) {
      held = left.length
      left = left.filter((entry) => {
        if ((entry.after && !chain.has(entry.after)) || (entry.before && !chain.has(entry.before))) return true
        chain.insert(spanIds(entry.order), entry)
        return false
      })
    }
    // Their neighbours are in no record: after one that is, or else at the end.
    for (const entry of left) this.strayed(chain, entry)
    this.waiting = []
    return chain
  }

  private begin(chain: Chain, entry: GoneText): void {
    if (!this.started) chain.start(entry)
    else this.strayed(chain, entry)
    this.started = true
  }

  private strayed(chain: Chain, { order, after, before }: GoneText): void {
    const last = [...chain.all()].at(-1)
    if (after && chain.has(after)) chain.insert(spanIds(order), { after })
    else if (before && chain.has(before)) chain.insert(spanIds(order), { before })
    else chain.insert(spanIds(order), { after: last })
  }
}
