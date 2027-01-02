/** What one undo knows as it goes: where things are now, and what it has put back under new ids. */
import * as Y from "yjs"
import type { ChangeRecord, Copy, Left, Path, Snap, UnitId, ValueChange } from "./change-types.js"
import type { Copied } from "./changes.js"
import { doublesOf, type Doubles, type Stretch } from "./change-family.js"
import {
  addCopy, append, eachSpan, idsIn, InForce, spanIds, stretchOf, unitKey, type Sequence,
} from "./change-values.js"
import { blocksOf, type Blocks } from "./change-tree.js"
import { tooLarge, UNDO_ITEMS } from "./change-cost.js"
import { spend } from "./change-work.js"
import { addedThings, finishingOf, thingFinder, type Added, type Finishing } from "./change-hanging.js"

export interface Found {
  seq: Sequence
  index: number
  value: unknown
  attributes: Record<string, unknown>
}

/** Told of one unit that was looked for, where it stands. */
type Take = (id: UnitId, seq: Sequence, index: number, value: unknown, force: InForce) => void

const idOfKey = (key: string): UnitId => key.split(":").map(Number) as UnitId

export function expand(copies: Copy[], into: Map<string, UnitId>): void {
  for (const [client, clock, toClient, toClock, length] of copies) {
    for (let i = 0; i < length; i++) into.set(unitKey([client, clock + i]), [toClient, toClock + i])
  }
}

/** What `id` is called now, by what each copy made of it. `each` is told every id on the way, the last too. */
export function followIn(copies: Map<string, UnitId>, id: UnitId, each?: (key: string) => void): UnitId {
  let current = id
  each?.(unitKey(id))
  // A stored record is data from outside this run: a loop in it must not hang the gateway.
  const seen = new Set<string>()
  for (let next = copies.get(unitKey(current)); next; next = copies.get(unitKey(current))) {
    if (seen.has(unitKey(next))) break
    seen.add(unitKey(current))
    current = next
    each?.(unitKey(current))
  }
  return current
}

export class UndoContext {
  readonly blocks: Blocks
  /** Ids this undo gave to content it put back, for later undos to follow. */
  readonly made: Copy[] = []
  /** What the change added inside blocks that were there, and of those the ones to take out at the end. */
  readonly things: Added[]
  readonly thingAt: (change: ValueChange) => Added | undefined
  readonly going = new Set<Added>()
  readonly finishing: Finishing
  /** The places of the texts that the change took others' words out of, once that has been asked. */
  wordsTaken?: Set<string>
  /** Blocks this undo put in place of others: old id, new id. */
  readonly swapped: [string, string][] = []
  /** By a block's former id, the one it has now: kinds changed since, or changed back by this undo. */
  readonly renames = new Map<string, string>()
  /**
   * Older content the change moved to new ids: by the new id, the old one. The copy goes only once the
   * original is back, so that text whose old home is gone is not lost.
   */
  readonly movedByChange = new Map<string, UnitId>()
  /**
   * Older content that this undo brings back from where it was first taken. A copy of it that the change also
   * took out must not bring it back a second time.
   */
  readonly restoring = new Set<string>()
  /**
   * What the change took out that is in the note again, by a restore or an undo: by the id it was taken out under, the
   * one it stands there as. It is not brought back.
   */
  readonly standing: Map<string, UnitId>
  /** What the change also took out under a newer id, which comes back in its place. */
  readonly twice: Set<string>
  /** Text that did not move in the end: what it is called now, and what it was called on the way. */
  readonly stayed: Set<string>
  readonly passed: Set<string>
  /** What the change itself typed: losing it is not losing anything that was there before. */
  readonly typed: Set<string>
  /** Everything the change itself removed, or replaced along with the text that held it. */
  readonly taken: Set<string>
  /**
   * What the change put in and did not move, one entry for each character: by what it is called before this undo
   * touches anything, every id it was put in under. Typed and then split off, it has two.
   */
  readonly own: ReadonlyMap<string, UnitId[]>
  /**
   * Every id one of those has ever had, through each copy and as this undo puts them back. Kept up rather than worked
   * out when asked: that would take the number of texts asked about times all the change typed.
   */
  readonly everOwn = new Set<string>()
  /** Ids of characters of the change's own that stay where they are, so that nothing brings them back elsewhere. */
  readonly kept = new Set<string>()
  private readonly unfinished = new Map<string, Left>()
  /** Blocks the change made. One that stays keeps the settings the change left it with. */
  readonly added: Set<string>
  /** By the id something had, the one this undo put it back under. */
  readonly back = new Map<string, UnitId>()
  private readonly copies = new Map<string, UnitId>()
  private copiesNow?: Map<string, Found>
  /** Items gone past in looking things up: a record does not say how many a text is in, so no count before knows. */
  private items = 0
  /**
   * For every unit the change copied: the copy as it was before the undo started, or null if somebody
   * has removed it since. Such a unit comes back only as its copy is now.
   */
  readonly copiedByChange = new Map<string, Found | null>()

  constructor(
    readonly doc: Y.Doc,
    readonly record: ChangeRecord,
    later: readonly ChangeRecord[],
    doubles: Doubles,
  ) {
    this.blocks = blocksOf(doc)
    this.things = addedThings(record)
    this.thingAt = thingFinder(this.things)
    this.finishing = finishingOf(record, this.things)
    this.stayed = new Set(spanIds(record.returned.ids).map(unitKey))
    this.passed = new Set(spanIds(record.returned.was).map(unitKey))
    this.added = new Set(record.steps.flatMap((step) => step.added.map((block) => block.id)))
    for (const change of [record, ...later]) {
      expand(change.copies, this.copies)
      // The write that made these states them too: this is for a caller whose `later` leaves it out.
      expand(change.carried ?? [], this.copies)
      for (const [old, fresh] of change.replaced) if (change !== record) this.renames.set(old, fresh)
    }
    this.taken = takenBy(record)
    this.rememberCopies(this.taken)
    this.rememberMoves(this.taken)
    this.standing = doubles.standing
    this.twice = doubles.twice
    const puts = record.steps.flatMap((step) => spanIds(step.puts))
    const own = puts.filter((id) => !this.movedByChange.has(unitKey(id)) && !this.stayed.has(unitKey(id)))
    this.typed = new Set(own.map(unitKey))
    this.own = this.byWhatTheyAreNow(own)
    for (const step of record.steps) {
      for (const { kind, runs } of step.cuts) this.willRestore(idsIn({ kind, runs }))
    }
  }

  private byWhatTheyAreNow(ids: UnitId[]): Map<string, UnitId[]> {
    const chars = new Map<string, UnitId[]>()
    for (const id of ids) {
      const now = unitKey(followIn(this.copies, id, (one) => this.everOwn.add(one)))
      const under = chars.get(now)
      if (under) under.push(id)
      else chars.set(now, [id])
    }
    return chars
  }

  /** Notes that part of the change in `block` stays undone. */
  leave(block: string, what: Left["what"]): void {
    const id = this.block(block)
    this.unfinished.set(JSON.stringify([id, what]), { block: id, what })
  }

  get left(): Left[] {
    return [...this.unfinished.values()]
  }

  /** The block that holds `type`. */
  blockOf(type: Y.AbstractType<unknown>): string {
    let current = type
    while (current._item && current._item.parent !== (this.blocks as unknown)) {
      current = current._item.parent as Y.AbstractType<unknown>
    }
    return current._item?.parentSub ?? ""
  }

  willRestore(ids: UnitId[]): void {
    for (const id of ids) {
      const key = unitKey(id)
      if (!this.movedByChange.has(key) && !this.passed.has(key) && !this.held(key)) this.restoring.add(key)
    }
  }

  /** Taken out, and not to be brought back from here: it is there already, or comes back under a newer id. */
  held(key: string): boolean {
    return this.standing.has(key) || this.twice.has(key)
  }

  follow(id: UnitId): UnitId {
    return followIn(this.copies, id)
  }

  /** `from` is back as `to`. */
  restored = (from: UnitId, to: UnitId): void => {
    addCopy(this.made, from, to)
    this.back.set(unitKey(from), to)
    if (this.everOwn.has(unitKey(from))) this.everOwn.add(unitKey(to))
    // Putting back a copy puts back what it was a copy of.
    const original = this.movedByChange.get(unitKey(from))
    if (original) this.back.set(unitKey(original), to)
    this.copies.set(unitKey(from), to)
  }

  /**
   * The copies this undo made that are still there when it ends, each from what it was copied from to where it
   * ended up: this undo may copy something and then move the copy on. One it made and removed again must not
   * read, to a later undo, as a copy that somebody else has deleted.
   */
  lasting(): Copy[] {
    const made = this.made.flatMap(([client, clock, toClient, toClock, length]) =>
      Array.from({ length }, (_, i) => [[client, clock + i], [toClient, toClock + i]] as [UnitId, UnitId]),
    )
    const onward = new Map(made.map(([from, to]) => [unitKey(from), to]))
    const end = (id: UnitId): UnitId => {
      let current = id
      const seen = new Set<string>()
      for (let next = onward.get(unitKey(current)); next; next = onward.get(unitKey(current))) {
        if (seen.has(unitKey(next))) break
        seen.add(unitKey(current))
        current = next
      }
      return current
    }
    const pairs = made.map(([from, to]) => [from, end(to)] as const)
    const found = this.locate(pairs.map(([, to]) => to))
    const copies: Copy[] = []
    for (const [from, to] of pairs) if (found.has(unitKey(to))) addCopy(copies, from, to)
    return copies
  }

  block(id: string): string {
    const seen = new Set<string>()
    let current = id
    while (!this.blocks.has(current) && this.renames.has(current) && !seen.has(current)) {
      seen.add(current)
      current = this.renames.get(current) as string
    }
    return current
  }

  /** The item holding `id`, deleted or not, if the sequence it is in still belongs to a block. */
  item(id: UnitId): Y.Item | null {
    if (Y.getState(this.doc.store, id[0]) <= id[1]) return null
    const item: unknown = Y.getItem(this.doc.store, Y.createID(id[0], id[1]))
    return item instanceof Y.Item && attached(this.blocks, item.parent as Y.AbstractType<unknown>) ? item : null
  }

  /**
   * Goes to each of `ids` that can still be seen, each text once. `force` is the formatting there, to be asked before the
   * next is gone to.
   */
  visit(ids: UnitId[], take: Take): void {
    const wanted = new Map<Sequence, Wanted>()
    for (const id of ids) {
      const item = this.item(id)
      if (!item || item.deleted) continue
      const seq = item.parent as Sequence
      const items = wanted.get(seq) ?? new Map<Y.Item, Set<number>>()
      wanted.set(seq, items)
      const offsets = items.get(item) ?? new Set<number>()
      items.set(item, offsets.add(id[1] - item.id.clock))
    }
    for (const [seq, items] of wanted) this.count(along(seq, items, take))
  }

  /** What is looked at while the record is taken back. */
  count(items: number): void {
    spend(items)
    if ((this.items += items) > UNDO_ITEMS) tooLarge()
  }

  /** Where the units that can still be seen are now, by the id asked for. */
  locate(ids: UnitId[]): Map<string, Found> {
    const found = new Map<string, Found>()
    this.visit(ids, (id, seq, index, value, force) => {
      found.set(unitKey(id), { seq, index, value, attributes: force.attributes })
    })
    return found
  }

  find(id: UnitId): Found | undefined {
    return this.locate([id]).get(unitKey(id))
  }

  /**
   * The copy of `id` as it is once formatting has gone back, or nothing if this undo has moved it on since.
   * All copies are found at the first asking: one search for each character would take a long text's length
   * squared.
   */
  copyOf(id: UnitId): Found | undefined {
    this.copiesNow ??= this.locate([...this.copiedByChange.keys()].map((key) => this.follow(idOfKey(key))))
    return this.copiesNow.get(unitKey(this.follow(id)))
  }

  /** What `path` names now. */
  resolve(path: Path): unknown {
    let node: unknown = this.blocks.get(this.block(path[0]))
    for (const step of path.slice(1)) {
      if (typeof step !== "string") node = this.find(this.follow(step))?.value
      else node = node instanceof Y.Map ? node.get(step) : undefined
    }
    return node
  }

  private rememberMoves(taken: Set<string>): void {
    const putIn = new Set(this.record.steps.flatMap((step) => spanIds(step.puts).map(unitKey)))
    // By each copy of something the change took out, what it was made of.
    const sources = new Map<string, UnitId>()
    for (const [client, clock, toClient, toClock, length] of allCopies(this.record)) {
      for (let i = 0; i < length; i++) {
        const from: UnitId = [client, clock + i]
        const to = unitKey([toClient, toClock + i])
        if (!this.stayed.has(to) && taken.has(unitKey(from))) sources.set(to, from)
      }
    }
    // A copy of a copy is still the older text: split twice, or converted twice, in one change. It is followed back in
    // whatever order the copies are listed: one made afterwards (`carried`) can be what the change moved on.
    for (const [to, from] of sources) {
      const original = followIn(sources, from)
      if (!putIn.has(unitKey(original))) this.movedByChange.set(to, original)
    }
  }

  private rememberCopies(taken: Set<string>): void {
    const originals: UnitId[] = []
    for (const [client, clock, , , length] of allCopies(this.record)) {
      append(originals, spanIds([[client, clock, length]]))
    }
    const found = this.locate(originals.map((id) => this.follow(id)))
    for (const id of originals) {
      const copy = this.follow(id)
      // A copy the change removed again is not one that others deleted.
      if (!taken.has(unitKey(copy))) this.copiedByChange.set(unitKey(id), found.get(unitKey(copy)) ?? null)
    }
  }
}

/** The copies the change made, and those made since of what it took out unseen. */
const allCopies = ({ copies, carried }: ChangeRecord): Copy[] => (carried ? [...copies, ...carried] : copies)

/** Whether `type` is still inside a block. */
function attached(blocks: Blocks, type: Y.AbstractType<unknown>): boolean {
  let current = type
  while (current !== (blocks as unknown)) {
    const item = current._item
    if (!item || item.deleted) return false
    current = item.parent as Y.AbstractType<unknown>
  }
  return true
}

/** Everything the change removed from a sequence, whether by itself or with its block. */
function stretchesOf(record: ChangeRecord): Stretch[] {
  const stretches: Stretch[] = []
  const take = (snap: Snap): void =>
    eachSpan(snap, ([client, clock], length) => {
      const last = stretches.at(-1)
      if (last?.client === client && last.clock + last.length === clock) last.length += length
      else stretches.push({ client, clock, length })
    })
  for (const step of record.steps) {
    for (const { kind, runs } of step.cuts) take({ kind, runs })
    for (const { snap } of step.removed) take(snap)
    // A copy that went with the text it was in was not deleted by somebody else.
    for (const { before } of step.values) if (before) take(before)
  }
  return stretches
}

/** The same, each by its key. */
function takenBy(record: ChangeRecord): Set<string> {
  const taken = new Set<string>()
  for (const { client, clock, length } of stretchesOf(record)) {
    for (let i = 0; i < length; i++) taken.add(unitKey([client, clock + i]))
  }
  return taken
}

/**
 * What of what the change took out is in the note again, by another way (`change-family.ts`). It is asked by itself,
 * before anything else is read: putting a change back exactly needs to know no more, and what the other way needs
 * takes something for each character.
 */
export function wordsBack(
  doc: Y.Doc,
  record: ChangeRecord,
  later: readonly ChangeRecord[],
  earlier: readonly Copied[],
): Doubles {
  const blocks = blocksOf(doc)
  const there = (item: Y.Item): boolean => attached(blocks, item.parent as Y.AbstractType<unknown>)
  return doublesOf(stretchesOf(record), { doc, record, later, earlier, there })
}

/** By the item that holds them: which of its units are asked for. */
type Wanted = Map<Y.Item, Set<number>>

/**
 * Goes along the items of `seq`, not its units: this is asked again for each piece that is put back, and a long text
 * has far more units than items. As little as can be is made for each item passed. Answers with how many it passed.
 */
function along(seq: Sequence, wanted: Wanted, take: Take): number {
  const force = new InForce()
  let index = 0
  let left = wanted.size
  let passed = 0
  for (let item = seq._start; item; item = item.right) {
    passed++
    if (item.deleted) continue
    if (!item.countable) {
      if (item.content instanceof Y.ContentFormat) force.apply(item.content)
      continue
    }
    const offsets = wanted.get(item)
    if (offsets) {
      const value = stretchOf(item)
      const { client, clock } = item.id
      for (const at of offsets) take([client, clock + at], seq, index + at, value[at], force)
      if (!--left) break
    }
    index += item.length
  }
  return passed
}
